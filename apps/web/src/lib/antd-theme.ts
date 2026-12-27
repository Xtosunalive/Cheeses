import type { DomainColor } from "@cheeses/shared";
import { type ThemeConfig, theme as antdTheme } from "antd";

const APP_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif';

const APP_MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace';

/**
 * 知识域 6 色唯一色值真身（契约 07 §1.2「设置 → 知识域」卡顶 3px 水平色条 + 向导 6 色选盘）。
 * 仅本文件允许出现裸色值（ADR-043）；业务组件一律经本表 + `theme.useToken()` 取色。
 */
export const DOMAIN_COLOR_HEX: Record<DomainColor, string> = {
  sky: "#4ba3e3",
  violet: "#8f7fe8",
  pink: "#e6709c",
  orange: "#e8925c",
  teal: "#3fb3a6",
  amber: "#d9a53f",
};

/**
 * auto-ontology 4 阶文字对比色 + 灰底白框层级 + 组件默认参数唯一真身（ADR-043）。
 *
 * Single global Ant Design 6 theme source of truth shared across all views, panels,
 * modals, drawers, tables, cards, tabs, buttons, inputs, selects, tags, and typography.
 * CSS variable mode (ADR-036): the `cssVar.key` pins one stable variable scope so
 * light/dark algorithm switches refresh the same `--ant-*` variables in place.
 *
 * 全站唯一允许出现色值与字阶的本文件；业务组件严禁 fontSize / text-[..px]（Rule 7，
 * 白名单仅 GraphCanvas.tsx SVG）。排版层级由原生 Typography 承担：
 * - Title level={4} → fontSizeHeading4 (18px)
 * - Title level={5} / Text / Paragraph → fontSize / fontSizeHeading5 (14px)
 * - 元信息层级由 4 阶文字对比色（colorText / Secondary / Tertiary / Quaternary）承担，
 *   antd 6 Typography 无 12px 原生档（组件 token 仅 titleMargin*），见契约 07 §三.2。
 *
 * WCAG AA 对比度校准（AC-R7-07 / 契约 07 §三.2，实测 WCAG 2.1 亮度比）：
 * - 亮色 colorTextTertiary #85878a（白底 3.60:1 / 灰底 3.36:1，不达标）→ #5c6166
 *   （白底 6.26:1 / 灰底 colorBgLayout #F7F8FA 约 5.8:1，≥4.5 达标）；
 * - 亮色 colorTextQuaternary #b3b4b7（2.07:1）保持，严格仅用于禁用态 / 占位符 / 纯装饰线；
 * - 暗色 colorTextTertiary #a1a1aa（暗底 6.86:1 / #111214 7.31:1）保持；
 * - 暗色 colorTextQuaternary #71717a（3.64:1，可读辅助文字不达标）→ #8e8e99
 *   （暗底 5.42:1 / #111214 5.78:1），仍浅于 tertiary 保持 4 阶层次。
 */
