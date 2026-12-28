import {
  type AccessPolicy,
  CheesesError,
  DEFAULT_PASSAGE_EXPOSURE_POLICY,
  type IgnorePathEntry,
  type PassageExposurePolicy,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  type McpPassageDocLike,
  isPassageDocAuthorizedForMcp,
  isPathExposedToMcpPassages,
  normalizePassageExposurePrefixes,
  resolvePassageExposurePolicy,
} from "../../src/core/passage-exposure.js";
import { POLICY_CAPABILITIES, type PolicyFacts, evaluatePolicy } from "../../src/core/policy.js";

function makeAccessPolicy(passageExposure?: PassageExposurePolicy): AccessPolicy {
  return {
    ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
    mcp_exposure: { allowed_domain_ids: [] },
    ...(passageExposure !== undefined ? { passage_exposure: passageExposure } : {}),
  };
}

function makeIgnore(pathPrefix: string, sourceRoot = "default"): IgnorePathEntry {
  return { source_root: sourceRoot, path_prefix: pathPrefix };
}

function expectVal21(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(CheesesError);
  const cheesesErr = caught as CheesesError;
  expect(cheesesErr.status).toBe(422);
  expect(cheesesErr.code).toBe("VALIDATION_ERROR");
  expect(cheesesErr.details?.[0]?.rule).toBe("VAL-21");
  expect(cheesesErr.details?.[0]?.field).toBe("passage_exposure.allowed_dir_prefixes");
}

