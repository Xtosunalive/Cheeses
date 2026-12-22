import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { AuthStatusResponse, DocumentDetailResponse, PassageRecord } from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";
import { compareNotes, demoId, demoScene, selectedNote } from "./comparison-demo";

// 浏览器历史只存随机标记。刷新、下一次回源或消费后，旧标记即失效。
interface ComparisonReturn {
  token: string;
  context: string;
  passageId: string;
  documentId: string;
  hash: string;
  root: string;
  targetId: string;
  passagesOnly: boolean;
  scene: string;
}

let pending: ComparisonReturn | undefined;

function context(client: QueryClient, libraryName?: string) {
  const scene = demoScene(client);
  if (!scene || !libraryName) return;
  const auth = client.getQueryData<AuthStatusResponse>(queryKeys.authStatus);
  if (!auth?.authenticated || !auth.user?.user_id) return;
  return JSON.stringify([
    scene,
    libraryName,
    getExpectedLibraryId(),
    getLibraryGeneration(),
    auth.user.user_id,
  ]);
}

export function rememberComparison(
  client: QueryClient,
  libraryName: string | undefined,
  passage: PassageRecord,
  targetId: string,
  passagesOnly: boolean,
) {
  const key = context(client, libraryName);
  if (!key) return;
  const token = crypto.randomUUID?.();
  if (!token) return;
  window.history.replaceState({ ...window.history.state, chez37Return: token }, "");
  pending = {
    token,
    context: key,
    passageId: passage.passage_id,
    documentId: passage.document_id,
    hash: passage.passage_hash,
    root: passage.source_root,
    targetId,
    passagesOnly,
    scene: demoScene(client),
  };
}

export function comparisonReturn(client: QueryClient, libraryName?: string) {
  if (
    !pending ||
    window.history.state?.chez37Return !== pending.token ||
    context(client, libraryName) !== pending.context
  )
    return;
  return pending;
}

export function consumeComparison(
  client: QueryClient,
  libraryName: string | undefined,
  passages: PassageRecord[],
) {
  const saved = comparisonReturn(client, libraryName);
  pending = undefined;
  if (!saved) return;
  const match = passages.find(
    (item) =>
      item.passage_id === saved.passageId &&
      item.document_id === saved.documentId &&
      item.source_root === saved.root &&
      item.passage_hash === saved.hash,
  );
  if (!match) return;
  const current = selectedNote(match.relative_path, match.document_id);
  if (
    !current ||
    current.line !== match.start_line ||
    current.line !== match.end_line ||
    current.quote !== match.content.trim()
  )
    return;
  const group = compareNotes(current, demoScene(client));
  const target = group?.members.find((item) => demoId(item) === saved.targetId);
  if (!target) return;
  for (const item of [current, target]) {
    const id = demoId(item);
    // 拍摄集的所有出处都命中“排练厅”。旧详情缓存不能代替本轮可见结果。
    const visible = passages.some(
      (passage) =>
        passage.document_id === id &&
        passage.relative_path === item.path &&
        passage.start_line === item.line &&
        passage.end_line === item.line &&
        passage.content.trim() === item.quote,
    );
    if (!id || !visible) return;
    const detail = client.getQueryState<DocumentDetailResponse>(queryKeys.documentDetail(id));
    if (
      detail?.status !== "success" ||
      detail.isInvalidated ||
      detail.data?.document.id !== id ||
      detail.data.document.relative_path !== item.path ||
      detail.data.content_markdown.replaceAll("\r\n", "\n").trim() !== item.body
    )
      return;
  }
  return saved;
}