export function buildAppTheme(isDark: boolean): ThemeConfig {
  return {
    cssVar: { key: "cheeses" },
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      fontFamily: APP_FONT_FAMILY,
      fontFamilyCode: APP_MONO_FONT_FAMILY,
      fontSize: 14,
      fontSizeSM: 12,
      fontSizeLG: 16,
      fontSizeHeading4: 18,
      fontSizeHeading5: 14,
      lineHeight: 1.65,
      // auto-ontology 4 阶文字对比色（亮色直抄，暗色高对比 zinc 阶；WCAG AA 校准见文件头）
      colorText: isDark ? "#f4f4f5" : "#252a30",
      colorTextSecondary: isDark ? "#d4d4d8" : "#4c5054",
      colorTextTertiary: isDark ? "#a1a1aa" : "#5c6166",
      colorTextQuaternary: isDark ? "#8e8e99" : "#b3b4b7",
      // 关联派生色显式收口：Heading 跟主文字色，Text type="secondary" 归 2 阶
      // （antd 默认算法把 colorTextDescription 派生自 Tertiary，会让 -secondary 过灰）
      colorTextHeading: isDark ? "#f4f4f5" : "#252a30",
      colorTextDescription: isDark ? "#d4d4d8" : "#4c5054",
      // v1.4 画布反转（ADR-074，替代 ADR-043 灰底白框层级）：主内容画布与卡面白 =
      // colorBgContainer；侧栏与次级区域灰 = colorBgLayout（NavRail / 文档树 / 设置导航 /
      // SidePanel 等透明面或显式引用承担）；主区显式底色一律引用 colorBgContainer。
      colorBgLayout: isDark ? "#111214" : "#F7F8FA",
      colorBgContainer: isDark ? "#18191c" : "#ffffff",
      // 全局分隔线灰度真身（ADR-062，值经 ADR-074 修订）：antd 由其派生 colorSplit，
      // 卡片 / 表格 / 页签 / 下拉 / 弹窗 / 描述列表 / 目录树等内置分隔面一并跟随；
      // 输入框 / 选择框描边走 colorBorder，不随本 token 变。
      colorBorderSecondary: isDark ? "rgba(255, 255, 255, 0.17)" : "#EAECEF",
      // 暗色下同色相提亮主色与链接色，保证对比度（#3e63dd 在暗底仅约 3.4:1）
      colorPrimary: isDark ? "#6a84e8" : "#3e63dd",
      colorLink: isDark ? "#8aa4f8" : "#3e63dd",
      colorLinkHover: isDark ? "#adc0fc" : "#2f4ec4",
      // v1.4 视觉基线（契约 07 §三.10）：功能色柔和化，状态灯圆点等 token 消费方自动跟随
      // （antd Tag 预设色徽标不吃 token、维持默认）；琥珀与知识域 6 色板 DOMAIN_COLOR_HEX.amber
      // 同源；绿为柔和绿（ADR-078 圆点全站唯一语义 = 确认状态）；亮暗同值（中明度种子，
      // 暗色算法派生仍可读）。
      colorSuccess: "#43a047",
      colorWarning: "#d9a53f",
      colorError: "#e5484d",
      borderRadius: 6,
      borderRadiusSM: 4,
      borderRadiusLG: 10,
      controlHeight: 32,
      controlHeightSM: 28,
    },
    components: {
      Layout: {
        headerBg: "transparent",
        headerHeight: 48,
        headerPadding: "0 12px",
        siderBg: "transparent",
        // bodyBg 不覆写：Layout 根回落 antd 默认 = colorBgLayout（亮 #F7F8FA / 暗
        // #111214），侧栏与留空区域保持灰底不透明、Splitter 不透黑（ADR-074 画布反转）。
      },
      Typography: {
        titleMarginTop: 0,
        titleMarginBottom: 0,
      },
      Card: {
        headerFontSize: 14,
        headerFontSizeSM: 14,
        headerHeight: 44,
        headerHeightSM: 42,
        headerBg: "transparent",
        // 统一大圆角与内边距（borderRadiusLG=10 已在全局 token 收口）
        bodyPadding: 16,
        headerPadding: 16,
      },
      Tree: {
        // 目录树统一行高；选中/悬停底色按亮暗给值（DirectoryTree 同步收口为浅底深字）
        titleHeight: 36,
        nodeHoverBg: isDark ? "#232529" : "#eceef2",
        nodeSelectedBg: isDark ? "rgba(106, 132, 232, 0.30)" : "#dbe4ff",
        directoryNodeSelectedBg: isDark ? "rgba(106, 132, 232, 0.30)" : "#dbe4ff",
        directoryNodeSelectedColor: isDark ? "#f4f4f5" : "#252a30",
      },
      Menu: {
        // 设置二级侧栏菜单：深色模式选中态保持高对比白字 + 深靛底，避免蓝字配灰底发暗
        itemBg: "transparent",
        itemColor: isDark ? "#d4d4d8" : "#4c5054",
        itemHoverBg: isDark ? "#232529" : "#f0f2f5",
        itemHoverColor: isDark ? "#f4f4f5" : "#252a30",
        itemSelectedBg: isDark ? "rgba(106, 132, 232, 0.24)" : "#eef2ff",
        itemSelectedColor: isDark ? "#f4f4f5" : "#3e63dd",
      },
      // antd 6 Tag 默认已无尾部外边距（v6 间距全部交给 flex gap），无需配置。
      Table: {
        headerSplitColor: "transparent",
        cellPaddingBlock: 11,
        cellPaddingInline: 16,
        cellPaddingBlockMD: 11,
        cellPaddingInlineMD: 16,
      },
      Tabs: {
        titleFontSize: 14,
        titleFontSizeSM: 14,
      },
      Drawer: {
        paddingLG: 16,
      },
      Modal: {
        titleFontSize: 16,
      },
      Button: {
        fontWeight: 500,
        defaultShadow: "none",
        primaryShadow: "none",
        dangerShadow: "none",
      },
      Input: {
        // 深色模式下显式收口输入框/文本域底色，避免暗底发灰影响对比度
        colorBgContainer: isDark ? "#141518" : "#ffffff",
        activeBg: isDark ? "#141518" : "#ffffff",
        hoverBg: isDark ? "#141518" : "#ffffff",
      },
      Alert: {
        borderRadiusLG: 8,
      },
    },
  };
}

