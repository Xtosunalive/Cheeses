import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createLibraryReadServices } from "../../src/boot/library-read-services.js";

describe("boot/library-read-services（无数据库纯单测）", () => {
  it("装配读服务并注册扫描后钩子与历史采集回调", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-unit-read-services-"));
    const setAfterScanHook = vi.fn();
    const setDocumentLinksResolver = vi.fn();
    const addAfterScanCallback = vi.fn();
    try {
      const res = createLibraryReadServices({
        libraryRealDir: tmpDir,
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
      // v3.10 W1/W3：回调列表第一位引用刷新、第二位向量增量排队、第三位孤儿摘要清理。
      expect(addAfterScanCallback).toHaveBeenCalledTimes(3);
      expect(addAfterScanCallback.mock.calls[0]?.[0]).toMatchObject({ name: "document-links" });
      expect(addAfterScanCallback.mock.calls[1]?.[0]).toMatchObject({ name: "vector-embeddings" });
      expect(addAfterScanCallback.mock.calls[2]?.[0]).toMatchObject({ name: "summary-orphans" });
      res.documentLinkIndex.clear();
      res.embeddingQueue.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