describe("passage-exposure pure policy (v3.8 W4)", () => {
  it("resolves omitted passage_exposure to default disabled policy", () => {
    expect(resolvePassageExposurePolicy(undefined)).toEqual(DEFAULT_PASSAGE_EXPOSURE_POLICY);
    expect(resolvePassageExposurePolicy(makeAccessPolicy())).toEqual({
      enabled: false,
      allowed_dir_prefixes: [],
    });
  });

  it("denies all paths when disabled or allowed_dir_prefixes is empty", () => {
    expect(
      isPathExposedToMcpPassages(
        "notes/a.md",
        { enabled: false, allowed_dir_prefixes: ["notes"] },
        [],
      ),
    ).toBe(false);
    expect(
      isPathExposedToMcpPassages("notes/a.md", { enabled: true, allowed_dir_prefixes: [] }, []),
    ).toBe(false);
    expect(isPathExposedToMcpPassages("notes/a.md", undefined, [])).toBe(false);
  });

  it("matches strictly on segment boundary and rejects sibling prefix leakage", () => {
    const policy: PassageExposurePolicy = { enabled: true, allowed_dir_prefixes: ["notes"] };
    expect(isPathExposedToMcpPassages("notes/a.md", policy, [])).toBe(true);
    expect(isPathExposedToMcpPassages("notes/sub/b.md", policy, [])).toBe(true);
    expect(isPathExposedToMcpPassages("notes", policy, [])).toBe(true);
    expect(isPathExposedToMcpPassages("notes-private/a.md", policy, [])).toBe(false);
    expect(isPathExposedToMcpPassages("other/notes/a.md", policy, [])).toBe(false);
  });

  it("active ignore_paths exclusion overrides open dirs (exact and nested)", () => {
    const policy: PassageExposurePolicy = { enabled: true, allowed_dir_prefixes: ["notes"] };
    expect(isPathExposedToMcpPassages("notes/a.md", policy, [makeIgnore("notes")])).toBe(false);
    expect(
      isPathExposedToMcpPassages("notes/secret/a.md", policy, [makeIgnore("notes/secret")]),
    ).toBe(false);
    expect(
      isPathExposedToMcpPassages("notes/public/a.md", policy, [makeIgnore("notes/secret")]),
    ).toBe(true);
  });

  it("rejects system hard-excluded dirs in both normalization (422 VAL-21) and matching", () => {
    const hardExcluded = [".git", ".obsidian", ".cheeses", "concepts", "ontology", "Concepts/sub"];
    for (const dir of hardExcluded) {
      expectVal21(() => normalizePassageExposurePrefixes([dir]));
      const forcedPolicy: PassageExposurePolicy = { enabled: true, allowed_dir_prefixes: [dir] };
      expect(isPathExposedToMcpPassages(`${dir}/file.md`, forcedPolicy, [])).toBe(false);
    }
    expect(
      isPathExposedToMcpPassages(
        "notes/.hidden/secret.md",
        { enabled: true, allowed_dir_prefixes: ["notes"] },
        [],
      ),
    ).toBe(false);
  });

  it("rejects traversal, absolute paths, null bytes, empty/whitespace, and hidden segments (422 VAL-21)", () => {
    const invalidInputs = [
      "",
      "   ",
      "/",
      "./",
      ".",
      "notes\0/sub",
      "/etc",
      "/notes",
      "\\notes",
      "\\\\server\\share",
      "C:\\notes",
      "D:notes",
      "../secret",
      "notes/../secret",
      "notes/./sub",
      "notes//sub",
      ".hidden",
      "notes/.hidden",
    ];
    for (const bad of invalidInputs) {
      expectVal21(() => normalizePassageExposurePrefixes([bad]));
    }
  });

  it("normalizes NFC unicode, backslashes, and strips ./ and slashes with order-preserving deduplication", () => {
    const result = normalizePassageExposurePrefixes([
      "cafe\u0301/",
      "./caf\u00e9",
      "notes\\sub/",
      "./notes/sub",
      "面试/",
    ]);
    expect(result).toEqual(["caf\u00e9", "notes/sub", "面试"]);
  });

  it("isPassageDocAuthorizedForMcp rejects unmounted, blacklisted, and member-private docs", () => {
    const policy = makeAccessPolicy({ enabled: true, allowed_dir_prefixes: ["notes"] });
    const baseDoc: McpPassageDocLike = {
      relative_path: "notes/a.md",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      author_user_id: null,
    };
    expect(isPassageDocAuthorizedForMcp(baseDoc, policy, [])).toBe(true);
    expect(isPassageDocAuthorizedForMcp(undefined, policy, [])).toBe(false);
    expect(isPassageDocAuthorizedForMcp({ ...baseDoc, mount_status: "missing" }, policy, [])).toBe(
      false,
    );
    expect(
      isPassageDocAuthorizedForMcp({ ...baseDoc, excluded_by_blacklist: true }, policy, []),
    ).toBe(false);
    expect(
      isPassageDocAuthorizedForMcp({ ...baseDoc, author_user_id: "user-bob" }, policy, []),
    ).toBe(false);
    expect(isPassageDocAuthorizedForMcp(baseDoc, policy, [makeIgnore("notes")])).toBe(false);
  });

  it("isPassageDocAuthorizedForMcp allows unlocked owner docs and isolates member material", () => {
    const policy = makeAccessPolicy({ enabled: true, allowed_dir_prefixes: ["notes"] });
    const baseDoc: McpPassageDocLike = {
      relative_path: "notes/a.md",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      author_user_id: "owner-alice",
    };

    expect(isPassageDocAuthorizedForMcp(baseDoc, policy, [], "owner-alice")).toBe(true);
    expect(
      isPassageDocAuthorizedForMcp({ ...baseDoc, author_locked: true }, policy, [], "owner-alice"),
    ).toBe(false);
    expect(isPassageDocAuthorizedForMcp(baseDoc, policy, [], "user-bob")).toBe(false);
    expect(isPassageDocAuthorizedForMcp(baseDoc, policy, [], null)).toBe(false);
    expect(isPassageDocAuthorizedForMcp(baseDoc, policy, [])).toBe(false);
  });

  it("evaluatePolicy supports mcp.passages capability with blacklist priority", () => {
    expect(POLICY_CAPABILITIES).toContain("mcp.passages");
    const facts: PolicyFacts = {
      access_policy: makeAccessPolicy({ enabled: true, allowed_dir_prefixes: ["notes"] }),
      ignore_path_prefixes: ["notes/private"],
    };

    const allowedDecision = evaluatePolicy(
      { kind: "ai_consumer" },
      "mcp.passages",
      { kind: "document", document_id: "d1", relative_path: "notes/public.md" },
      "local_loopback",
      facts,
    );
    expect(allowedDecision.decision).toBe("allow");

    const blacklistedDecision = evaluatePolicy(
      { kind: "ai_consumer" },
      "mcp.passages",
      { kind: "document", document_id: "d2", relative_path: "notes/private/p.md" },
      "local_loopback",
      facts,
    );
    expect(blacklistedDecision.decision).toBe("deny");
    expect(blacklistedDecision.reasons[0]).toContain("黑名单");

    const outOfScopeDecision = evaluatePolicy(
      { kind: "ai_consumer" },
      "mcp.passages",
      { kind: "document", document_id: "d3", relative_path: "notes-other/x.md" },
      "local_loopback",
      facts,
    );
    expect(outOfScopeDecision.decision).toBe("deny");
  });
});
