import { type FormatError, SPEC_VERSION } from "@cheeses/shared";
import {
  type Document,
  LineCounter,
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  parseDocument,
  stringify as stringifyYaml,
  visit,
} from "yaml";
import type { z } from "zod";

export type StrictYamlParseResult<T> =
  | { readonly ok: true; readonly data: T; readonly doc: Document }
  | {
      readonly ok: false;
      readonly error: FormatError;
      readonly code: "VALIDATION_ERROR" | "UNSUPPORTED_SPEC_VERSION";
      readonly doc?: Document;
    };

export function findKeyLineInMap(
  doc: Document,
  pathSegments: readonly (string | number)[],
  lineCounter: LineCounter,
  lineOffset: number,
): { line?: number; column?: number } {
  if (pathSegments.length === 0) {
    return { line: 1 + lineOffset, column: 1 };
  }

  // First try looking up the parent map to get the exact pair key range (useful for unrecognized keys or scalar keys)
  const parentPath = pathSegments.slice(0, -1);
  const lastSegment = pathSegments[pathSegments.length - 1];
  const parentNode = parentPath.length === 0 ? doc.contents : doc.getIn(parentPath, true);
  if (isMap(parentNode) && typeof lastSegment === "string") {
    for (const item of parentNode.items) {
      if (isPair(item) && isScalar(item.key) && String(item.key.value) === lastSegment) {
        const range = item.key.range;
        if (range) {
          const pos = lineCounter.linePos(range[0]);
          return { line: pos.line + lineOffset, column: pos.col };
        }
      }
    }
  }

  const node = doc.getIn(pathSegments, true);
  if (isNode(node) && node.range) {
    const pos = lineCounter.linePos(node.range[0]);
    return { line: pos.line + lineOffset, column: pos.col };
  }

  return {};
}

function extractDuplicateKeyField(message: string): string | undefined {
  const match = /Map keys must be unique(?:.*?:\s*([^\s,]+))?/i.exec(message);
  if (match?.[1]) {
    return match[1];
  }
  return undefined;
}

/**
 * Strictly parses a YAML string using eemeli/yaml (`uniqueKeys: true`), rejects anchors/aliases,
 * checks `spec_version === "1.0"`, and validates against the given Zod v4 strict schema.
 * Always reports exact file path, 1-based line number, field name, and human-readable reason.
 */
