import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const FILE_WARN_LINES = 320;
const FILE_OVER_LINES = 380;
const FN_WARN_LINES = 150;
const FN_OVER_LINES = 200;

function parseArgs(argv) {
  let json = false;
  let allowNew = false;
  const paths = [];
  for (const arg of argv) {
    if (arg === "--json") json = true;
    else if (arg === "--allow-new") allowNew = true;
    else if (!arg.startsWith("-")) paths.push(arg);
  }
  return { json, allowNew, paths };
}

function getFnName(node, sourceFile) {
  if (node.name && ts.isIdentifier(node.name)) return node.name.text;
  const parent = node.parent;
  if (parent && (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent))) {
    if (ts.isIdentifier(parent.name)) return parent.name.text;
  }
  if (ts.isConstructorDeclaration(node)) return "constructor";
  return `<anonymous@${sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1}>`;
}

function isFunctionLikeWithBody(node) {
  if (!("body" in node) || !node.body) return false;
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}

function scanMaxFunction(filePath, content) {
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, kind);
  let maxLines = 0;
  let maxName = null;

  function visit(node) {
    if (isFunctionLikeWithBody(node)) {
      const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line;
      const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line;
      const lines = end - start + 1;
      if (lines > maxLines) {
        maxLines = lines;
        maxName = getFnName(node, sourceFile);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { maxLines, maxName };
}

function inspectFile(targetPath, allowNew) {
  const resolved = path.resolve(process.cwd(), targetPath);
  if (!fs.existsSync(resolved)) {
    const flag = allowNew ? "NEW" : "MISSING";
    return {
      path: targetPath,
      exists: false,
      lines: 0,
      maxFnLines: null,
      maxFnName: null,
      flags: [flag],
    };
  }
  const content = fs.readFileSync(resolved, "utf8");
  const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  const flags = [];
  if (lines > FILE_OVER_LINES) flags.push("OVER_FILE");
  else if (lines >= FILE_WARN_LINES) flags.push("WARN_FILE");

  let maxFnLines = null;
  let maxFnName = null;
  if (targetPath.endsWith(".ts") || targetPath.endsWith(".tsx")) {
    const scanned = scanMaxFunction(targetPath, content);
    maxFnLines = scanned.maxLines;
    maxFnName = scanned.maxName;
    if (maxFnLines > FN_OVER_LINES) flags.push("OVER_FN");
    else if (maxFnLines >= FN_WARN_LINES) flags.push("WARN_FN");
  }
  if (flags.length === 0) flags.push("OK");
  return { path: targetPath, exists: true, lines, maxFnLines, maxFnName, flags };
}

function formatMarkdown(results) {
  const header = "| Path | Lines | MaxFn | Status |\n| :--- | ---: | ---: | :--- |";
  const rows = results.map((r) => {
    const fnCol =
      r.maxFnLines === null ? "-" : `${r.maxFnLines}${r.maxFnName ? ` (${r.maxFnName})` : ""}`;
    return `| \`${r.path}\` | ${r.exists ? r.lines : "-"} | ${fnCol} | ${r.flags.join(", ")} |`;
  });
  return [header, ...rows].join("\n");
}

function main() {
  const { json, allowNew, paths } = parseArgs(process.argv.slice(2));
  if (paths.length === 0) {
    console.error(
      "Usage: node scripts/preflight-wave.mjs [--json] [--allow-new] <path1> <path2> ...",
    );
    process.exit(1);
  }
  const results = paths.map((p) => inspectFile(p, allowNew));
  const hasFailure = results.some((r) =>
    r.flags.some((f) => f === "MISSING" || f === "OVER_FILE" || f === "OVER_FN"),
  );
  if (json) {
    console.log(JSON.stringify({ ok: !hasFailure, results }, null, 2));
  } else {
    console.log(formatMarkdown(results));
  }
  process.exit(hasFailure ? 1 : 0);
}

main();
