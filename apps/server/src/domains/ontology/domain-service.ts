import crypto from "node:crypto";
import fs from "node:fs";
import {
  type AuthContext,
  CheesesError,
  type ConceptFrontmatter,
  ConceptFrontmatterSchema,
  type CreateDomainRequest,
  DEFAULT_DOMAIN_ID,
  type DeleteDomainResponse,
  type Domain,
  type DomainWriteResponse,
  type ListDomainsResponse,
  type OntologyFile,
  type PutDomainStewardsRequest,
  type PutDomainStewardsResponse,
  type UpdateDomainRequest,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "../../core/block-patcher.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import { alignEvidencePaths } from "../../core/evidence-paths.js";
import { parseConceptFile, serializeConceptMarkdown } from "../../core/loader-concepts.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import { parseStrictYaml } from "../../core/loader-yaml.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  assertDefaultDomainNotDeleted,
  reassignOrphanConceptDomains,
  validateDomainWrite,
} from "../../core/validator-domain.js";
import { createOntologyProjectionEnricher } from "./domain-projection.js";
import { updateDomainStewardsCore } from "./steward-service.js";

/** 生长型逻辑知识域 CRUD（ADR-049 / VAL-07）：全写走 `command.runExclusive`，同事务重算投影。 */
export class DomainService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly collab?: CollabSqliteEngine;

  constructor(store: ReadModelStore, command: CommandService, collab?: CollabSqliteEngine) {
    this.store = store;
    this.command = command;
    this.collab = collab;
  }

  /** `PUT /api/domains/:id/stewards`（ADR-090）：指派域维护者（仅 Owner）。 */
  async updateStewards(
    id: string,
    input: PutDomainStewardsRequest,
    auth: AuthContext,
  ): Promise<PutDomainStewardsResponse> {
    return updateDomainStewardsCore(this.store, this.command, this.collab, id, input, auth);
  }

  /** `GET /api/domains`：知识域列表（读通道，零写权）。 */
  listDomains(): ListDomainsResponse {
    return {
      domains: this.store.getOntology().domains,
      ontology_version: this.store.getMeta().currentOntologyVersion,
    };
  }

  /** `POST /api/domains`：新建知识域（VAL-07 校验 + 同事务投影重算，版本 +1）。 */
  async createDomain(input: CreateDomainRequest, auth: AuthContext): Promise<DomainWriteResponse> {
    return this.command.runExclusive(async () => {
      const current = this.loadCurrentOntologyUnlocked();
      const domain: Domain = {
        id: crypto.randomUUID(),
        name: input.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        color: input.color ?? "sky",
        match_tags: input.match_tags,
        linked_doc_ids: input.linked_doc_ids,
        linked_dir_prefixes: input.linked_dir_prefixes,
      };
      this.validateDomainRefsUnlocked(domain, current, input.linked_concept_ids);

      const nextVersion = current.ontology_version + 1;
      await this.persistOntologyDomainsUnlocked(
        { ...current, domains: [...current.domains, domain] },
        nextVersion,
      );
      // linked_concept_ids 全量替换集：新域按列表把已确认概念并入本域
      await this.applyLinkedConceptIdsUnlocked(domain.id, input.linked_concept_ids, nextVersion);
      this.recomputeProjectionsUnlocked();
      return { domain, ontology_version: nextVersion };
    }, auth);
  }

  /** `PATCH /api/domains/:id`：部分更新知识域（同名/标签/前缀 VAL-07 复检 + 版本 +1）。 */
  async updateDomain(
    id: string,
    input: UpdateDomainRequest,
    auth: AuthContext,
  ): Promise<DomainWriteResponse> {
    return this.command.runExclusive(async () => {
      const current = this.loadCurrentOntologyUnlocked();
      const existing = current.domains.find((domain) => domain.id === id);
      if (!existing) {
        throw new CheesesError(404, "NOT_FOUND", "未找到对应的知识域，请刷新后重试。");
      }
      const nextDomain: Domain = {
        ...existing,
        name: input.name ?? existing.name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        color: input.color ?? existing.color,
        match_tags: input.match_tags ?? existing.match_tags,
        linked_doc_ids: input.linked_doc_ids ?? existing.linked_doc_ids,
        linked_dir_prefixes: input.linked_dir_prefixes ?? existing.linked_dir_prefixes,
      };
      this.validateDomainRefsUnlocked(nextDomain, current, input.linked_concept_ids);

      const nextVersion = current.ontology_version + 1;
      await this.persistOntologyDomainsUnlocked(
        { ...current, domains: current.domains.map((d) => (d.id === id ? nextDomain : d)) },
        nextVersion,
      );
      if (input.linked_concept_ids !== undefined) {
        await this.applyLinkedConceptIdsUnlocked(id, input.linked_concept_ids, nextVersion);
      }
      this.recomputeProjectionsUnlocked();
      return { domain: nextDomain, ontology_version: nextVersion };
    }, auth);
  }

  /**
   * `DELETE /api/domains/:id`：删除自定义域（默认域 409；孤儿概念自动回挂默认域）。
   * 版本 +1 并同事务重算投影；VAL-07：被删域 ID 同步从 `access_policy.mcp_exposure.
   * allowed_domain_ids` 清理（ai_processing 目录/文档白名单不按域组织，零连坐）。
   */
  async deleteDomain(id: string, auth: AuthContext): Promise<DeleteDomainResponse> {
    return this.command.runExclusive(async () => {
      const current = this.loadCurrentOntologyUnlocked();
      assertDefaultDomainNotDeleted(id);
      const existing = current.domains.find((domain) => domain.id === id);
      if (!existing) {
        throw new CheesesError(404, "NOT_FOUND", "未找到对应的知识域，请刷新后重试。");
      }

      const nextVersion = current.ontology_version + 1;
      // 孤儿概念回挂：全部 domain_ids 均为被删域的概念回挂默认域，其余仅移除被删域
      const validConcepts = [...this.store.conceptsById.values()]
        .filter((record) => record.concept.format_status === "valid")
        .map((record) => record.concept);
      for (const update of reassignOrphanConceptDomains(validConcepts, id)) {
        await this.writeConceptDomainIdsUnlocked(update.id, update.domain_ids, nextVersion);
      }

      const effectivePolicy = this.store.getAccessPolicyState().access_policy;
      const nextOntology: OntologyFile = {
        ...current,
        domains: current.domains.filter((domain) => domain.id !== id),
        access_policy: {
          ai_processing: effectivePolicy.ai_processing,
          mcp_exposure: {
            allowed_domain_ids: effectivePolicy.mcp_exposure.allowed_domain_ids.filter(
              (domainId) => domainId !== id,
            ),
          },
        },
      };
      await this.persistOntologyDomainsUnlocked(nextOntology, nextVersion);
      this.recomputeProjectionsUnlocked();
      return { deleted: true, ontology_version: nextVersion };
    }, auth);
  }

  // --- 内部原语（全部在 runExclusive 队列内解锁调用） ---

  private loadCurrentOntologyUnlocked(): OntologyFile {
    const loaded = loadOntologyFile(this.command.libraryRealDir);
    return loaded.exists ? loaded.file : this.store.getOntology();
  }

  /** VAL-07 组合门 + 引用完整性：linked_doc_ids / linked_concept_ids 必须真实存在。 */
  private validateDomainRefsUnlocked(
    candidate: Domain,
    current: OntologyFile,
    linkedConceptIds: readonly string[] | undefined,
  ): void {
    validateDomainWrite(candidate, current.domains);
    const unknownDocIds = candidate.linked_doc_ids.filter(
      (docId) => !this.store.documentsById.has(docId),
    );
    if (unknownDocIds.length > 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "知识域关联的文档不存在，请刷新文档树后重试。",
        {
          details: [
            {
              rule: "VAL-07",
              field: "linked_doc_ids",
              message: `未知文档引用 ${unknownDocIds.length} 个`,
            },
          ],
          remediation: "请从「文档库」重新选择有效文档后再保存。",
        },
      );
    }
    if (linkedConceptIds === undefined) {
      return;
    }
    const unknownConceptIds = linkedConceptIds.filter((conceptId) => {
      const record = this.store.getConceptById(conceptId);
      return (
        !record ||
        record.concept.certification !== "certified" ||
        record.concept.format_status !== "valid"
      );
    });
    if (unknownConceptIds.length > 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "知识域关联列表中存在非已确认概念，请刷新概念库后重试。",
        {
          details: [
            {
              rule: "VAL-07",
              field: "linked_concept_ids",
              message: `无效概念引用 ${unknownConceptIds.length} 个`,
            },
          ],
          remediation: "仅可选择已确认（certified）概念挂入知识域。",
        },
      );
    }
  }

  /** 原子落盘 domains[]（经 Command 升级原语，旧库同写升级 v1.3 格式）并 bump 版本。 */
  private async persistOntologyDomainsUnlocked(
    next: OntologyFile,
    nextVersion: number,
  ): Promise<void> {
    await this.command.persistOntologyUnlocked(next);
    await this.command.bumpAndPersistOntologyVersionUnlocked(nextVersion);
  }

  /**
   * `linked_concept_ids` 全量替换集语义：列表内的已确认概念把本域并入 `domain_ids`；
   * 原属本域但不在列表的概念移除本域（移除后为空回挂默认域）。概念页经原子写落盘。
   */
  private async applyLinkedConceptIdsUnlocked(
    domainId: string,
    linkedConceptIds: readonly string[],
    nextVersion: number,
  ): Promise<void> {
    const targetIds = new Set(linkedConceptIds);
    for (const record of this.store.conceptsById.values()) {
      if (
        record.concept.format_status !== "valid" ||
        record.concept.certification !== "certified"
      ) {
        continue;
      }
      const has = record.concept.domain_ids.includes(domainId);
      const wants = targetIds.has(record.concept.id);
      if (has === wants) {
        continue;
      }
      const remaining = record.concept.domain_ids.filter((id) => id !== domainId);
      let nextDomainIds: string[];
      if (wants) {
        // 自定义域接管仅处于默认兜底态的概念时，移除兜底默认域（与文档域解析一致，
        // 避免默认域 ai_accessible=false 拖死已授权自定义域，同时保留多自定义域多对多）
        const base =
          domainId !== DEFAULT_DOMAIN_ID &&
          record.concept.domain_ids.length === 1 &&
          record.concept.domain_ids[0] === DEFAULT_DOMAIN_ID
            ? []
            : record.concept.domain_ids;
        nextDomainIds = [...base, domainId];
      } else {
        nextDomainIds = remaining.length > 0 ? remaining : [DEFAULT_DOMAIN_ID];
      }
      await this.writeConceptDomainIdsUnlocked(record.concept.id, nextDomainIds, nextVersion);
    }
  }

  /** 单概念 frontmatter `domain_ids` 级联改写（保自由正文逐字节不变，原子落盘）。 */
  private async writeConceptDomainIdsUnlocked(
    conceptId: string,
    nextDomainIds: readonly string[],
    nextVersion: number,
  ): Promise<void> {
    const runtime = this.store.getConceptById(conceptId);
    if (!runtime || runtime.concept.format_status !== "valid") {
      return;
    }
    const absPath = assertPathInSandbox(this.command.libraryRealDir, runtime.concept.note_path);
    if (!fs.existsSync(absPath)) {
      return; // 磁盘已缺失：交由下一次扫描清退，不阻断域写事务
    }
    const diskRaw = fs.readFileSync(absPath, "utf8");
    const split = splitMarkdownFrontmatter(diskRaw);
    if (!split.hasFrontmatter) {
      return;
    }
    const parsed = parseStrictYaml(
      split.frontmatterRaw,
      ConceptFrontmatterSchema,
      runtime.concept.note_path,
    );
    if (!parsed.ok) {
      return; // 格式异常概念页只读禁写（与 updateConcept 同纪律）
    }
    const nextFrontmatter: ConceptFrontmatter = {
      ...parsed.data,
      domain_ids: [...nextDomainIds],
      ontology_version: nextVersion,
      // 证据路径按活文档现路径落盘（#76）
      evidence: alignEvidencePaths(parsed.data.evidence, this.store),
    };
    const markdown = serializeConceptMarkdown(nextFrontmatter, split.bodyRaw);
    await this.command.atomicWriteRel(runtime.concept.note_path, markdown);
    this.store.setRuntimeConcept(parseConceptFile(markdown, runtime.concept.note_path));
  }

  /** 同事务投影重算：全量概念/文档回写（enricher 现读最新本体补齐计算态）。 */
  private recomputeProjectionsUnlocked(): void {
    for (const record of [...this.store.conceptsById.values()]) {
      this.store.setRuntimeConcept(record);
    }
    for (const runtimeDoc of [...this.store.documentsById.values()]) {
      this.store.setRuntimeDocument(runtimeDoc);
    }
  }
}
