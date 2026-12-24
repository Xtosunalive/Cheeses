// Project only the selected release. Recovery messages use fixed text, never raw gate errors.
export function designNext(report, version) {
  const design = report?.design;
  if (design?.complete === true && !report.recovery) return null;
  const instructions = {
    scope: "设计不完整，先补01/07。先在规格中补齐设计范围 design_requirements。",
    confirmation: `先核对并补齐 docs/reviews/v${version}-确认包.md 的登记、六节正文（轨道 A 另须补齐「技术架构与数据流」3 张 Mermaid 图与「外部事实与假设核验」4 列表）和「预览元素对照」索引。`,
    index: `先补 docs/reviews/v${version}-确认包.md「预览元素对照」节的 UI 索引。`,
    history: "先核对签收标签与签收提交历史，恢复原确认包索引并复查 01/07。",
    partial: "先消除签收设计的部分暂存冲突，再复查 01/07。",
    drift: "先核对 01/07 与签收历史的差异，设计变化须重新签收。",
  };
  const issue = report?.recovery ?? design?.issue;
  return Object.hasOwn(instructions, issue)
    ? instructions[issue]
    : design
      ? "设计不完整，先补01/07"
      : "先核对设计范围、01/07 和确认包索引，修复门禁后复查。";
}

export function showDesign(design) {
  if (![design.requirement_rows, design.ac, design.ui, design.index].every(Array.isArray)) return;
  const location = (row) => `${row.commit ? `${row.commit}:` : ""}${row.file}:${row.line}`;
  for (const requirement of design.requirement_rows) {
    console.log("需求", requirement.id, requirement.text, location(requirement));
    for (const ac of design.ac.filter((row) => row.requirement === requirement.id)) {
      console.log("  验收", ac.id, ac.scenario, location(ac));
      console.log("    预期", ac.expected, "异常", ac.exception);
      for (const ui of design.ui.filter((row) => row.ac.includes(ac.id))) {
        console.log("    交互", ui.id, ui.entry, "→", ui.action, "→", ui.feedback, location(ui));
        const scene = design.index.find((row) => row.ui === ui.id);
        if (scene)
          console.log(
            "      样稿场景",
            scene.scenario,
            scene.locator ? `${scene.locator} ${location(scene)}` : location(scene),
          );
      }
    }
  }
}
