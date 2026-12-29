function conceptShortIdFromPath(notePath: string): string | null {
  const fileName = notePath.split(/[\\/]/).pop() ?? "";
  return /-([0-9a-f]{6,12})\.md$/i.exec(fileName)?.[1] ?? null;
}

export function conceptDisplayName(
  item: {
    readonly name: string;
    readonly note_path: string;
  },
  duplicateNameCount = 1,
): string {
  return formatConceptIdentity(item.name, item.note_path, duplicateNameCount);
}

function formatConceptIdentity(name: string, notePath: string, duplicateNameCount: number): string {
  const shortId = conceptShortIdFromPath(notePath);
  return shortId && duplicateNameCount > 1 ? `${name}·${shortId}` : name;
}

export function annotateDuplicateConceptNames<
  T extends { readonly name: string; readonly note_path: string },
>(items: readonly T[]): T[] {
  const nameCounts = new Map<string, number>();
  for (const item of items) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }

  return items.map((item) => {
    const displayName = formatConceptIdentity(
      item.name,
      item.note_path,
      nameCounts.get(item.name) ?? 1,
    );
    return displayName === item.name ? item : { ...item, name: displayName };
  });
}

export function annotateDuplicateConceptGroups<
  T extends { readonly name: string; readonly note_path: string },
  G extends { readonly items: readonly T[] },
>(groups: readonly G[]): G[] {
  const nameCounts = new Map<string, number>();
  for (const item of groups.flatMap((group) => group.items)) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }

  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const displayName = formatConceptIdentity(
        item.name,
        item.note_path,
        nameCounts.get(item.name) ?? 1,
      );
      return displayName === item.name ? item : { ...item, name: displayName };
    }),
  }));
}
