import { REQUIREMENTS, ensure, readFile } from "./catalog.mjs";
import { INTERACTIONS, compareSigned, inspectDesign, validateConfirmations } from "./design.mjs";
import { git, tagCommit } from "./git.mjs";
import { parseReuseManifest, validatePreview } from "./spec.mjs";

function versionOf(spec) {
  return spec.match(/v(\d+\.\d+)\.md$/)[1];
}

// A spec authorizes product code only once its ready stage without blockers, and with a signed
// preview when one is required, is on the base commit.
export function baseStatus(root, state, spec) {
  if (!state.tracked.has(spec)) return {};
  const read = (file) => git(root, ["show", `${state.base}:${file}`]);
  const manifest = parseReuseManifest(read(spec));
  const { required, signed } = validatePreview(manifest.preview, versionOf(spec));
  const ready =
    manifest.stage === "ready" && Array.isArray(manifest.blockers) && !manifest.blockers.length;
  const authorized =
    ready && (!required || (Boolean(signed) && designFor(root, spec, manifest, read).complete));
  return { authorized, required, signed };
}

// After signing, the approval commit keeps the original index even when main drops the package.
function designFor(root, spec, manifest, read) {
  const { preview, confirmations } = manifest;
  if (!preview.signed) return inspectDesign(manifest, spec, read, { read, confirmations });
  const commit = preview.signed;
  const archived = (file) => git(root, ["show", `${commit}:${file}`]);
  try {
    const approved = parseReuseManifest(archived(spec));
    const version = versionOf(spec);
    ensure(
      approved.preview?.required === true &&
        approved.preview.tag === preview.tag &&
        !approved.preview.signed,
      "签收提交须为对应的未签收样稿",
    );
    const packages = validateConfirmations(archived, approved, version, approved.preview);
    const review = { read: archived, confirmations: packages, commit };
    const design = inspectDesign(manifest, spec, read, review);
    compareSigned(design, inspectDesign(approved, spec, archived, review));
    return design;
  } catch {
    const design = inspectDesign(manifest, spec, read);
    design.complete = false;
    design.issue = "history";
    design.missing.push(`无法核对签收提交 ${commit} 的确认包，请检查标签历史和索引`);
    return design;
  }
}

// Evaluate every release, including those not selected for the change or the CLI report.
export function checkPreview(root, state, item, base, errors) {
  const { spec, preview } = item;
  if (base.required && !preview.required) errors.push(`${spec} 不能移除基线的 preview.required`);
  if (preview.required) {
    const design = designFor(root, spec, item.manifest, (path) => readFile(root, path));
    item.design = design;
    if (preview.signed || base.signed) {
      for (const file of [
        spec,
        REQUIREMENTS,
        INTERACTIONS,
        `docs/reviews/v${versionOf(spec)}-确认包.md`,
      ]) {
        if (state.partial.has(file)) {
          design.complete = false;
          design.issue = "partial";
          design.missing.push(`${file} 签收设计存在部分暂存冲突`);
        }
      }
    }
    if (!design.complete) {
      item.next = "设计不完整，先补01/07";
      if (preview.signed || design.issue === "partial")
        errors.push(`${spec} ${item.next}`, ...design.missing);
    }
  }
  preview.signed_verified = false;
  if (!preview.signed) return;
  const signedCommit = tagCommit(root, preview.tag);
  if (signedCommit !== preview.signed) {
    errors.push(
      signedCommit
        ? `预览签收标签 ${preview.tag} 指向 ${signedCommit}，与 preview.signed ${preview.signed} 不符`
        : `预览签收标签 ${preview.tag} 在本地和 origin 都不存在，preview.signed ${preview.signed} 无法核对`,
    );
    item.recovery = "history";
    return;
  }
  preview.signed_verified = item.design?.complete !== false;
}

export function previewHolds(reports, route, files, errors) {
  const webChanged = files.some((file) => file.startsWith("apps/web/src/"));
  const holds = reports.filter(({ preview }) => preview.required && !preview.signed_verified);
  for (const { spec, preview } of holds) {
    if (route.route === "preview" && spec === route.selected) continue;
    if (webChanged)
      errors.push(`${preview.tag} 未签收，预览签收并写入 preview.signed 前不能改动 apps/web/src`);
    if (
      route.selected &&
      route.selected !== spec &&
      files.some((file) => /^(?:apps|packages)\/[^/]+\/src\//.test(file))
    )
      errors.push(`${spec} 预览未签收，不能借用 ${route.selected} 开工`);
  }
  return holds;
}
