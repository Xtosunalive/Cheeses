import type { TreeDataNode } from "antd";

export type LayerState = "ready" | "generating" | "failed" | "empty" | "unauthorized";
type MatchRoute = "exact" | "semantic";

export interface DemoPassageItem {
  id: string;
  docTitle: string;
  relPath: string;
  lineRange: string;
  eventDate: string;
  route: MatchRoute;
  snippet: string;
  layerState: LayerState;
  l0Summary?: string;
  l1Overview?: string;
  l1Gap?: string;
  l2Lines: Array<{ line: number; text: string }>;
}

export const DEMO_PASSAGES: DemoPassageItem[] = [
  {
    id: "p-exact-1",
    docTitle: "排练厅复查记录",
    relPath: "运维排障/排练厅复查记录",
    lineRange: "L14–L18",
    eventDate: "2026-12-18",
    route: "exact",
    snippet: "编号 P18 打印队列在早晚班均出现重复投递，关闭重试开关后连续验证十次均单张出票。",
    layerState: "ready",
    l0Summary: "P18 重复出票根因为任务重发，关闭重发后十次复验通过。",
    l1Overview:
      "早晚班均复现 P18 重复出票；已排除卡纸假设，定位为打印队列重发，关闭重发后复验正常。",
    l1Gap: "原文提示：后续《再查》单独更新了早班卡纸排查结论，建议点击行号回读原文确认。",
    l2Lines: [
      { line: 14, text: "编号 P18 打印队列在早晚班均出现重复投递。" },
      { line: 15, text: "已核查纸路传感器，初步排除卡纸。" },
      { line: 16, text: "关闭自动重发后连续试打十次，每次稳定出票一张。" },
    ],
  },
  {
    id: "p-sem-1",
    docTitle: "人像夜景白平衡校准笔记",
    relPath: "摄影笔记/人像夜景白平衡校准笔记",
    lineRange: "L22–L26",
    eventDate: "2026-12-10",
    route: "semantic",
    snippet: "暖色路灯下人物肤色容易偏黄发闷，手动色温压到 3800K 并微调洋红偏移 +2 后肤色通透。",
    layerState: "ready",
    l0Summary: "暖光夜景手动 3800K 加洋红 +2 可消除人物肤色偏黄。",
    l1Overview:
      "夜景暖色路灯场景易导致肤色发黄，采用 3800K 手动色温配合洋红偏移 +2 可稳定还原肤色。",
    l2Lines: [
      { line: 22, text: "暖色路灯下人物肤色容易偏黄发闷。" },
      { line: 23, text: "将机身白平衡切至手动 3800K，色彩偏移洋红 +2。" },
      { line: 24, text: "实拍五组人像，暗部过渡自然且无需后期大幅拉曲线。" },
    ],
  },
  {
    id: "p-sem-2",
    docTitle: "逆光人像补光实拍复盘",
    relPath: "摄影笔记/逆光人像补光实拍复盘",
    lineRange: "L8–L11",
    eventDate: "日期未知",
    route: "semantic",
    snippet: "傍晚逆光贴近墙面反射时，主光压半档并用柔光板贴近下巴补面光，眼神光最自然。",
    layerState: "generating",
    l2Lines: [
      { line: 8, text: "傍晚逆光贴近墙面反射时，主光压半档。" },
      { line: 9, text: "柔光板贴近下巴 40cm 处补面光，眼神光最自然。" },
    ],
  },
  {
    id: "p-sem-3",
    docTitle: "早班出票异常现场备忘",
    relPath: "运维排障/早班出票异常现场备忘",
    lineRange: "L3–L6",
    eventDate: "2026-12-17",
    route: "semantic",
    snippet: "早班开场前发现票机连续吐出两张同号入场券，临时切换备用口完成检票。",
    layerState: "failed",
    l2Lines: [
      { line: 3, text: "早班开场前发现票机连续吐出两张同号入场券。" },
      { line: 4, text: "已临时切换备用口完成检票，待晚班后统一拆机核查。" },
    ],
  },
];

export const DEMO_MCP_TREE: TreeDataNode[] = [
  {
    key: "摄影笔记",
    title: "摄影笔记",
    children: [
      { key: "摄影笔记/人像夜景白平衡校准笔记", title: "人像夜景白平衡校准笔记" },
      { key: "摄影笔记/逆光人像补光实拍复盘", title: "逆光人像补光实拍复盘" },
    ],
  },
  {
    key: "运维排障",
    title: "运维排障",
    children: [
      { key: "运维排障/排练厅复查记录", title: "排练厅复查记录" },
      { key: "运维排障/早班出票异常现场备忘", title: "早班出票异常现场备忘" },
    ],
  },
  {
    key: "个人隐私与财务",
    title: "个人隐私与财务（已排除，对外隐藏原段、存档摘录与摘要）",
    disabled: true,
    children: [
      {
        key: "个人隐私与财务/报销明细",
        title: "报销明细（已排除）",
        disabled: true,
      },
    ],
  },
];

export interface DemoMcpResult {
  id: string;
  docTitle: string;
  lineRange: string;
  l0: string;
  l1: string;
  l1Gap?: string;
  l2: string;
  truncated: boolean;
}

export const DEMO_MCP_PREVIEW_RESULTS: DemoMcpResult[] = [
  {
    id: "mcp-1",
    docTitle: "排练厅复查记录",
    lineRange: "L14–L18",
    l0: "P18 重复出票根因为任务重发，关闭重发后十次复验通过。",
    l1: "早晚班均复现 P18 重复出票；已排除卡纸假设，定位为打印队列重发，关闭重发后十次复验单张出票。",
    l1Gap: "可回源缺口：《再查》对早班原因另有补充，建议按 L2 行号回读核实。",
    l2: "L14 编号 P18 打印队列在早晚班均出现重复投递。L15 已核查纸路传感器，初步排除卡纸。L16 关闭自动重发后连续试打十次，每次稳定出票一张。",
    truncated: false,
  },
  {
    id: "mcp-2",
    docTitle: "人像夜景白平衡校准笔记",
    lineRange: "L22–L26",
    l0: "暖光夜景手动 3800K 加洋红 +2 可消除人物肤色偏黄。",
    l1: "夜景暖色路灯场景易导致肤色发黄，采用 3800K 手动色温配合洋红偏移 +2 可稳定还原肤色。",
    l2: "L22 暖色路灯下人物肤色容易偏黄发闷。L23 将机身白平衡切至手动 3800K，色彩偏移洋红 +2。L24 实拍五组人像，暗部过渡自然且无需后期大幅拉曲线……",
    truncated: true,
  },
];
