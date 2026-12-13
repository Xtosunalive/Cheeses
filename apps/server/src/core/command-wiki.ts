import fs from "node:fs";
import {
  type AuthContext,
  CheesesError,
  type ConceptFrontmatter,
  type ConceptWriteResponse,
  SPEC_VERSION,
  type WikiApplyRequest,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import {
  applyWikiToFreeform,
  extractKeyPointsAndFreeBody,
  isFreeBodyEffectivelyEmpty,
  splitMarkdownFrontmatter,
} from "./block-patcher.js";
import type { CommandKernel } from "./command.js";
import { alignEvidencePaths } from "./evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "./loader-concepts.js";
import { sha256Hex } from "./loader-truth.js";
import { verifyWikiSources } from "./loader-wiki-sources.js";
import { verifyWikiDraftCas } from "./validator-ai.js";

/**
 * LLM Wiki 正文落盘实现（契约 07 §2.1 `POST /api/concepts/:id/wiki-apply`，ADR-052 /
 * VAL-08；在 Command 串行队列内解锁执行）：
 * - 双指纹 CAS：`draft_sha256`（提交内容指纹，含用户微调）与 `base_file_sha256`（草稿
 *   生成时概念页磁盘指纹）任一失配即 409 硬拦截，绝不覆盖手写内容；
 * - `block-patcher.applyWikiToFreeform` 仅写 `## 说明与思考` 区块，frontmatter 与
 *   `## 要点` 逐字节零破坏；
 * - `fill` 仅在原自由正文为空时放行（非空即 422，绝不清空用户正文）；`append` 追加到
 *   现有正文末尾；落盘成功即销毁草稿并 `ontology_version + 1`。
 */
export async function applyWikiDraftImpl(
  kernel: CommandKernel,
  conceptId: string,
  input: WikiApplyRequest,
  actorUserId?: string,
  auth?: AuthContext,
): Promise<ConceptWriteResponse> {
  const runtime = kernel.store.getConceptById(conceptId);
  if (
    !runtime ||
    runtime.concept.certification !== "certified" ||
    runtime.concept.lifecycle !== "active"
  ) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的已确认概念，请刷新后重试。");
  }
  if (runtime.concept.format_status === "invalid") {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "该概念页当前处于格式异常状态，只读禁止覆盖，请先在 Obsidian 修复 YAML 语法后重试。",
    );
  }

  const draft = kernel.store.getWikiDraft(input.draft_id);
  if (!draft || draft.concept_id !== conceptId) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的 Wiki 草稿，可能已被应用或放弃。", {
      remediation: "请重新生成草稿后再应用。",
    });
  }

  const finalMarkdown = (input.edited_markdown ?? draft.draft_markdown).trim();
  if (finalMarkdown.length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "综述正文不能为空，请填写后再应用。");
  }
  const absPath = assertPathInSandbox(kernel.libraryRealDir, runtime.concept.note_path);
  if (!fs.existsSync(absPath)) {
    throw new CheesesError(
      404,
      "NOT_FOUND",
      `概念页文件 ${runtime.concept.note_path} 已在磁盘上被删除。`,
      { remediation: "请点击「重建索引」同步磁盘变更。" },
    );
  }
  const diskRaw = fs.readFileSync(absPath, "utf8");
  const actualSha256 = sha256Hex(diskRaw);

  // Gate 3（CAS 双指纹）：提交声明指纹 vs 实际提交内容（含用户微调后的完整性）+
  // 草稿基准页面指纹 vs 磁盘最新指纹（并发/漂移防覆盖）。任一失配即 409。
  verifyWikiDraftCas({
    expectedDraftSha256: input.draft_sha256,
    actualDraftSha256: sha256Hex(finalMarkdown),
    expectedBaseFileSha256: draft.base_file_sha256,
    currentFileSha256: actualSha256,
  });

  const split = splitMarkdownFrontmatter(diskRaw);
  const currentFreeBodyEmpty = isFreeBodyEffectivelyEmpty(
    extractKeyPointsAndFreeBody(split.bodyRaw).freeBody,
  );
  if (input.mode === "fill" && !currentFreeBodyEmpty) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "该概念已有手写自由正文，不能使用「填充正文」（请改用「追加到现有正文末尾」）。",
      { remediation: "已有手写正文时默认追加，绝不覆盖人工思考。" },
    );
  }

  const nextVersion = kernel.store.getMeta().currentOntologyVersion + 1;
  const nextFrontmatter: ConceptFrontmatter = {
    spec_version: SPEC_VERSION,
    id: runtime.concept.id,
    domain_ids: runtime.concept.domain_ids,
    name: runtime.concept.name,
    aliases: runtime.concept.aliases,
    summary: runtime.concept.summary,
    tags: runtime.concept.tags,
    certification: runtime.concept.certification,
    ontology_version: nextVersion,
    properties: runtime.concept.properties,
    ...(runtime.concept.type ? { type: runtime.concept.type } : {}),
    // 证据路径按活文档现路径落盘（#76）
    evidence: alignEvidencePaths(runtime.concept.evidence, kernel.store),
    lifecycle: runtime.concept.lifecycle,
    ...(runtime.concept.created_by_user_id
      ? { created_by_user_id: runtime.concept.created_by_user_id }
      : {}),
    ...(actorUserId
      ? { updated_by_user_id: actorUserId }
      : runtime.concept.updated_by_user_id
        ? { updated_by_user_id: runtime.concept.updated_by_user_id }
        : {}),
  };
  const patchedBody = applyWikiToFreeform(split.bodyRaw, finalMarkdown, input.mode);
  const proposedMarkdown = serializeConceptMarkdown(nextFrontmatter, patchedBody);

  if (runtime.file_sha256 !== actualSha256) {
    throw new CheesesError(409, "CONFLICT_DISK_MODIFIED", "概念版本尚未同步，请刷新后重试。");
  }
  verifyWikiSources(kernel.libraryRealDir, kernel.store, runtime.concept, auth);
  // 核对多份原文可能耗时，不能用核对前的概念快照覆盖期间保存的手写内容。
  if (
    runtime.concept.evidence.length &&
    (!fs.existsSync(absPath) || sha256Hex(fs.readFileSync(absPath)) !== actualSha256)
  ) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "核对出处期间概念页已变化，请查看最新版本后再应用。",
    );
  }
  const newSha256 = await kernel.atomicWriteRel(runtime.concept.note_path, proposedMarkdown);
  await kernel.bumpAndPersistOntologyVersionUnlocked(nextVersion);

  const reparsed = parseConceptFile(proposedMarkdown, runtime.concept.note_path);
  kernel.store.setRuntimeConcept(reparsed);
  kernel.store.deleteWikiDraft(draft.draft_id);

  return {
    concept: reparsed.concept,
    file_sha256: newSha256,
    ontology_version: nextVersion,
  };
}
