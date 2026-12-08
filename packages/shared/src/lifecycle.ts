/**
 * v2.1 M19 草稿与挂起提案生命周期回收常量单源（ARE `DRAFT_LIFECYCLE` / `ADR-099`，
 * 契约 06 §5.6）。TTL 为产品语义定值：本版不提供配置 UI/API，调整须先定版再改。
 */

/** `wiki_drafts` 最大存活期（自 `created_at` 起算；到期整行清退）。 */
export const WIKI_DRAFT_TTL_DAYS = 14;

/** 挂起 `change_proposals`（`status='pending'`）最大存活期；到期置 `expired`。 */
export const PENDING_PROPOSAL_TTL_DAYS = 30;

/** 生命周期清扫入哈希审计链的唯一 `action_id`（清扫以 `system` 身份记账）。 */
export const LIFECYCLE_SWEEP_ACTION_ID = "lifecycle.sweep";
