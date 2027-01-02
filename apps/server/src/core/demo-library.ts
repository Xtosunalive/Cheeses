import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  type OntologyFile,
  OntologyFileSchema,
  type RelationsFile,
  RelationsFileSchema,
  SPEC_VERSION,
  type SourcesFile,
  SourcesFileSchema,
} from "@cheeses/shared";
import {
  DEMO_CONCEPT_TEMPLATES,
  DEMO_ENGINEERING_DOMAIN_ID,
  DEMO_NOTE_TEMPLATES,
  DEMO_OPEN_PASSAGE_DIRS,
  DEMO_RELATION_TEMPLATES,
  DEMO_SEED_TIMESTAMP,
  type DemoConceptTemplate,
} from "./demo-library-templates.js";
import { rmSyncWithRetry } from "./fs-retry.js";
import { createDefaultDecisionsFile, sha256Hex } from "./loader-truth.js";
import { serializeYamlFile } from "./loader-yaml.js";

export { DEMO_LIBRARY_DISPLAY_NAME } from "./demo-library-templates.js";

const DEMO_SANDBOX_PARENT_DIR = "demo-sandboxes";

function normalizeCmp(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveDemoSandboxParent(registryPath: string): string {
  return path.join(path.dirname(path.resolve(registryPath)), DEMO_SANDBOX_PARENT_DIR);
}

/** 严格限定仅允许清理位于 `demo-sandboxes/` 下的隔离目录，绝不触碰任何用户目录。 */
function isInsideDemoSandboxParent(registryPath: string, candidateDir: string): boolean {
  const parent = normalizeCmp(resolveDemoSandboxParent(registryPath));
  let target = normalizeCmp(candidateDir);
  if (fs.existsSync(candidateDir)) {
    try {
      target = normalizeCmp(fs.realpathSync(candidateDir));
    } catch {
      // fall back to resolved path
    }
  }
  let parentReal = parent;
  if (fs.existsSync(resolveDemoSandboxParent(registryPath))) {
    try {
      parentReal = normalizeCmp(fs.realpathSync(resolveDemoSandboxParent(registryPath)));
    } catch {
      // fall back to resolved path
    }
  }
  const rel = path.relative(parentReal, target);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function writeDemoFile(rootDir: string, relPath: string, content: string): void {
  const absPath = path.join(rootDir, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, "utf8");
}

function renderDemoConceptMarkdown(
  concept: DemoConceptTemplate,
  docMeta: ReadonlyMap<string, { readonly relativePath: string; readonly hash: string }>,
): string {
  const frontmatter = {
    spec_version: SPEC_VERSION,
    id: concept.id,
    domain_ids: [...concept.domainIds],
    name: concept.name,
    aliases: [...concept.aliases],
    summary: concept.summary,
    tags: [...concept.tags],
    certification: "certified",
    ontology_version: 1,
    properties: {},
    evidence: concept.evidence.map((ev) => {
      const target = docMeta.get(ev.docId);
      if (!target) {
        throw new Error(`Demo concept ${concept.id} references unknown doc ${ev.docId}`);
      }
      return {
        document_id: ev.docId,
        relative_path: target.relativePath,
        content_hash: ev.staleHash ?? target.hash,
        locator: ev.locator,
        excerpt: ev.excerpt,
      };
    }),
  };

  const yamlBlock = serializeYamlFile(frontmatter).trimEnd();
  const pointsBlock = concept.keyPoints.map((pt) => `- ${pt}`).join("\n");
  return [
    "---",
    yamlBlock,
    "---",
    "",
    `# ${concept.name}`,
    "",
    "## 要点",
    pointsBlock,
    "",
    "## 说明与思考",
    concept.freeBody,
    "",
  ].join("\n");
}

/**
 * 将内置只读示例库模板物化至独立缓存沙盒目录（`<registryDir>/demo-sandboxes/demo-<id>`）：
 * - 每次挂载生成干净隔离沙盒，绝不触碰任何用户真实目录；
 * - 预置 7 篇 `.md` 笔记、4 条示范概念（含 1 处原文变更示例）、3 条关系、3 条待确认双链
 *   及预开放示例目录的 MCP 样板（用户自有库仍恒默认 fail-closed 0 目录开放）。
 */
export function materializeDemoLibrarySandbox(registryPath: string): string {
  const sandboxParent = resolveDemoSandboxParent(registryPath);
  fs.mkdirSync(sandboxParent, { recursive: true });
  const sandboxDir = path.join(sandboxParent, `demo-${crypto.randomUUID().slice(0, 8)}`);
  fs.mkdirSync(sandboxDir, { recursive: true });

  try {
    const docMeta = new Map<string, { relativePath: string; hash: string }>();
    const sourceEntries: SourcesFile["documents"] = [];

    for (const note of DEMO_NOTE_TEMPLATES) {
      writeDemoFile(sandboxDir, note.relativePath, note.content);
      const hash = sha256Hex(note.content);
      docMeta.set(note.id, { relativePath: note.relativePath, hash });
      sourceEntries.push({
        id: note.id,
        relative_path: note.relativePath,
        title: note.title,
        acknowledged_hash: hash,
        ingested_at: DEMO_SEED_TIMESTAMP,
        acknowledged_at: DEMO_SEED_TIMESTAMP,
      });
    }

    const ontology: OntologyFile = OntologyFileSchema.parse({
      spec_version: SPEC_VERSION,
      ontology_version: 1,
      domains: [
        {
          id: DEFAULT_DOMAIN_ID,
          name: DEFAULT_DOMAIN_NAME,
          description: DEFAULT_DOMAIN_DESCRIPTION,
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
        },
        {
          id: DEMO_ENGINEERING_DOMAIN_ID,
          name: "工程实践",
          description: "故障复盘、发版运维与本地检索实践示例",
          color: "teal",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [...DEMO_OPEN_PASSAGE_DIRS],
        },
      ],
      rules: [],
      tags: [],
      source_roots: [],
      ignore_paths: [],
      relation_types: DEFAULT_RELATION_TYPE_DEFS.map((d) => ({ ...d })),
      concept_types: [],
      alias_glossary: [],
      access_policy: {
        mcp_exposure: { allowed_domain_ids: [DEMO_ENGINEERING_DOMAIN_ID] },
        passage_exposure: {
          enabled: true,
          allowed_dir_prefixes: [...DEMO_OPEN_PASSAGE_DIRS],
        },
      },
    });

    const relations: RelationsFile = RelationsFileSchema.parse({
      spec_version: SPEC_VERSION,
      ontology_version: 1,
      relations: DEMO_RELATION_TEMPLATES.map((rel) => ({
        id: rel.id,
        source_id: rel.sourceId,
        target_id: rel.targetId,
        relation_type: rel.relationType,
        rationale: rel.rationale,
        evidence: [],
        assertion_origin: "explicit_human" as const,
        certification: "certified" as const,
        lifecycle: "active" as const,
        ontology_version: 1,
        created_at: DEMO_SEED_TIMESTAMP,
      })),
    });

    const sources: SourcesFile = SourcesFileSchema.parse({
      spec_version: SPEC_VERSION,
      documents: sourceEntries,
    });

    writeDemoFile(sandboxDir, "ontology/ontology.yaml", serializeYamlFile(ontology));
    writeDemoFile(sandboxDir, "ontology/relations.yaml", serializeYamlFile(relations));
    writeDemoFile(sandboxDir, "ontology/sources.yaml", serializeYamlFile(sources));
    writeDemoFile(
      sandboxDir,
      "ontology/decisions.yaml",
      serializeYamlFile(createDefaultDecisionsFile()),
    );

    for (const concept of DEMO_CONCEPT_TEMPLATES) {
      writeDemoFile(
        sandboxDir,
        `concepts/${concept.fileName}`,
        renderDemoConceptMarkdown(concept, docMeta),
      );
    }

    return fs.realpathSync(sandboxDir);
  } catch (err) {
    rmSyncWithRetry(sandboxDir, { recursive: true, force: true });
    throw err;
  }
}

export function removeDemoSandboxDirBestEffort(registryPath: string, targetDir: string): void {
  if (!isInsideDemoSandboxParent(registryPath, targetDir)) {
    return;
  }
  try {
    rmSyncWithRetry(targetDir, { recursive: true, force: true });
  } catch {
    // best-effort cleanup of previous demo sandbox
  }
}
