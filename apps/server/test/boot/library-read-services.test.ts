import { describe, expect, it, vi } from "vitest";
import { createLibraryReadServices } from "../../src/boot/library-read-services.js";

describe("boot/library-read-services（无数据库纯单测）", () => {
  it("装配读服务并注册扫描后钩子", () => {
    const setAfterScanHook = vi.fn();
    const setDocumentLinksResolver = vi.fn();
    const res = createLibraryReadServices({
      libraryRealDir: "/tmp/cheeses-unit-read-services",
      store: {} as never,
      command: {} as never,
      collab: {} as never,
      auditChain: {} as never,
      localSecurity: {} as never,
      ai: { piiGuard: { maskForDisplay: (t: string) => t, findLineHits: () => [] } } as never,
      documents: { setAfterScanHook, setDocumentLinksResolver } as never,
      getLibraryId: () => "lib-test",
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
    res.documentLinkIndex.clear();
  });
});
