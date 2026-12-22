import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  PREVIEW_BRANCH,
  attribute,
  fetchIssue,
  fetchOpenMilestones,
  looksLikeWorkPackage,
  parseLinkedIssues,
} from "./reuse/attribution.mjs";
import { CATALOG, checkInheritedRequirements, ensure, loadCatalog } from "./reuse/catalog.mjs";
import { PRODUCT_CODE, inspectChanges } from "./reuse/changes.mjs";
import { git, snapshot, tagOnBranch } from "./reuse/git.mjs";
import { baseStatus, checkPreview, previewHolds } from "./reuse/preview.mjs";
import { checkCarryover, evaluateSpec } from "./reuse/spec.mjs";

export { parseReuseManifest, parseDerivationManifest } from "./reuse/spec.mjs";

const RELEASE = /^docs\/releases\/v(\d+)\.(\d+)\.md$/;
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)$/;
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
  for (const file of changed) ensure(active.includes(file), `切片缺失或已冻结 ${file}`);
  // A codex/vX.Y-preview branch builds the preview of the active spec vX.Y. selected stays
  // empty when vX.Y is not active.
  if (previewVersion) {
    const previewSpec = `${directory}/v${previewVersion}.md`;
    const selected = active.includes(previewSpec) ? previewSpec : undefined;
    return { active, selected, previewSpec, route: "preview" };
  }
  if (patch) return { active, route: "patch" };
  if (spec) ensure(active.includes(spec), `--spec 切片缺失或已冻结 ${spec}`);
  ensure(changed.length <= 1 || spec, "同时改动多个切片，请用 --spec 指定本次变更归属");
  const selected = spec ?? changed[0] ?? (ready && active.length === 1 ? active[0] : undefined);
  if (ready) ensure(selected, "--ready 需要唯一活跃切片或 --spec 显式选择");
  return { active, selected, route: selected ? "spec" : "check" };
}