export function buildMonoPreviewTheme(isDark: boolean): ThemeConfig {
  return {
    cssVar: { key: "cheeses" },
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      fontFamily: APP_FONT_FAMILY,
      fontFamilyCode: APP_MONO_FONT_FAMILY,
      fontSize: 14,
      fontSizeSM: 12,
      fontSizeLG: 16,
      fontSizeHeading4: 18,
      fontSizeHeading5: 14,
      lineHeight: 1.65,
      colorText: isDark ? "#f1f1f2" : "#202124",
      colorTextSecondary: isDark ? "#c8c9cf" : "#50525a",
      colorTextTertiary: isDark ? "#a1a3ac" : "#5c6166",
      colorTextQuaternary: isDark ? "#82848e" : "#a5a8b0",
      colorTextHeading: isDark ? "#f1f1f2" : "#202124",
      colorTextDescription: isDark ? "#c8c9cf" : "#50525a",
      colorBgLayout: isDark ? "#151619" : "#fbfbfc",
      colorBgContainer: isDark ? "#18191c" : "#ffffff",
      colorBorderSecondary: isDark ? "#303237" : "#e9eaed",
      colorPrimary: isDark ? "#f1f1f2" : "#202124",
      colorLink: isDark ? "#f1f1f2" : "#202124",
      colorLinkHover: isDark ? "#ffffff" : "#50525a",
      colorSuccess: "#43a047",
      colorWarning: "#d9a53f",
      colorError: "#e5484d",
      borderRadius: 6,
      borderRadiusSM: 4,
      borderRadiusLG: 10,
      controlHeight: 32,
      controlHeightSM: 28,
    },
    components: {
      Layout: {
        headerBg: "transparent",
        headerHeight: 48,
        headerPadding: "0 12px",
        siderBg: "transparent",
      },
      Typography: {
        titleMarginTop: 0,
        titleMarginBottom: 0,
      },
      Card: {
        headerFontSize: 14,
        headerFontSizeSM: 14,
        headerHeight: 44,
        headerHeightSM: 42,
        headerBg: "transparent",
        bodyPadding: 16,
        headerPadding: 16,
      },
      Tree: {
        titleHeight: 36,
        nodeHoverBg: isDark ? "#232529" : "#eceef2",
        nodeSelectedBg: isDark ? "#303136" : "#202124",
        directoryNodeSelectedBg: isDark ? "#303136" : "#202124",
        directoryNodeSelectedColor: isDark ? "#f1f1f2" : "#ffffff",
      },
      Menu: {
        itemBg: "transparent",
        itemColor: isDark ? "#c8c9cf" : "#50525a",
        itemHoverBg: isDark ? "#232529" : "#f0f2f5",
        itemHoverColor: isDark ? "#f1f1f2" : "#202124",
        itemSelectedBg: isDark ? "#f1f1f2" : "#202124",
        itemSelectedColor: isDark ? "#18191c" : "#ffffff",
      },
      Table: {
        headerSplitColor: "transparent",
        cellPaddingBlock: 11,
        cellPaddingInline: 16,
        cellPaddingBlockMD: 11,
        cellPaddingInlineMD: 16,
      },
      Tabs: {
        titleFontSize: 14,
        titleFontSizeSM: 14,
      },
      Drawer: {
        paddingLG: 16,
      },
      Modal: {
        titleFontSize: 16,
      },
      Button: {
        fontWeight: 500,
        defaultShadow: "none",
        primaryShadow: "none",
        dangerShadow: "none",
        primaryColor: isDark ? "#18191c" : "#ffffff",
      },
      Input: {
        colorBgContainer: isDark ? "#141518" : "#ffffff",
        activeBg: isDark ? "#141518" : "#ffffff",
        hoverBg: isDark ? "#141518" : "#ffffff",
      },
      Alert: {
        borderRadiusLG: 8,
      },
    },
  };
}
