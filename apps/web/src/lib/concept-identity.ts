function conceptShortIdFromPath(notePath: string): string | null {
  const fileName = notePath.split(/[\\/]/).pop() ?? "";
  return /-([0-9a-f]{6,12})\.md$/i.exec(fileName)?.[1] ?? null;
}

export function conceptDisplayName(item: {
  readonly name: string;
  readonly note_path: string;
}): string {
  return formatConceptIdentity(item.name, item.note_path);
}

function formatConceptIdentity(name: string, notePath: string): string {
  const shortId = conceptShortIdFromPath(notePath);
  return shortId ? `${name}·${shortId}` : name;
}

export function annotateDuplicateConceptNames<
  T extends { readonly name: string; readonly note_path: string },
>(items: readonly T[]): T[] {
  const nameCounts = new Map<string, number>();
  for (const item of items) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }

  return items.map((item) => {
    if ((nameCounts.get(item.name) ?? 0) < 2) return item;
    const shortId = conceptShortIdFromPath(item.note_path);
    return shortId ? { ...item, name: `${item.name}·${shortId}` } : item;
  });
}
