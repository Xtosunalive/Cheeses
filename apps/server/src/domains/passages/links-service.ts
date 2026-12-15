import crypto from "node:crypto";
import {
  type AuthContext,
  CheesesError,
  type CreatePassageLinkRequest,
  type MountedPassageLink,
  type PassageAnchor,
  type PassageLink,
  type PassageRecord,
  type RebindPassageLinkRequest,
  getActorRole,
  getActorUserId,
} from "@cheeses/shared";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { PassageLinksStore } from "../../core/passage-links-store.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  assertLinkMutationAllowed,
  assertNoDuplicateOrSelfLink,
  assertSameDocumentRebind,
} from "../../core/validator-passage-links.js";
import { isDocReadable } from "./read-gate.js";

/**
 * 原段自愿关联域服务（v3.6 M36 / `domains/passages/links-service.ts`）：
 * - 新增（`origin: "manual"`）、撤销（直删，仅创建者或 Owner）、同篇人工重指认；
 * - 按双端对当前读者的可读范围取交集挂载到原段（任一端不可读不挂载、不漏对端摘录/路径）。
 */

export function anchorMatchesPassage(anchor: PassageAnchor, passage: PassageRecord): boolean {
  if (anchor.document_id !== passage.document_id) {
    return false;
  }
  if (anchor.block_id && passage.block_id && anchor.block_id === passage.block_id) {
    return true;
  }
  return !(anchor.last_end_line < passage.start_line || anchor.last_start_line > passage.end_line);
}

