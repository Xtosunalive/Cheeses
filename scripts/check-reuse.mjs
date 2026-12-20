import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { ensure, loadCatalog } from "./reuse/catalog.mjs";
import { inspectChanges } from "./reuse/changes.mjs";
import { git, snapshot, tagCommit, tagOnBranch } from "./reuse/git.mjs";
import { evaluateSpec, parseReuseManifest } from "./reuse/spec.mjs";

export { parseReuseManifest, parseDerivationManifest } from "./reuse/spec.mjs";

const RELEASE = /^docs\/releases\/v(\d+)\.(\d+)\.md$/;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;
const PREVIEW_BRANCH = /^codex\/v(\d+\.\d+)-preview$/;
const NEW_PAGE = /^apps\/web\/src\/features\/.+(?:View|Panel|Page|Overview|Modal)\.tsx$/;
const PATCH_RISK =
  "补丁路线无法静态判断改动是修复还是新功能，合并前须人工核对 touched_capabilities 中的触及能力";
const PARTIAL_RISK = (file) =>
  `${file} 在索引与工作区都有改动，门禁按工作区内容检查，实际提交内容可能不同`;

// release-please bumps the patch version on main without touching the catalog,
// so the catalog stays valid for the whole major.minor line it was taken from.
function ensureCatalogLine(catalogBaseline, version) {
  const catalog = catalogBaseline.match(VERSION)?.slice(1).map(Number);
  const release = version.match(VERSION)?.slice(1).map(Number);
  ensure(release, `Git 基线 package.json 版本无效 ${version}`);
  ensure(
    catalog[0] === release[0] && catalog[1] === release[1] && catalog[2] <= release[2],
    `目录 baseline_id ${catalogBaseline} 必须与 Git 基线 package.json ${version} 同属一个 major.minor 且不晚于它`,
  );
}

function selectSpecs(root, snapshot, { specPath, patch, ready, previewVersion }, baseline) {
  const changed = snapshot.files.filter((file) => RELEASE.test(file));
  const explicit = path.isAbsolute(specPath ?? "") ? path.relative(root, specPath) : specPath;
  const spec = explicit?.split(path.sep).join("/");
  if (specPath !== undefined) ensure(RELEASE.test(spec), "--spec 需要 docs/releases/vX.Y.md");
  ensure(
    !patch || (!ready && !spec && !changed.length),
    "--patch 与 --ready、--spec 或切片变更冲突",
  );
  const [major, minor] = baseline.slice(1).split(".").map(Number);
  const directory = "docs/releases";
  const active = fs
    .readdirSync(path.join(root, directory))
    .map((name) => `${directory}/${name}`)
    .filter((file) => {
      const match = file.match(RELEASE);
      return (
        match &&
        (Number(match[1]) > major || (Number(match[1]) === major && Number(match[2]) > minor))
      );
    });
  // A codex/vX.Y-preview branch builds the preview of the active spec vX.Y. selected stays
  // empty when vX.Y is not active.
  if (previewVersion) {
    const previewSpec = `${directory}/v${previewVersion}.md`;
    const selected = active.includes(previewSpec) ? previewSpec : undefined;
    return { active, selected, previewSpec, route: "preview" };
  }
  if (patch) return { active, route: "patch" };
  for (const file of changed) ensure(active.includes(file), `切片缺失或已冻结 ${file}`);
  if (spec) ensure(active.includes(spec), `--spec 切片缺失或已冻结 ${spec}`);
  ensure(changed.length <= 1 || spec, "同时改动多个切片，请用 --spec 指定本次变更归属");
  const selected = spec ?? changed[0] ?? (ready && active.length === 1 ? active[0] : undefined);
  if (ready) ensure(selected, "--ready 需要唯一活跃切片或 --spec 显式选择");
  return { active, selected, route: selected ? "spec" : "check" };
}

// A spec authorizes product code only once its ready stage without blockers, and with a signed
// preview when one is required, is on the base commit.
function authorizedAtBase(root, state, spec) {
  if (!state.tracked.has(spec)) return false;
  try {
    const manifest = parseReuseManifest(git(root, ["show", `${state.base}:${spec}`]));
    const unsignedPreview = manifest.preview?.required === true && !manifest.preview.signed;
    return (
      manifest.stage === "ready" &&
      Array.isArray(manifest.blockers) &&
      !manifest.blockers.length &&
      !unsignedPreview
    );
  } catch {
    return false;
  }
}

