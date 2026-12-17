import { CheesesError, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { updateConceptImpl } from "../../src/core/command-concept-update.js";
import type { CommandKernel } from "../../src/core/command.js";

describe("command-concept-update (pure gate checks, zero DB/scan)", () => {
  it("throws 404 when concept does not exist", async () => {
    const kernel = {
      store: { getConceptById: () => undefined },
    } as unknown as CommandKernel;

    const pending = updateConceptImpl(kernel, "missing-id", {
      name: "A",
      summary: "S",
      key_points: ["K1", "K2"],
      expected_file_sha256: "sha",
    });
    await expect(pending).rejects.toThrowError(CheesesError);
    await expect(pending).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("throws 422 when concept format_status is invalid", async () => {
    const kernel = {
      store: {
        getConceptById: () => ({
          concept: {
            id: "c-1",
            domain_ids: [DEFAULT_DOMAIN_ID],
            name: "Broken",
            aliases: [],
            summary: "s",
            key_points: [],
            properties: {},
            tags: [],
            evidence: [],
            lifecycle: "active",
            certification: "certified",
            format_status: "invalid",
            note_path: "concepts/c-1.md",
            ontology_version: 1,
          },
          file_sha256: "sha",
          free_body_markdown: "",
          has_key_points_heading: false,
          format_error: { file: "concepts/c-1.md", message: "bad yaml", line: 2 },
        }),
      },
    } as unknown as CommandKernel;

    await expect(
      updateConceptImpl(kernel, "c-1", {
        name: "Broken",
        summary: "S",
        key_points: ["K1", "K2"],
        expected_file_sha256: "sha",
      }),
    ).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
  });
});
