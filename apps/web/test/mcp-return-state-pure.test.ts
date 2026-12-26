import {
  type McpReturnScope,
  type McpReturnSnapshot,
  canRestoreMcpReturnSnapshot,
  consumeMcpReturnSnapshot,
  createMcpReturnSnapshot,
} from "@/features/settings/mcp-return-state-pure";
import { describe, expect, it } from "vitest";

const BASE_SCOPE: McpReturnScope = {
  accountId: "acc-owner",
  libraryId: "lib-default",
  libraryGeneration: 3,
};

function makeSnapshotInput(overrides: Partial<McpReturnSnapshot> = {}): McpReturnSnapshot {
  return {
    ...BASE_SCOPE,
    queryInput: "  顺序写盘  ",
    submittedQuery: "  顺序写盘  ",
    detailLevel: "l1",
    targetPassageId: "passage-42",
    documentId: "doc-kafka",
    startLine: 18,
    scrollTop: 320,
    ...overrides,
  };
}

describe("mcp-return-state-pure", () => {
  it("同账号同库同代次下可正常创建并恢复快照", () => {
    const snapshot = createMcpReturnSnapshot(makeSnapshotInput());
    expect(snapshot).toEqual({
      accountId: "acc-owner",
      libraryId: "lib-default",
      libraryGeneration: 3,
      queryInput: "  顺序写盘  ",
      submittedQuery: "顺序写盘",
      detailLevel: "l1",
      targetPassageId: "passage-42",
      documentId: "doc-kafka",
      startLine: 18,
      scrollTop: 320,
    });
    expect(canRestoreMcpReturnSnapshot(snapshot, BASE_SCOPE)).toBe(true);
  });

  it("换账号、切库或知识库代次变更时均拒收并在消费后清空", () => {
    const snapshot = createMcpReturnSnapshot(makeSnapshotInput());
    expect(snapshot).not.toBeNull();

    const changedAccount: McpReturnScope = { ...BASE_SCOPE, accountId: "acc-other" };
    const changedLibrary: McpReturnScope = { ...BASE_SCOPE, libraryId: "lib-work" };
    const changedGeneration: McpReturnScope = { ...BASE_SCOPE, libraryGeneration: 4 };

    for (const scope of [changedAccount, changedLibrary, changedGeneration]) {
      expect(canRestoreMcpReturnSnapshot(snapshot, scope)).toBe(false);
      expect(consumeMcpReturnSnapshot(snapshot, scope)).toEqual({
        restorable: null,
        nextSnapshot: null,
      });
    }
  });

  it("空提交词不建快照", () => {
    expect(createMcpReturnSnapshot(makeSnapshotInput({ submittedQuery: "" }))).toBeNull();
    expect(createMcpReturnSnapshot(makeSnapshotInput({ submittedQuery: "   \t\n " }))).toBeNull();
    expect(canRestoreMcpReturnSnapshot(null, BASE_SCOPE)).toBe(false);
  });

  it("消费后返回 nextSnapshot: null，二次进入不复活", () => {
    const snapshot = createMcpReturnSnapshot(makeSnapshotInput());
    const first = consumeMcpReturnSnapshot(snapshot, BASE_SCOPE);
    expect(first.restorable).toEqual(snapshot);
    expect(first.nextSnapshot).toBeNull();

    const second = consumeMcpReturnSnapshot(first.nextSnapshot, BASE_SCOPE);
    expect(second).toEqual({
      restorable: null,
      nextSnapshot: null,
    });
  });

  it("不保留响应结果数组、原文或令牌等额外字段", () => {
    const dirtyInput = {
      ...makeSnapshotInput(),
      passages: [{ text: "secret" }],
      token: "chs_secret_token",
    } as McpReturnSnapshot;
    const snapshot = createMcpReturnSnapshot(dirtyInput);
    expect(snapshot).not.toBeNull();
    expect(Object.keys(snapshot as McpReturnSnapshot).sort()).toEqual([
      "accountId",
      "detailLevel",
      "documentId",
      "libraryGeneration",
      "libraryId",
      "queryInput",
      "scrollTop",
      "startLine",
      "submittedQuery",
      "targetPassageId",
    ]);
  });
});
