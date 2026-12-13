import { type AuthContext, CheesesError, type Concept, type Evidence } from "@cheeses/shared";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { loadCurrentSource } from "./loader-current-source.js";
import { canActorSeeAuthor } from "./member-source-dirs.js";
import type { ReadModelStore } from "./read-model.js";
import { locateInOriginalText, tokenizeQuery } from "./sqlite-fts.js";

function unavailable(): never {
  throw new CheesesError(
    422,
    "VALIDATION_ERROR",
    "暂时无法核对出处，综述未写入。请检查来源后重试。",
  );
}

function matchesSource(raw: string, hash: string, ev: Evidence, terms: readonly string[]): boolean {
  const excerpt = ev.excerpt.trim();
  if (!excerpt) return false;
  if (hash === ev.content_hash) {
    // 同一来源版本允许划词片段及双链发现器生成的 300 字截断摘录。
    const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
    if (normalize(raw).includes(normalize(excerpt))) return true;
    const locator = /^L(\d+)$/.exec(ev.locator);
    const line = locator && raw.split(/\r?\n/)[Number(locator[1]) - 1]?.trim();
    if (!line) return false;
    if (
      excerpt.endsWith("…") &&
      Array.from(excerpt).length === 300 &&
      Array.from(line).length > 300 &&
      line.startsWith(excerpt.slice(0, -1))
    )
      return true;
    // 对已存的历史推荐，用同一原文行和概念词复现搜索裁切，不剥掉省略号做模糊匹配。
    return (
      (excerpt.startsWith("…") || excerpt.endsWith("…")) &&
      terms.some(
        (term) => locateInOriginalText(line, term, tokenizeQuery(term))?.snippet === excerpt,
      )
    );
  }
  // 版本变化后只接受唯一完整行。不能将否定句内保留的旧子串或截断前缀视作命中。
  if (excerpt.endsWith("…") && Array.from(excerpt).length === 300) return false;
  return raw.split(/\r?\n/).filter((line) => line.trim() === excerpt).length === 1;
}

/** 综述输入包含该概念的全部确认摘录。仅在概念基准指纹通过后、正式落盘前调用。 */
export function verifyWikiSources(
  root: string,
  store: ReadModelStore,
  concept: Concept,
  auth?: AuthContext,
): void {
  const terms = [concept.name, ...concept.aliases];
  const groups = new Map<string, Evidence[]>();
  for (const ev of concept.evidence) {
    const group = groups.get(ev.document_id);
    if (group) group.push(ev);
    else groups.set(ev.document_id, [ev]);
  }
  const checks: Array<() => void> = [];
  for (const [id, items] of groups) {
    const doc = store.getDocumentById(id)?.document;
    if (
      !doc ||
      doc.mount_status !== "mounted" ||
      doc.excluded_by_blacklist ||
      isBlacklistedRelPath(doc.relative_path, store.getOntology().ignore_paths)
    )
      unavailable();
    if (!canActorSeeAuthor(auth, doc.author_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权核对综述出处，未写入。");
    }
    const { raw, hash, assertUnchanged } = loadCurrentSource(root, doc.relative_path);
    checks.push(assertUnchanged);
    if (!items.every((ev) => matchesSource(raw, hash, ev, terms))) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "无法确认摘录与当前原文一致，综述未写入。请对照出处后再应用或手工编辑。",
      );
    }
  }
  // 再检查先读取的文件，缩小多文档核对期间外部改写的窗口。
  for (const check of checks) check();
}
