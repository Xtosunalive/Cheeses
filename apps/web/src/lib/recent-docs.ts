/**
 * 会话级「最近阅读」内存单源（ADR-079 方案 B 收件箱）：无持久化阅读历史接口，
 * 仅记录本次会话打开过的文档 id（最新在前、上限 4 篇）；刷新后清空属诚实行为，
 * 绝不伪造「历史」数据。
 */
const recentDocIds: string[] = [];
const RECENT_DOC_LIMIT = 4;

export function rememberRecentDoc(documentId: string): void {
  const existingIdx = recentDocIds.indexOf(documentId);
  if (existingIdx >= 0) recentDocIds.splice(existingIdx, 1);
  recentDocIds.unshift(documentId);
  if (recentDocIds.length > RECENT_DOC_LIMIT) recentDocIds.length = RECENT_DOC_LIMIT;
}

export function getRecentDocIds(): string[] {
  return [...recentDocIds];
}

export function clearRecentDocs(): void {
  recentDocIds.length = 0;
}
