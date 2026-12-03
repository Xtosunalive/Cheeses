import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { CommandService } from "../../src/core/command.js";
import { loadDecisionsFile } from "../../src/core/loader-truth.js";
import {
  buildRejectionDecision,
  conceptFingerprint,
  isRejectedConcept,
  normalizeTerm,
} from "../../src/core/normalize.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

describe("core/normalize & decisions.yaml suppression", () => {
  it("normalizes case, surrounding/internal spaces, and full-width/half-width characters to the same fingerprint", () => {
    expect(normalizeTerm("  Kafka ")).toBe("kafka");
    expect(normalizeTerm("Ｋａｆｋａ")).toBe("kafka");
    expect(normalizeTerm("Apache   Kafka")).toBe("apache kafka");
    expect(conceptFingerprint("  Kafka ")).toBe(conceptFingerprint("kafka"));
    expect(conceptFingerprint("ＫＡＦＫＡ")).toBe("concept:kafka");
  });

  it("suppresses only the exact (fingerprint, document_id, document_hash) tuple without affecting other words or changed hashes", () => {
    const docId1 = "doc-1";
    const docId2 = "doc-2";
    const hashV1 = "sha256:1111";
    const hashV2 = "sha256:2222";

    const decisions = [buildRejectionDecision("  Kafka ", docId1, hashV1)];

    // Same document + same hash + normalized variant -> suppressed forever
    expect(isRejectedConcept(decisions, "kafka", docId1, hashV1)).toBe(true);
    expect(isRejectedConcept(decisions, "  KAFKA  ", docId1, hashV1)).toBe(true);
    expect(isRejectedConcept(decisions, "Ｋａｆｋａ", docId1, hashV1)).toBe(true);

    // Different term in the SAME document + SAME hash -> NOT affected
    expect(isRejectedConcept(decisions, "死信队列", docId1, hashV1)).toBe(false);

    // Same term in the SAME document after content hash changed -> allowed to re-prompt
    expect(isRejectedConcept(decisions, "Kafka", docId1, hashV2)).toBe(false);

    // Same term in a DIFFERENT document -> allowed to re-prompt
    expect(isRejectedConcept(decisions, "Kafka", docId2, hashV1)).toBe(false);
  });

  it("persists rejection fingerprint to decisions.yaml without bumping ontology_version and survives rebuildIndex", async () => {
    const vault = createTempVault();
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    await command.rebuildIndex();

    const initialVersion = store.getMeta().currentOntologyVersion;

    store.upsertPendingConcept({
      pending_key: normalizeTerm("测试噪音词"),
      name: "测试噪音词",
      certification: "pending",
      evidence: [
        {
          document_id: "doc-noise-1",
          relative_path: "notes/demo.md",
          content_hash: "sha256:aaaa",
          locator: "L5",
          excerpt: "这里有一个 [[测试噪音词]] 示例。",
        },
      ],
    });

    const res = await command.rejectPendingConcept(normalizeTerm("测试噪音词"));
    expect(res.rejected).toBe(true);
    expect(store.getPendingConcept(normalizeTerm("测试噪音词"))).toBeUndefined();
    expect(store.getMeta().currentOntologyVersion).toBe(initialVersion);

    // Rebuild index from disk and verify permanent rejection fingerprint persists
    await command.rebuildIndex();
    const { file: decisionsFile } = loadDecisionsFile(vault.realDir);
    expect(decisionsFile.decisions).toHaveLength(1);
    expect(
      isRejectedConcept(store.getDecisions(), "  测试噪音词 ", "doc-noise-1", "sha256:aaaa"),
    ).toBe(true);
    expect(
      isRejectedConcept(store.getDecisions(), "测试噪音词", "doc-noise-1", "sha256:bbbb"),
    ).toBe(false);
  });
});
