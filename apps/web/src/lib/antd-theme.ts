import { type ThemeConfig, theme as antdTheme } from "antd";

const APP_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif';

const APP_MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace';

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
      lineHeight: 1.57,
      // auto-ontology 4 阶文字对比色（亮色直抄，暗色高对比 zinc 阶）
      colorText: isDark ? "#f4f4f5" : "#252a30",
      colorTextSecondary: isDark ? "#d4d4d8" : "#4c5054",
      colorTextTertiary: isDark ? "#a1a1aa" : "#85878a",
      colorTextQuaternary: isDark ? "#71717a" : "#b3b4b7",
      // 关联派生色显式收口：Heading 跟主文字色，Text type="secondary" 归 2 阶
      // （antd 默认算法把 colorTextDescription 派生自 Tertiary，会让 -secondary 过灰）
      colorTextHeading: isDark ? "#f4f4f5" : "#252a30",
      colorTextDescription: isDark ? "#d4d4d8" : "#4c5054",
      // 灰底白框层级：页面灰底 + 卡片白框
      colorBgLayout: isDark ? "#111214" : "#f6f7f9",
      colorBgContainer: isDark ? "#18191c" : "#ffffff",
      // 暗色下同色相提亮主色，保证对比度（#3e63dd 在暗底仅约 3.4:1）
      colorPrimary: isDark ? "#6a84e8" : "#3e63dd",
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
        // bodyBg 不覆写：Layout 根回落 antd 默认 = colorBgLayout（亮 #f6f7f9 / 暗
        // #111214），保证灰底不透明、Splitter/留空区域不透黑（ADR-043 灰底白框层级）。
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
      Alert: {
        borderRadiusLG: 8,
      },
    },
  };
}
