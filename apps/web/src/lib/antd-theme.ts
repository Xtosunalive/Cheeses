import { type ThemeConfig, theme as antdTheme } from "antd";

export const APP_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif';

export const APP_MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace';

/**
 * Single global Ant Design 6 theme source of truth shared across all views, panels,
 * modals, drawers, tables, cards, tabs, buttons, inputs, selects, tags, and typography.
 *
 * Unified 3-step typography scale:
 * - Page H1: 18px (fontSizeHeading4)
 * - Body / Controls / Section Headers: 14px (fontSize)
 * - Secondary Meta / Captions / Tags / Line Numbers: 12px (fontSizeSM)
 */
export function buildAppTheme(isDark: boolean): ThemeConfig {
  return {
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
      colorPrimary: "#3e63dd",
      borderRadius: 6,
      borderRadiusSM: 4,
      borderRadiusLG: 10,
      controlHeight: 32,
      controlHeightSM: 28,
      colorBgLayout: isDark ? "#111113" : "#f7f8fa",
      colorBgContainer: isDark ? "#18191b" : "#ffffff",
      colorBgElevated: isDark ? "#1f2124" : "#ffffff",
      colorBorder: isDark ? "#313338" : "#d9dce3",
      colorBorderSecondary: isDark ? "#27292e" : "#e6e8ee",
      colorText: isDark ? "#edeef0" : "#1f2328",
      colorTextSecondary: isDark ? "#b0b4ba" : "#57606a",
      colorTextTertiary: isDark ? "#838890" : "#7d8590",
    },
    components: {
      Card: {
        headerFontSize: 14,
        headerFontSizeSM: 14,
        headerHeight: 44,
        headerHeightSM: 42,
        headerBg: "transparent",
      },
      Tabs: {
        titleFontSize: 14,
        titleFontSizeSM: 14,
      },
      Table: {
        headerBg: isDark ? "#1c1e22" : "#f7f8fa",
        headerSplitColor: isDark ? "#27292e" : "#e6e8ee",
        rowHoverBg: isDark ? "#22242a" : "#f5f7fb",
        cellPaddingBlockMD: 11,
        cellPaddingInlineMD: 16,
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