export function checkReuse({ repoRoot, base = "origin/main", changedFiles, dRoot, ...options }) {
  const errors = [];
  const result = { ok: false, ready: false, errors };
  try {
    const state = snapshot(repoRoot, base);
    result.base = state.base;
    if (changedFiles) state.files = changedFiles;
    const catalog = loadCatalog(repoRoot);
    result.catalog_size = catalog.capabilities.size;
    result.baseline = catalog.baseline;
    const version = JSON.parse(git(repoRoot, ["show", `${state.base}:package.json`])).version;
    ensure(
      typeof version === "string" && VERSION.test(version),
      `Git 基线 package.json 版本无效 ${version}`,
    );
    const branch = options.branch ?? git(repoRoot, ["branch", "--show-current"]).trim();
    const previewVersion = PREVIEW_BRANCH.exec(branch)?.[1];
    const route = selectSpecs(
      repoRoot,
      state,
      { ...options, patch: options.patch && !previewVersion, previewVersion },
      `v${version}`,
    );
    // Without spec edits every active spec is unchanged from the base, so one spec authorized
    // at the base with no other active spec means nothing else is gated.
    const specChanged = state.files.some((file) => RELEASE.test(file));
    if (route.route === "check" && !specChanged) {
      const candidates = route.active.filter((spec) => authorizedAtBase(repoRoot, state, spec));
      if (candidates.length === 1 && route.active.length === 1) {
        route.selected = candidates[0];
        route.route = "spec";
        result.selected_by = "baseline-ready";
      }
    }
    result.route = route.route;
    result.active_specs = route.active;
    const previewRoute = route.route === "preview";
    if (previewRoute && !route.selected)
      errors.push(
        `样稿分支 ${branch} 的版本与活跃规格不一致，${route.previewSpec} 不是活跃规格（活跃规格 ${route.active.join("、") || "无"}）`,
      );
    if (previewRoute && options.pullRequest)
      errors.push(
        `样稿分支 ${branch} 不可合入 main，签收后另开规格 PR 写入 preview.signed 并删除预览 blocker`,
      );
    if (route.active.length) ensureCatalogLine(catalog.baseline, version);
    const evaluated = new Map();
    for (const file of route.active) {
      evaluated.set(file, evaluateSpec(repoRoot, file, catalog, errors, dRoot));
    }
    const selected = evaluated.get(route.selected);
    const report = selected ?? (evaluated.size === 1 ? evaluated.values().next().value : undefined);
    if (report) Object.assign(result, report);
    const reports = [...evaluated.values()];
    result.unverified_external_sources = [
      ...new Set(reports.flatMap((item) => item.unverified_external_sources)),
    ];
    const gated = reports
      .filter((item) => item.stage === "preflight" || item.blockers.length)
      .map((item) => item.spec);
    const authorized = new Set(
      route.active.filter((spec) => authorizedAtBase(repoRoot, state, spec)),
    );
    const holding = route.active.filter(
      (spec) => state.tracked.has(spec) && (gated.includes(spec) || !authorized.has(spec)),
    );
    for (const item of reports) {
      const addedReady = !state.tracked.has(item.spec) && !gated.includes(item.spec);
      if (addedReady && holding.length)
        errors.push(
          `新增 ready 切片 ${item.spec} 与尚未获准开工的 ${holding.join("、")} 同在一次改动，开工授权须先单独合入 main`,
        );
    }
    let authorization;
    if (selected && !authorized.has(selected.spec))
      authorization = state.tracked.has(selected.spec)
        ? `切片 ${selected.spec} 在基线提交中尚未获准开工`
        : `切片 ${selected.spec} 不在基线提交中`;
    result.changes = inspectChanges(
      repoRoot,
      state,
      catalog,
      { selected, patch: route.route === "patch", preview: previewRoute, gated, authorization },
      errors,
    );
    result.touched_capabilities = [...new Set(result.changes.protected.map((item) => item.id))];
    // preview.required holds W1 and apps/web/src on every route and branch until preview.signed
    // names the commit of the preview tag, locally or on origin. A tag alone or the patch route
    // never stands in for the signature. Only the preview route of an unsigned spec may change
    // apps/web/src, and its PR never merges.
    const preview = report?.preview;
    const webChanged = state.files.some((file) => file.startsWith("apps/web/src/"));
    const signedCommit = preview?.signed ? tagCommit(repoRoot, preview.tag) : null;
    const signedVerified = Boolean(preview?.signed) && signedCommit === preview.signed;
    if (preview?.signed && !signedVerified)
      errors.push(
        signedCommit
          ? `预览签收标签 ${preview.tag} 指向 ${signedCommit}，与 preview.signed ${preview.signed} 不符`
          : `预览签收标签 ${preview.tag} 在本地和 origin 都不存在，preview.signed ${preview.signed} 无法核对`,
      );
    const unsigned = Boolean(preview?.required) && !signedVerified;
    if (previewRoute && route.selected && !unsigned)
      errors.push(
        `样稿分支 ${branch} 只在 ${route.selected} 的 preview.required=true 且未签收时可用`,
      );
    if (unsigned && webChanged && !previewRoute)
      errors.push(`${preview.tag} 未签收，预览签收并写入 preview.signed 前不能改动 apps/web/src`);
    // A new page component needs an active spec whose preview is required and signed, on every
    // route except the preview branch. pre-push reads pages.errors from this same check.
    const added = state.files.filter((file) => NEW_PAGE.test(file) && !state.tracked.has(file));
    const pageErrors = previewRoute
      ? []
      : added.map((file) => {
          if (!report)
            return `新增页面组件 ${file} 缺少活跃规格，须先登记规格并完成预览签收（多个活跃规格时用 --spec 选择）`;
          if (preview?.required !== true)
            return `新增页面组件 ${file} 所属规格 ${report.spec} 未要求预览签收，须设 preview.required=true 并签收`;
          return signedVerified
            ? null
            : `新增页面组件 ${file} 所属规格 ${report.spec} 的预览 ${preview.tag} 未签收`;
        });
    result.pages = { added, errors: pageErrors.filter(Boolean) };
    errors.push(...result.pages.errors);
    if (preview) {
      result.preview = {
        ...preview,
        signed_verified: signedVerified,
        tag_on_branch: tagOnBranch(repoRoot, state.base, preview.tag),
      };
    }
    result.residual_risks = [
      ...(route.route === "patch" ? [PATCH_RISK] : []),
      ...[...state.partial].map(PARTIAL_RISK),
    ];
    result.ready = Boolean(
      selected &&
        !errors.length &&
        selected.stage === "ready" &&
        !selected.blockers.length &&
        selected.d_sources.status === "verified" &&
        !unsigned,
    );
    if (options.ready && selected && !result.ready) {
      errors.push(
        `未满足开工条件，stage=${selected.stage}`,
        ...selected.blockers,
        ...(unsigned
          ? [`预览未签收，缺少核对通过的 preview.signed（${selected.preview.tag}）`]
          : []),
        ...selected.unverified_external_sources.map(
          (source) => `未核验 D 来源 ${source}，请设置 D_ROOT 指向 D 根目录后重跑`,
        ),
        ...selected.d_sources.uncommitted.map(
          (file) => `D 来源未提交 ${file}，须先提交并推送到 D 的 main`,
        ),
        ...selected.d_sources.mismatch.map(
          (file) => `D 来源与 D 的 origin/main 不一致 ${file}，须先提交并推送到 D 的 main`,
        ),
        `下一步 ${selected.next}`,
      );
    }
    result.ok = !errors.length;
  } catch (error) {
    errors.push(error.message);
  }
  return result;
}

