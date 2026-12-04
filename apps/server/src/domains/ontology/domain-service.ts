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
  type UpdateDomainRequest,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "../../core/block-patcher.js";
import type { CommandService } from "../../core/command.js";
import { parseConceptFile, serializeConceptMarkdown } from "../../core/loader-concepts.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import { parseStrictYaml, serializeYamlFile } from "../../core/loader-yaml.js";
import type { ProjectionEnricher, ReadModelStore } from "../../core/read-model.js";
import {
  assertDefaultDomainNotDeleted,
  reassignOrphanConceptDomains,
  validateDomainWrite,
} from "../../core/validator-domain.js";
import { extractSourceTags } from "../documents/index.js";
import { resolveConceptAiAccessible, resolveDocumentDomains } from "./domain-resolution.js";

/**
 * 生长型逻辑知识域 CRUD（ADR-049，契约 07 §2.1「1.0 新」，VAL-07）：
 * - 全部写动作走 `command.runExclusive(task, auth)` 串行队列（M8 起 LocalOwner 写门
 *   全链传通）：loadOntologyFile → VAL-07 校验 → 改 `domains[]` → 原子落盘
 *   `ontology/ontology.yaml` → `bumpAndPersistOntologyVersionUnlocked`（域变更 +1）→
 *   同事务重算文档/概念的域归属投影（经注册的 projection enricher）；
 * - `linked_concept_ids` 为**全量替换集**语义：列表内已确认概念并入本域，原属本域
 *   但不在列表的概念移除本域（清空回挂默认域），概念页经原子写落盘；
 * - 删除自定义域时孤儿概念经 `reassignOrphanConceptDomains` 自动回挂默认域；
 *   默认域不可删（409 `DEFAULT_DOMAIN_LOCKED`）。
 */
export class DomainService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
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
        ai_accessible: input.ai_accessible,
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
        ai_accessible: input.ai_accessible ?? existing.ai_accessible,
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
   * 版本 +1 并同事务重算投影。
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

      await this.persistOntologyDomainsUnlocked(
        { ...current, domains: current.domains.filter((domain) => domain.id !== id) },
        nextVersion,
      );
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

  /** 原子落盘 domains[] 并 bump ontology_version（域变更 +1，契约 06 §四）。 */
  private async persistOntologyDomainsUnlocked(
    next: OntologyFile,
    nextVersion: number,
  ): Promise<void> {
    await this.command.atomicWriteRel("ontology/ontology.yaml", serializeYamlFile(next));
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
      const nextDomainIds = wants
        ? [...record.concept.domain_ids, domainId]
        : remaining.length > 0
          ? remaining
          : [DEFAULT_DOMAIN_ID];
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
    let absPath: string;
    try {
      absPath = assertPathInSandbox(this.command.libraryRealDir, runtime.concept.note_path);
    } catch {
      return;
    }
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

type DocumentPiiInspector = (text: string) => {
  readonly enabled: boolean;
  readonly pii_tagged: boolean;
  readonly pii_hit_summary: string;
};

/**
 * 投影 enricher 工厂（组合根 `createApp` 注册到 `store.setProjectionEnricher`）：
 * 闭包每次现读 `store.getOntology()` 最新本体（绝不缓存快照），对每条
 * document/concept 运行 domain-resolution 补齐
 * `resolved_domain_ids / ai_accessible_all / source_tags` 三字段，并按 ADR-056
 * 在隐私保护开启时自动附加系统级只读 `pii_tagged`（关闭时保留已有标记）。
 */
export function createOntologyProjectionEnricher(
  store: ReadModelStore,
  piiInspector?: DocumentPiiInspector,
): ProjectionEnricher {
  const collectConceptTagsForDocument = (docId: string): string[] => {
    const tags = new Set<string>();
    for (const record of store.conceptsById.values()) {
      if (
        record.concept.lifecycle !== "active" ||
        record.concept.format_status !== "valid" ||
        !record.concept.evidence.some((ev) => ev.document_id === docId)
      ) {
        continue;
      }
      for (const tag of record.concept.tags) {
        const cleaned = tag.trim();
        if (cleaned.length > 0) {
          tags.add(cleaned);
        }
      }
    }
    return [...tags];
  };

  return (input) => {
    // 每次调用现读最新本体（域 CRUD 同事务内 bump 后即为新快照）
    const domains = store.getOntology().domains;
    if (input.concept) {
      return { ai_accessible_all: resolveConceptAiAccessible(input.concept, domains) };
    }
    if (input.document) {
      const doc = input.document;
      // 优先使用本次写路径直接传入的 contentMarkdown（重建清空 documentsById / 首次扫盘
      // 均可一次算出准确 source_tags 与 match_tags 域归属，避免 rebuild-index 丢授权投影）。
      const runtime = store.documentsById.get(doc.id);
      const freshContent =
        input.contentMarkdown !== undefined
          ? input.contentMarkdown
          : runtime && runtime.document.content_hash === doc.content_hash
            ? runtime.content_markdown
            : undefined;
      const docTags =
        freshContent !== undefined ? extractSourceTags(freshContent) : (runtime?.source_tags ?? []);
      const resolution = resolveDocumentDomains({
        document: doc,
        docTags,
        conceptTags: collectConceptTagsForDocument(doc.id),
        domains,
      });

      let piiTagged = input.previousPiiTagged ?? runtime?.pii_tagged ?? false;
      let piiHitSummary = input.previousPiiHitSummary ?? runtime?.pii_hit_summary ?? "";
      if (piiInspector && !doc.excluded_by_blacklist && freshContent !== undefined) {
        const inspected = piiInspector(freshContent);
        if (inspected.enabled) {
          piiTagged = inspected.pii_tagged;
          piiHitSummary = inspected.pii_hit_summary;
        }
      }

      return {
        resolved_domain_ids: resolution.resolved_domain_ids,
        ai_accessible_all: resolution.ai_accessible_all,
        source_tags: docTags,
        pii_tagged: piiTagged,
        pii_hit_summary: piiHitSummary,
      };
    }
    return {};
  };
}
