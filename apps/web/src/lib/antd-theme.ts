import { type ThemeConfig, theme as antdTheme } from "antd";

const APP_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", Roboto, sans-serif';

const APP_MONO_FONT_FAMILY =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace';

/**
 * Single global Ant Design 6 theme source of truth shared across all views, panels,
 * modals, drawers, tables, cards, tabs, buttons, inputs, selects, tags, and typography.
 *
 * CSS variable mode (ADR-036 single source of truth): AntD 6 enables `cssVar`
 * by default; the `cssVar.key` here pins one stable variable scope so light/dark
 * algorithm switches refresh the same `--ant-*` variables in place. All colors,
 * radii and borders must come from `theme.useToken()` — never hand-copied CSS.
 *
 * Unified 3-step typography scale:
 * - Page H1: 18px (fontSizeHeading4)
 * - Body / Controls / Section Headers: 14px (fontSize)
 * - Secondary Meta / Captions / Tags / Line Numbers: 12px (fontSizeSM)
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
      colorPrimary: "#3e63dd",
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
        bodyBg: "transparent",
        siderBg: "transparent",
      },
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
        headerSplitColor: "transparent",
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
