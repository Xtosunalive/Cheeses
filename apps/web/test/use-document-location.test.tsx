// @vitest-environment happy-dom
import type { DocumentMentionEntry } from "@/features/sources/document-mentions";
import { useDocumentLocation } from "@/features/sources/useDocumentLocation";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

function makeMention(entityKey: string, lines: number[]): DocumentMentionEntry {
  return {
    entityKey,
    lines,
    colorIndex: 0,
    item: {
      kind: "certified",
      id: "c-1",
      name: "缓存雪崩",
      locator: `L${lines[0] ?? 1}`,
      excerpt: "摘要",
    },
  } as unknown as DocumentMentionEntry;
}

describe("useDocumentLocation (M37 Step 0 pure split)", () => {
  it("tracks focusedLine priority, concept selection toggle, and rejected pending cleanup", () => {
    const mentions = [makeMention("certified::c-1", [4, 9]), makeMention("pending::pk-1", [15])];
    const { result } = renderHook(() =>
      useDocumentLocation({
        documentId: "doc-1",
        initialLine: 2,
        detailLoaded: true,
        enrichedMentions: mentions,
      }),
    );

    expect(result.current.focusedLine).toBe(2);

    act(() => {
      result.current.handleSelectConceptEntity("certified::c-1", 9);
    });
    expect(result.current.activeEntityKey).toBe("certified::c-1");
    expect(result.current.focusedLine).toBe(9);

    // 再次点击同一概念且未传行号时取消高亮
    act(() => {
      result.current.handleSelectConceptEntity("certified::c-1");
    });
    expect(result.current.activeEntityKey).toBeNull();
    expect(result.current.focusedLine).toBeNull();

    // 打开待确认抽屉并拒绝该待确认项时同步清理状态
    act(() => {
      result.current.openMentionEditDrawer({
        kind: "pending",
        entityKey: "pending::pk-1",
        pendingKey: "pk-1",
        name: "候选",
        lineNo: 15,
      });
    });
    expect(result.current.focusedLine).toBe(15);

    act(() => {
      result.current.clearRejectedPending("pk-1");
    });
    expect(result.current.activeEntityKey).toBeNull();
    expect(result.current.drawerTarget).toBeNull();
  });
});