export function parseStrictYaml<T>(
  rawText: string,
  schema: z.ZodType<T>,
  relFilePath: string,
  lineOffset = 0,
): StrictYamlParseResult<T> {
  const lineCounter = new LineCounter();
  const doc = parseDocument(rawText, {
    uniqueKeys: true,
    merge: false,
    lineCounter,
  });

  if (doc.errors.length > 0) {
    const firstErr = doc.errors[0]!;
    const rawLine = firstErr.linePos?.[0]?.line;
    const rawCol = firstErr.linePos?.[0]?.col;
    const line = rawLine !== undefined ? rawLine + lineOffset : undefined;
    let field: string | undefined;

    if (firstErr.code === "DUPLICATE_KEY") {
      // Extract the duplicate key text directly from the source line when possible
      if (rawLine !== undefined) {
        const srcLine = rawText.split(/\r?\n/)[rawLine - 1] ?? "";
        const keyMatch = /^\s*(?:-\s*)?["']?([^"':#\s][^:'"#]*?)["']?\s*:/.exec(srcLine);
        if (keyMatch?.[1]) {
          field = keyMatch[1].trim();
        }
      }
      field = field ?? extractDuplicateKeyField(firstErr.message);
    }

    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: {
        file: relFilePath,
        ...(line !== undefined ? { line } : {}),
        ...(rawCol !== undefined ? { column: rawCol } : {}),
        ...(field ? { field } : {}),
        message:
          firstErr.code === "DUPLICATE_KEY"
            ? `YAML 存在重复键${field ? ` "${field}"` : ""}：${firstErr.message}`
            : `YAML 语法错误：${firstErr.message}`,
      },
    };
  }

  // Reject YAML anchors and aliases (spec §05: 拒绝 YAML 锚点/别名)
  let anchorOrAliasError: FormatError | null = null;
  visit(doc, {
    Alias(_key, node) {
      const pos = node.range ? lineCounter.linePos(node.range[0]) : undefined;
      anchorOrAliasError = {
        file: relFilePath,
        ...(pos ? { line: pos.line + lineOffset, column: pos.col } : {}),
        message: `禁止使用 YAML 别名（*${node.source}）`,
      };
      return visit.BREAK;
    },
    Node(_key, node) {
      if (!isAlias(node) && "anchor" in node && node.anchor) {
        const pos = node.range ? lineCounter.linePos(node.range[0]) : undefined;
        anchorOrAliasError = {
          file: relFilePath,
          ...(pos ? { line: pos.line + lineOffset, column: pos.col } : {}),
          message: `禁止使用 YAML 锚点（&${String(node.anchor)}）`,
        };
        return visit.BREAK;
      }
      return undefined;
    },
  });

  if (anchorOrAliasError) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: anchorOrAliasError,
    };
  }

  const jsValue: unknown = doc.toJS({ maxAliasCount: 0 });

  if (typeof jsValue !== "object" || jsValue === null || Array.isArray(jsValue)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: {
        file: relFilePath,
        line: 1 + lineOffset,
        message: "YAML 根节点必须为键值对象（mapping）",
      },
    };
  }

  // Explicit spec_version check before full schema check
  const record = jsValue as Record<string, unknown>;
  if (record.spec_version !== SPEC_VERSION) {
    const loc = findKeyLineInMap(doc, ["spec_version"], lineCounter, lineOffset);
    return {
      ok: false,
      code: "UNSUPPORTED_SPEC_VERSION",
      doc,
      error: {
        file: relFilePath,
        ...(loc.line !== undefined ? { line: loc.line } : { line: 1 + lineOffset }),
        ...(loc.column !== undefined ? { column: loc.column } : {}),
        field: "spec_version",
        message:
          record.spec_version === undefined
            ? `缺少必填字段 spec_version（必须为 "${SPEC_VERSION}"）`
            : `不支持的 spec_version "${String(record.spec_version)}"（仅支持 "${SPEC_VERSION}"）`,
      },
    };
  }

  const parsed = schema.safeParse(jsValue);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]!;
    // zod v4: issue.path 为 PropertyKey[]（理论可含 symbol）；真身 YAML 全为字符串键，
    // 此处仅保留 string/number 段供行号定位。
    const schemaPath = firstIssue.path.filter(
      (seg): seg is string | number => typeof seg === "string" || typeof seg === "number",
    );
    let lookupPath: (string | number)[] = [...schemaPath];
    let field = schemaPath.map(String).join(".");

    if (firstIssue.code === "unrecognized_keys" && firstIssue.keys.length > 0) {
      const badKey = firstIssue.keys[0]!;
      lookupPath = [...schemaPath, badKey];
      field = field ? `${field}.${badKey}` : badKey;
    }

    const loc = findKeyLineInMap(doc, lookupPath, lineCounter, lineOffset);
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: {
        file: relFilePath,
        ...(loc.line !== undefined ? { line: loc.line } : {}),
        ...(loc.column !== undefined ? { column: loc.column } : {}),
        ...(field ? { field } : {}),
        message:
          firstIssue.code === "unrecognized_keys"
            ? `存在未定义的非法键 "${firstIssue.keys.join(", ")}"`
            : firstIssue.message,
      },
    };
  }

  return { ok: true, data: parsed.data, doc };
}

/**
 * Serializes a YAML truth file consistently.
 */
export function serializeYamlFile(data: unknown): string {
  return stringifyYaml(data, { lineWidth: 0 });
}