// Milestone attribution runs only where GitHub metadata is already in play: a CI pull request or
// an explicit --issue verification. Local gates and pre-push never query GitHub. The fetchers are
// injectable so tests stay hermetic; defaults do read-only gh calls and fail closed on errors.
export function checkReuse({
  repoRoot,
  base = "origin/main",
  changedFiles,
  dRoot,
  issueNumber,
  issueData,
  prMilestone,
  prBody,
  openMilestones,
  issueFetch = fetchIssue,
  milestonesFetch = fetchOpenMilestones,
  ...options
}) {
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
    const bases = new Map(route.active.map((spec) => [spec, baseStatus(repoRoot, state, spec)]));
    const authorized = new Set(route.active.filter((spec) => bases.get(spec).authorized));
    // Without spec edits every active spec is unchanged from the base, so one spec authorized
    // at the base with no other active spec means nothing else is gated.
    const specChanged = state.files.some((file) => RELEASE.test(file));
    if (route.route === "check" && !specChanged) {
      const candidates = [...authorized];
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
    if (state.tracked.has(CATALOG))
      checkInheritedRequirements(
        JSON.parse(git(repoRoot, ["show", `${state.base}:${CATALOG}`])),
        catalog,
        errors,
      );
    if (route.active.length) {
      ensureCatalogLine(catalog.baseline, version);
      const [, major, minor] = VERSION.exec(version);
      const frozen = `docs/releases/v${major}.${minor}.md`;
      if (state.tracked.has(frozen))
        checkCarryover(git(repoRoot, ["show", `${state.base}:${frozen}`]), frozen, catalog, errors);
    }
    const evaluated = new Map();
    for (const file of route.active) {
      const item = evaluateSpec(repoRoot, file, catalog, errors, dRoot);
      const baseSpec = bases.get(file);
      checkPreview(repoRoot, state, item, baseSpec, errors);
      if (item.preview.signed && baseSpec.signed !== item.preview.signed) authorized.delete(file);
      if (
        route.selected === file &&
        (previewRoute || options.ready) &&
        !item.preview.signed &&
        item.design?.complete === false
      )
        errors.push(`${file} ${item.next}`, ...item.design.missing);
      if (options.ready && route.selected === file && item.preview.signed && !authorized.has(file))
        errors.push(`${file} 基线提交中尚未获准开工`);
      evaluated.set(file, item);
    }
    const selected = evaluated.get(route.selected);
    const report = selected ?? (evaluated.size === 1 ? evaluated.values().next().value : undefined);
    if (report) Object.assign(result, report);
    const reports = [...evaluated.values()];
    result.unverified_external_sources = [
      ...new Set(reports.flatMap((item) => item.unverified_external_sources)),
    ];
    const gated = reports
      .filter(
        (item) =>
          item.stage === "preflight" ||
          item.blockers.length ||
          item.design?.complete === false ||
          (item.preview.signed && !selected && !authorized.has(item.spec)),
      )
      .map((item) => item.spec);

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
    result.product_code = state.files.some((file) => PRODUCT_CODE.test(file));
    result.milestone = null;
    // Attribution only ever names a version from a unique active slice; an explicit --spec or a
    // spec edit must not pick one out of several, neither for a PR nor for --issue.
    const specVersion =
      route.active.length === 1 ? /v(\d+\.\d+)\.md$/.exec(route.active[0])?.[1] : undefined;
    const milestoneListing = () =>
      openMilestones === undefined ? milestonesFetch() : openMilestones;
    // Milestone attribution on a pull request, two triggers behind one rule: product construction
    // on the active slice, or a link to the registered work package (label or full header,
    // whatever its version, fix and docs included), so titles and routes cannot bypass it. A
    // malformed linkage blocks, the empty template placeholder passes governance, and preview
    // sketches stay exempt. A single linked issue must resolve, never skip silently.
    if (options.pullRequest === true && route.route !== "preview") {
      const { numbers: issues, malformed } = parseLinkedIssues({ body: prBody });
      if (malformed)
        errors.push(
          "关联 Issue 填写格式有误，请按模板只填一个 #编号（可带注记，如 #168 （W1））。",
        );
      if (issues.length > 1) errors.push("PR 关联多张单，请核对接续目标。");
      let linked;
      if (issues.length === 1) linked = issueData ?? issueFetch(issues[0]);
      const linksWorkPackage = Boolean(linked) && looksLikeWorkPackage(linked);
      const productConstruction = route.route !== "patch" && result.product_code;
      if (productConstruction || linksWorkPackage) {
        // Zero or several active slices can never be attributed: fail closed instead of letting
        // product construction without a linked issue slip through on the ambiguity either.
        if (specVersion === undefined) {
          errors.push(
            "无法解析唯一活跃版本规格，产品施工与已识别的工作包均无法核对里程碑归属，请先唯一登记或冻结规格。",
          );
        } else {
          const verdict = attribute({
            version: specVersion,
            open: milestoneListing(),
            prMilestone,
            workPackage:
              issues.length > 1
                ? null
                : { linked: issues.length === 1, issue: linked, skipState: false },
          });
          result.milestone = {
            expected: verdict.expected,
            status: verdict.status,
            number: verdict.number,
          };
          errors.push(...verdict.errors);
        }
      } else if (issues.length === 1 && !linked) {
        errors.push("无法核实版本工作包 Issue，请复查关联单与只读查询。");
      }
    } else if (issueNumber !== undefined) {
      if (!Number.isInteger(issueNumber) || issueNumber < 1)
        errors.push("--issue 需要正整数 Issue 编号");
      else if (specVersion === undefined)
        errors.push("--issue 核验需要唯一活跃规格，请先唯一登记或冻结规格");
      else {
        const verdict = attribute({
          version: specVersion,
          open: milestoneListing(),
          checkPr: false,
          workPackage: { linked: true, issue: issueData ?? issueFetch(issueNumber) },
        });
        result.milestone = {
          expected: verdict.expected,
          status: verdict.status,
          number: verdict.number,
          issue: issueNumber,
        };
        errors.push(...verdict.errors);
      }
    }
    const preview = report?.preview;
    const signedVerified = preview?.signed_verified;
    const holds = previewHolds(reports, route, state.files, errors);
    const unsigned = holds.length > 0;
    const otherHold = holds.find((item) => item !== report);
    if (previewRoute && route.selected && !holds.includes(selected))
      errors.push(
        `样稿分支 ${branch} 只在 ${route.selected} 的 preview.required=true 且未签收时可用`,
      );
    // A new page component needs an active spec whose preview is required and signed, on every
    // route except the preview branch. pre-push reads pages.errors from this same check.
    const added = state.files.filter((file) => NEW_PAGE.test(file) && !state.tracked.has(file));
    const pageErrors = previewRoute
      ? []
      : added.map((file) => {
          if (!report)
            return `新增页面组件 ${file} 缺少活跃规格，须先登记规格并完成预览签收（多个活跃规格时用 --spec 选择）`;
          if (otherHold) return `${file} 受 ${otherHold.spec} 未签收预览限制`;
          if (preview?.required !== true)
            return `新增页面组件 ${file} 所属规格 ${report.spec} 未要求预览签收，须设 preview.required=true 并签收`;
          if (report.design?.complete === false) return `${file} 设计不完整，先补01/07`;
          if (signedVerified && !authorized.has(report.spec))
            return `${file} 基线提交中尚未获准开工`;
          return signedVerified
            ? null
            : `新增页面组件 ${file} 所属规格 ${report.spec} 的预览 ${preview.tag} 未签收`;
        });
    result.pages = { added, errors: pageErrors.filter(Boolean) };
    errors.push(...result.pages.errors);
    if (preview) {
      result.preview = {
        ...preview,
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
        (!selected.preview.signed || authorized.has(selected.spec)) &&
        selected.design?.complete !== false &&
        !unsigned,
    );
    if (options.ready && selected && !result.ready) {
      errors.push(
        `未满足开工条件，stage=${selected.stage}`,
        ...selected.blockers,
        ...holds.map(
          ({ preview }) => `预览未签收，缺少核对通过的 preview.signed（${preview.tag}）`,
        ),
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
    if (error.recovery) result.recovery = error.recovery;
    errors.push(error.message);
  }
  return result;
}

// PR milestone metadata reaches the gate through the environment, never through a shell string.
function envJson(name) {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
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
        issue: { type: "string" },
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
      issueNumber: values.issue === undefined ? undefined : Number(values.issue),
      prMilestone: envJson("REUSE_PR_MILESTONE"),
      prBody: process.env.REUSE_PR_BODY,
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
      if (result.design?.complete === false) console.log(result.next, ...result.design.missing);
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
      if (result.milestone) {
        const { expected, status, number } = result.milestone;
        console.log(`里程碑归属 ${status} ${expected ?? "—"}${number ? `（#${number}）` : ""}`);
      }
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
