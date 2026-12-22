import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ListLibrariesResponse } from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";

// 仅用于 v3.7 隔离拍摄。行号按原始 Markdown 计算，包含属性和空行。
function note(index: number, path: string, body: string) {
  const lines = body.split("\n");
  const position = lines.findIndex((line) => line.startsWith("排练厅"));
  return {
    id: `00000000-0037-4000-8000-${String(index).padStart(12, "0")}`,
    path,
    body,
    title: path.slice(path.lastIndexOf("/") + 1, -3),
    line: position + 1,
    quote: lines[position] ?? "",
  };
}

export type DemoNote = ReturnType<typeof note>;

const correction = "排练厅打印两张票，早晚班都查到任务重发，排除卡纸。";
const logEntries = Array.from({ length: 20 }, (_, i) => `第${i + 1}场的交接单已核对。`);

const notes = {
  morning: note(1, "早班.md", "排练厅打印两张票，早班怀疑卡纸。"),
  evening: note(2, "晚班.md", "排练厅打印两张票，晚班也怀疑卡纸。"),
  review: note(
    3,
    "复查.md",
    "先核对两班交接单。\n\n打印机里没有夹纸。\n\n队列里有两次相同的任务。\n\n排练厅打印两张票，早晚班都查到任务重发，排除卡纸。",
  ),
  revision: note(4, "再查.md", "排练厅打印两张票，只改早班，早班确实卡纸。"),
  retest: note(5, "复验.md", "排练厅打印两张票的问题，关闭重发后试了十次，每次一张。"),
  concert: note(6, "音乐会.md", "排练厅打印两张票是音乐会的预约要求。"),
  linkedMorning: note(
    7,
    "交接/早班.md",
    "排练厅打印两张票，早班怀疑卡纸。\n\n先看[[打印队列]]。\n\n重启后再看[[打印队列]]。",
  ),
  queue: note(8, "交接/打印队列.md", "记录每次重发的时间。"),
  linkedEvening: note(
    9,
    "交接/晚班.md",
    "排练厅打印两张票，晚班也怀疑卡纸。\n\n交班前检查[[打印队列]]。",
  ),
  inspection: note(
    10,
    "东馆/巡检.md",
    "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。",
  ),
  eastRetest: note(
    11,
    "东馆/复验.md",
    "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了十次，每次一张。",
  ),
  east: note(
    12,
    "东馆/工单.md",
    "---\nproject: 东馆\n---\n排练厅打印两张票，工单 T-117 记录了重发。",
  ),
  west: note(
    13,
    "西馆/工单.md",
    "---\nproject: 西馆\n---\n排练厅打印两张票，工单 T-117 记录了预约。",
  ),
  unknownProject: note(14, "待分配.md", "排练厅打印两张票，工单 T-117 还要核实。"),
  log: note(
    15,
    "长篇/排练厅售票设备与交接记录逐项复核工作日志.md",
    [...logEntries, correction].join("\n\n"),
  ),
};

const scenes = new Set([
  "full",
  "first",
  "second",
  "unknown",
  "conflict",
  "changed",
  "missing",
  "deleted",
  "excluded",
  "restored",
  "partial",
  "hidden",
  "empty",
  "loading",
  "slow",
  "error",
  "failed",
  "interrupted",
  "invalid",
  "stale",
  "pending",
  "noModel",
  "off",
  "denied",
  "scope",
  "project",
  "unassigned",
  "discovery",
  "revoked",
  "long",
  "tooLong",
]);

export function demoScene(client: QueryClient) {
  try {
    const scene = window.localStorage.getItem("chez37.demo") ?? "";
    if (!scenes.has(scene) || getLibraryGeneration() !== 0) return "";
    const binding = JSON.parse(window.localStorage.getItem("chez37.binding") ?? "null");
    const id = binding?.libraryId;
    if (
      binding?.fixture !== "chez37-isolated" ||
      typeof id !== "string" ||
      !id ||
      getExpectedLibraryId() !== id
    )
      return "";
    // 只信任顶栏读取的当前库登记。拍摄脚本单独替换隔离库的 GET 响应。
    const registry = client.getQueryState<ListLibrariesResponse>(queryKeys.libraries);
    if (
      registry?.status !== "success" ||
      registry.isInvalidated ||
      registry.data?.active_library_id !== id
    )
      return "";
    const library = registry.data.libraries.find((entry) => entry.id === id);
    return library?.root_path === `/chez37-isolated/${id}` ? scene : "";
  } catch {
    return "";
  }
}

export function demoId(item: DemoNote) {
  try {
    const ids = window.localStorage.getItem("chez37.ids");
    if (!ids) return item.id;
    const id = JSON.parse(ids)?.[item.path];
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

export function selectedNote(path: string, id: string) {
  const item = Object.values(notes).find((candidate) => candidate.path === path);
  if (!item?.quote || demoId(item) !== id) return;
  return item;
}

const {
  morning,
  evening,
  review,
  revision,
  retest,
  linkedMorning,
  linkedEvening,
  inspection,
  eastRetest,
  east,
  unknownProject,
  log,
} = notes;

export function compareNotes(current: DemoNote, scene: string) {
  const linked = current === linkedMorning || current === linkedEvening;
  const early = linked ? linkedMorning : morning;
  const late = linked ? linkedEvening : evening;
  const check = scene === "long" || current === log ? log : review;
  const group = (
    members: DemoNote[],
    summary: string,
    status = "可查看原句",
    topic = "排练厅重复出票",
  ) => {
    if (!members.includes(current)) return;
    return { members, summary, status, topic };
  };

  if (scene === "hidden" || scene === "empty") return;
  if (scene === "partial" || scene === "first") return group([early], "");
  if (current === inspection || current === eastRetest) {
    if (scene === "revoked") return;
    return group(
      [eastRetest, inspection],
      "《复验》记录了关闭重发后的结果。这次试了十次，每次一张。",
    );
  }
  if (
    current === east ||
    current === unknownProject ||
    scene === "project" ||
    scene === "unassigned"
  ) {
    return group(
      [east, unknownProject],
      "两篇都提到 T-117，可能相关。《待分配》未注明项目。",
      "归属待核对",
      "排练厅工单 T-117",
    );
  }
  switch (scene) {
    case "second":
      return group([early, late], "早晚班都怀疑卡纸。");
    case "unknown":
      return group(
        [early, late, check],
        "原因有两种说法，可能是卡纸，也可能是任务重发。",
        "先后不明",
      );
    case "conflict":
      return group(
        [early, late, check, revision],
        "早班是否卡纸，《复查》和《再查》的说法不同。",
        "待核对",
      );
    case "changed":
      return group([early, late, revision, retest], "早晚班的原因都要重新核对。", "原文已变化");
    case "missing":
      return group(
        [early, late, check, retest],
        "《复查》指出晚班有任务重发。早班的原因待核对。",
        "原文已变化",
      );
    case "excluded":
      return group(
        [early, revision, retest],
        "《再查》记录了早班卡纸。这次复验试了十次，每次一张。",
      );
    case "restored":
      return group([early, late, check, revision, retest], "历史记录无法从原文重建。", "先后不明");
    case "deleted":
      return group(
        [early, late, check, revision],
        "《复查》涉及早晚两班，《再查》只改了早班。",
        "原文已变化",
      );
    case "long":
      return group([early, late, log], "日志末段提到，早晚班都查到任务重发。");
    default:
      return group(
        [early, late, check, revision, retest],
        `《${check.title}》涉及早晚两班，《再查》只改了早班。这次试了十次，每次一张。`,
      );
  }
}
