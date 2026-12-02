import { type ThemeConfig, theme as antdTheme } from "antd";

export const APP_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif';

export const APP_MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace';

/**
 * Single global Ant Design theme configuration shared across all views, modals, drawers,
 * tables, cards, buttons, inputs, selects, tags, and typography.
 */
export function buildAppTheme(isDark: boolean): ThemeConfig {
  return {
    algorithm: isDark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      fontFamily: APP_FONT_FAMILY,
      fontFamilyCode: APP_MONO_FONT_FAMILY,
      fontSize: 13,
      fontSizeSM: 12,
      fontSizeLG: 15,
      fontSizeHeading4: 16,
      fontSizeHeading5: 14,
      lineHeight: 1.55,
      colorPrimary: "#3e63dd",
      borderRadius: 6,
      borderRadiusSM: 4,
      borderRadiusLG: 10,
      controlHeight: 32,
      controlHeightSM: 26,
      colorBgLayout: isDark ? "#111113" : "#f7f8fa",
      colorBgContainer: isDark ? "#18191b" : "#ffffff",
      colorBgElevated: isDark ? "#1f2124" : "#ffffff",
      colorBorder: isDark ? "#313338" : "#dcdfe6",
      colorBorderSecondary: isDark ? "#27292e" : "#e8eaef",
      colorText: isDark ? "#edeef0" : "#1c2024",
      colorTextSecondary: isDark ? "#b0b4ba" : "#5a6069",
      colorTextTertiary: isDark ? "#838890" : "#808690",
    },
    components: {
      Card: {
        headerFontSize: 13,
        headerFontSizeSM: 13,
        headerHeight: 40,
        headerHeightSM: 38,
        headerBg: "transparent",
      },
      Table: {
        headerBg: isDark ? "#1c1e22" : "#f7f8fa",
        headerSplitColor: isDark ? "#27292e" : "#e8eaef",
        rowHoverBg: isDark ? "#22242a" : "#f5f7fb",
        cellPaddingBlockMD: 10,
        cellPaddingInlineMD: 14,
      },
      Drawer: {
        paddingLG: 16,
      },
      Modal: {
        titleFontSize: 15,
      },
      Button: {
        fontWeight: 500,
        defaultShadow: "none",
        primaryShadow: "none",
        dangerShadow: "none",
      },
      Segmented: {
        trackBg: isDark ? "#151619" : "#eff1f5",
        itemSelectedBg: isDark ? "#262930" : "#ffffff",
        itemSelectedColor: isDark ? "#edeef0" : "#1c2024",
      },
      Alert: {
        borderRadiusLG: 8,
      },
    },
  };
}