export class PassageLinksService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly linksStore: PassageLinksStore,
  ) {}

  private assertReadableForActor(documentId: string, actor?: ActorFilter): void {
    const doc = this.store.documentsById.get(documentId);
    if (!isDocReadable(doc, actor)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "当前读者无权访问该原段所在文档。", {
        remediation: "请确认文档未被排除且属于当前用户可读范围。",
      });
    }
  }

  async createLink(input: CreatePassageLinkRequest, auth: AuthContext): Promise<PassageLink> {
    this.assertReadableForActor(input.source.document_id, auth);
    this.assertReadableForActor(input.target.document_id, auth);

    const actorUserId = getActorUserId(auth);
    const actorRole = getActorRole(auth);
    const now = new Date().toISOString();
    const id = `plink_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

    const created = await this.linksStore.enqueueWrite((currentLinks) => {
      assertNoDuplicateOrSelfLink(currentLinks, input.relation_type, input.source, input.target);
      const link: PassageLink = {
        id,
        relation_type: input.relation_type,
        origin: "manual",
        status: "active",
        source: input.source,
        target: input.target,
        created_by: actorUserId,
        created_at: now,
        updated_at: now,
      };
      return {
        nextLinks: [...currentLinks, link],
        audit: {
          actorUserId,
          actorRole,
          actionId: "passage_link.create",
          targetRef: id,
          detailSummary: `type=${input.relation_type}, src=${input.source.document_id}, tgt=${input.target.document_id}`,
        },
        result: link,
      };
    });

    if (!created) {
      throw new CheesesError(409, "ACTIVE_LIBRARY_CHANGED", "当前知识库已切换，请刷新后重试。");
    }
    return created;
  }

  async deleteLink(linkId: string, auth: AuthContext): Promise<{ deleted: true; id: string }> {
    const actorUserId = getActorUserId(auth);
    const actorRole = getActorRole(auth);

    const res = await this.linksStore.enqueueWrite((currentLinks) => {
      const existing = currentLinks.find((l) => l.id === linkId);
      if (!existing) {
        throw new CheesesError(404, "NOT_FOUND", `未找到原段关联：${linkId}`);
      }
      assertLinkMutationAllowed(existing, actorUserId, actorRole);
      return {
        nextLinks: currentLinks.filter((l) => l.id !== linkId),
        audit: {
          actorUserId,
          actorRole,
          actionId: "passage_link.delete",
          targetRef: linkId,
          detailSummary: `type=${existing.relation_type}, src=${existing.source.document_id}, tgt=${existing.target.document_id}`,
        },
        result: { deleted: true as const, id: linkId },
      };
    });

    if (!res) {
      throw new CheesesError(409, "ACTIVE_LIBRARY_CHANGED", "当前知识库已切换，请刷新后重试。");
    }
    return res;
  }

  async rebindLink(
    linkId: string,
    input: RebindPassageLinkRequest,
    auth: AuthContext,
  ): Promise<PassageLink> {
    const actorUserId = getActorUserId(auth);
    const actorRole = getActorRole(auth);
    this.assertReadableForActor(input.anchor.document_id, auth);

    const res = await this.linksStore.enqueueWrite((currentLinks) => {
      const existing = currentLinks.find((l) => l.id === linkId);
      if (!existing) {
        throw new CheesesError(404, "NOT_FOUND", `未找到原段关联：${linkId}`);
      }
      assertLinkMutationAllowed(existing, actorUserId, actorRole);

      const oldAnchor = input.side === "source" ? existing.source : existing.target;
      assertSameDocumentRebind(oldAnchor, input.anchor);

      const nextSource = input.side === "source" ? input.anchor : existing.source;
      const nextTarget = input.side === "target" ? input.anchor : existing.target;

      const peerReadable = isDocReadable(
        this.store.documentsById.get(
          input.side === "source" ? nextTarget.document_id : nextSource.document_id,
        ),
        auth,
      );
      if (!peerReadable) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "关联对端文档对当前读者不可见，无法重指认。");
      }

      const otherLinks = currentLinks.filter((l) => l.id !== linkId);
      assertNoDuplicateOrSelfLink(otherLinks, existing.relation_type, nextSource, nextTarget);

      const updatedLink: PassageLink = {
        ...existing,
        status: "active",
        source: nextSource,
        target: nextTarget,
        updated_at: new Date().toISOString(),
      };

      return {
        nextLinks: currentLinks.map((l) => (l.id === linkId ? updatedLink : l)),
        audit: {
          actorUserId,
          actorRole,
          actionId: "passage_link.rebind",
          targetRef: linkId,
          detailSummary: `side=${input.side}, doc=${input.anchor.document_id}`,
        },
        result: updatedLink,
      };
    });

    if (!res) {
      throw new CheesesError(409, "ACTIVE_LIBRARY_CHANGED", "当前知识库已切换，请刷新后重试。");
    }
    return res;
  }

  /**
   * 按双端可读范围交集为原段列表挂载关联（任一端不可读不挂载，不泄漏对端摘录/路径）。
   */
  attachLinksToPassages(passages: readonly PassageRecord[], actor?: ActorFilter): PassageRecord[] {
    if (passages.length === 0) return [];
    const { links: allLinks } = this.linksStore.readAllLinksSafe();
    if (allLinks.length === 0) {
      return [...passages];
    }

    return passages.map((passage) => {
      const mounted: MountedPassageLink[] = [];
      let hiddenCount = 0;

      for (const link of allLinks) {
        if (link.status !== "active") continue;

        const isSource = anchorMatchesPassage(link.source, passage);
        const isTarget = anchorMatchesPassage(link.target, passage);
        if (!isSource && !isTarget) continue;

        const sourceDoc = this.store.documentsById.get(link.source.document_id);
        const targetDoc = this.store.documentsById.get(link.target.document_id);
        if (!isDocReadable(sourceDoc, actor) || !isDocReadable(targetDoc, actor)) {
          hiddenCount += 1;
          continue;
        }

        const peerAnchor = isSource ? link.target : link.source;
        const peerDoc = isSource ? targetDoc : sourceDoc;
        const peerEventDate =
          this.store.passages?.findPassageEventDate(
            peerAnchor.document_id,
            peerAnchor.last_start_line,
            peerAnchor.last_end_line,
            peerAnchor.block_id,
          ) ?? null;
        mounted.push({
          link_id: link.id,
          relation_type: link.relation_type,
          origin: link.origin,
          status: link.status,
          direction: isSource ? "outgoing" : "incoming",
          peer_document_id: peerAnchor.document_id,
          peer_relative_path: peerDoc.document.relative_path,
          peer_title: peerDoc.document.title,
          peer_block_id: peerAnchor.block_id ?? null,
          peer_start_line: peerAnchor.last_start_line,
          peer_end_line: peerAnchor.last_end_line,
          peer_exact: peerAnchor.selector.exact,
          peer_event_date: peerEventDate,
          created_by: link.created_by,
          created_at: link.created_at,
          updated_at: link.updated_at,
        });
      }

      if (mounted.length === 0 && hiddenCount === 0) {
        return passage;
      }
      return {
        ...passage,
        ...(mounted.length > 0 ? { links: mounted } : {}),
        ...(hiddenCount > 0 ? { hidden_link_count: hiddenCount } : {}),
      };
    });
  }
}
