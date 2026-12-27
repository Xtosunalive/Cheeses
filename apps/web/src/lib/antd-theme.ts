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
 * - 亮色 colorTextTertiary #5c6166（白底 #ffffff 与灰底 #fbfbfc 均 ≥ 4.5 达标）；
 * - 亮色 colorTextQuaternary #a5a8b0，严格仅用于禁用态 / 占位符 / 纯装饰线；
 * - 暗色 colorTextTertiary #a1a3ac（暗底 #18191c 与 #151619 均 ≥ 4.5 达标）；
 * - 暗色 colorTextQuaternary #82848e（仍浅于 tertiary 保持 4 阶层次）。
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
      // Cheeses Mono 4 阶中性文字对比色（v3.13 W1 #250）
      colorText: isDark ? "#f1f1f2" : "#202124",
      colorTextSecondary: isDark ? "#c8c9cf" : "#50525a",
      colorTextTertiary: isDark ? "#a1a3ac" : "#5c6166",
      colorTextQuaternary: isDark ? "#82848e" : "#a5a8b0",
      // 关联派生色显式收口：Heading 跟主文字色，Text type="secondary" 归 2 阶
      // （antd 默认算法把 colorTextDescription 派生自 Tertiary，会让 -secondary 过灰）
      colorTextHeading: isDark ? "#f1f1f2" : "#202124",
      colorTextDescription: isDark ? "#c8c9cf" : "#50525a",
      // v1.4 画布反转（ADR-074，替代 ADR-043 灰底白框层级）+ Cheeses Mono 色阶：
      // 主内容画布与卡面白/深底 = colorBgContainer；侧栏与次级区域 = colorBgLayout。
      colorBgLayout: isDark ? "#151619" : "#fbfbfc",
      colorBgContainer: isDark ? "#18191c" : "#ffffff",
      // 全局分隔线灰度真身（ADR-062）：antd 由其派生 colorSplit
      colorBorderSecondary: isDark ? "#303237" : "#e9eaed",
      // Cheeses Mono 黑白高对比主色、链接色与派生选中底色/边框
      colorPrimary: isDark ? "#f1f1f2" : "#202124",
      colorPrimaryBg: isDark ? "#28292d" : "#f4f4f5",
      colorPrimaryBgHover: isDark ? "#303136" : "#e9eaed",
      colorPrimaryBorder: isDark ? "#4a4c52" : "#d4d5da",
      controlItemBgActive: isDark ? "#303136" : "#f4f4f5",
      controlItemBgActiveHover: isDark ? "#3a3b40" : "#e9eaed",
      colorLink: isDark ? "#f1f1f2" : "#202124",
      colorLinkHover: isDark ? "#c8c9cf" : "#50525a",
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
        // bodyBg 不覆写：Layout 根回落 antd 默认 = colorBgLayout（亮 #fbfbfc / 暗
        // #151619），侧栏与留空区域保持灰底不透明、Splitter 不透黑（ADR-074 画布反转）。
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
        // 目录树统一行高；Mono 中性选中/悬停底色
        titleHeight: 36,
        nodeHoverBg: isDark ? "#28292d" : "#f4f4f5",
        nodeSelectedBg: isDark ? "#303136" : "#f4f4f5",
        directoryNodeSelectedBg: isDark ? "#303136" : "#202124",
        directoryNodeSelectedColor: isDark ? "#f1f1f2" : "#ffffff",
      },
      Menu: {
        // 设置二级侧栏菜单：Mono 黑白高对比选中态
        itemBg: "transparent",
        itemColor: isDark ? "#c8c9cf" : "#50525a",
        itemHoverBg: isDark ? "#28292d" : "#f4f4f5",
        itemHoverColor: isDark ? "#f1f1f2" : "#202124",
        itemSelectedBg: isDark ? "#f1f1f2" : "#202124",
        itemSelectedColor: isDark ? "#18191c" : "#ffffff",
      },
      Segmented: {
        trackBg: isDark ? "#232529" : "#f4f4f5",
        itemSelectedBg: isDark ? "#303136" : "#ffffff",
        itemSelectedColor: isDark ? "#f1f1f2" : "#202124",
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
        primaryColor: isDark ? "#18191c" : "#ffffff",
        defaultShadow: "none",
        primaryShadow: "none",
        dangerShadow: "none",
      },
      Checkbox: {
        colorWhite: isDark ? "#18191c" : "#ffffff",
      },
      Radio: {
        colorWhite: isDark ? "#18191c" : "#ffffff",
        buttonSolidCheckedColor: isDark ? "#18191c" : "#ffffff",
      },
      Switch: {
        handleBg: isDark ? "#18191c" : "#ffffff",
        colorTextLightSolid: isDark ? "#18191c" : "#ffffff",
      },
      Input: {
        // 深色模式下显式收口输入框/文本域底色，避免暗底发灰影响对比度
        colorBgContainer: isDark ? "#151619" : "#ffffff",
        activeBg: isDark ? "#151619" : "#ffffff",
        hoverBg: isDark ? "#151619" : "#ffffff",
      },
      Alert: {
        borderRadiusLG: 8,
      },
    },
  };
}
