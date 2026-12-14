import { type PassageCursorPayload, PassageCursorPayloadSchema } from "@cheeses/shared";

/**
 * 原段取材游标编解码与库/索引世代校验。
 */
export function encodeCursor(payload: PassageCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): PassageCursorPayload | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const result = PassageCursorPayloadSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function resolveCursorOffset(
  cursor: string | undefined,
  libraryId: string,
  indexEpoch: string,
): { ok: true; offset: number } | { ok: false } {
  if (!cursor) {
    return { ok: true, offset: 0 };
  }
  const parsed = decodeCursor(cursor);
  if (!parsed || parsed.library_id !== libraryId || parsed.index_epoch !== indexEpoch) {
    return { ok: false };
  }
  return { ok: true, offset: parsed.offset };
}
