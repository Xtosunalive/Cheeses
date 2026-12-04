import { theme } from "antd";

export interface SemanticPageTitleProps {
  /** 页面唯一语义标题（每页恰有一个 `<h1>`，契约 07 §三.3）。 */
  title: string;
  /**
   * true 时紧凑可见（设置子页）；false 时仅读屏可见（业务视图的可见标题区
   * 已由卡片/详情头承担，避免视觉重复），保持视觉字号由主题紧凑密度锁死。
   */
  visible?: boolean;
}

/**
 * 每页唯一语义 `<h1>`（AC-R7-07 程序化标签与唯一 h1 铁律）。
 * 隐藏形态使用 Tailwind `sr-only`（仅读屏可及，零视觉漂移）。
 */
export function SemanticPageTitle({ title, visible = false }: SemanticPageTitleProps) {
  const { token } = theme.useToken();

  if (!visible) {
    return <h1 className="sr-only">{title}</h1>;
  }
  return (
    <h1
      className="m-0 truncate text-base leading-relaxed font-medium"
      style={{ color: token.colorText }}
    >
      {title}
    </h1>
  );
}