function run() {
  const args = process.argv.slice(2);
  let result;
  try {
    const { values } = parseArgs({
      args,
      options: {
        base: { type: "string", default: "origin/main" },
        spec: { type: "string" },
        ready: { type: "boolean" },
        json: { type: "boolean" },
        patch: { type: "boolean" },
      },
    });
    result = checkReuse({
      repoRoot: process.cwd(),
      base: values.base,
      specPath: values.spec ?? (process.env.REUSE_SPEC || undefined),
      patch: values.patch || process.env.REUSE_PATCH === "1",
      ready: values.ready,
      branch: process.env.REUSE_BRANCH || undefined,
      pullRequest: process.env.REUSE_PULL_REQUEST === "1",
      dRoot: process.env.D_ROOT || undefined,
    });
  } catch (error) {
    result = { ok: false, ready: false, errors: [error.message] };
  }
  if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
  else if (!result.ok) {
    console.error("reuse-check FAILED");
    for (const error of result.errors) console.error(`- ${error}`);
  } else {
    const selectedBy = result.selected_by ? ` selected_by=${result.selected_by}` : "";
    console.log(
      `reuse-check PASS route=${result.route}${selectedBy} base=${result.base} active=${result.active_specs.join(",")}`,
    );
    if (result.spec) {
      console.log(`${result.spec} stage=${result.stage} blockers=${result.blockers.length}`);
      if (result.preview?.required) {
        const status = result.preview.signed_verified
          ? `已签收 ${result.preview.signed}`
          : "未签收";
        console.log(`预览签收 ${result.preview.tag} ${status}`);
      }
      const d = result.d_sources;
      console.log(
        `D 来源 ${d.status} 共 ${d.total} 条，未提交 ${d.uncommitted.length} 条，与 origin/main 不一致 ${d.mismatch.length} 条`,
      );
      const counts = result.capability_counts;
      console.log(
        `能力目录 ${counts.catalog} 项，必核 ${counts.required} 项（需求映射与闭包 ${counts.closure} 项，主动声明 ${counts.declared_only} 项）`,
      );
      for (const item of result.resolved_capabilities)
        console.log(`- ${item.id} [${item.mode}] ${item.reason}`);
    }
    if (result.touched_capabilities.length)
      console.log(`触及能力 ${result.touched_capabilities.join(", ")}`);
    for (const risk of result.residual_risks) console.log(`残余风险 ${risk}`);
    if (result.unverified_external_sources.length)
      console.log(
        `未核验 D 来源 ${result.unverified_external_sources.length} 条，本地开工判断请设置 D_ROOT`,
      );
  }
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run();
