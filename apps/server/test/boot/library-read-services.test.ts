import { describe, expect, it, vi } from "vitest";
import { createLibraryReadServices } from "../../src/boot/library-read-services.js";

describe("boot/library-read-services（无数据库纯单测）", () => {
  it("装配读服务并注册扫描后钩子与历史采集回调", () => {
    const setAfterScanHook = vi.fn();
    const setDocumentLinksResolver = vi.fn();
    const addAfterScanCallback = vi.fn();
    const res = createLibraryReadServices({
      libraryRealDir: "/tmp/cheeses-unit-read-services",
      store: {} as never,
      command: {} as never,
      collab: {} as never,
      auditChain: {} as never,
      localSecurity: {} as never,
      ai: { piiGuard: { maskForDisplay: (t: string) => t, findLineHits: () => [] } } as never,
      documents: { setAfterScanHook, setDocumentLinksResolver, addAfterScanCallback } as never,
      getLibraryId: () => "lib-test",
      libraryId: "lib-test",
    });

    expect(res.search).toBeDefined();
    expect(res.mcp).toBeDefined();
    expect(res.backup).toBeDefined();
    expect(res.auditChainService).toBeDefined();
    expect(res.passageRetrieval).toBeDefined();
    expect(res.documentLinkIndex).toBeDefined();
    expect(res.documentReferences).toBeDefined();
    expect(setAfterScanHook).toHaveBeenCalledTimes(1);
    expect(setDocumentLinksResolver).toHaveBeenCalledTimes(1);
    // v3.7 W2：回调列表第一位引用刷新、第二位历史采集；BackupService 按绑定库 ID 记恢复起点。
    // v3.7 W3：第三位自动整理排队（实扫变化 → 按许可与范围排队，未许可零排队）。
    expect(addAfterScanCallback).toHaveBeenCalledTimes(3);
    expect(addAfterScanCallback.mock.calls[0]?.[0]).toMatchObject({ name: "document-links" });
    expect(addAfterScanCallback.mock.calls[1]?.[0]).toMatchObject({ name: "evidence-capture" });
    expect(addAfterScanCallback.mock.calls[2]?.[0]).toMatchObject({ name: "evidence-organize" });
    res.documentLinkIndex.clear();
  });
});
