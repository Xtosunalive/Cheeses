// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import { App } from "@/App";
import { buildAppTheme } from "@/lib/antd-theme";
import { queryKeys } from "@/lib/query-keys";
import { ConfigProvider, theme as antdTheme } from "antd";
import { describe, expect, it } from "vitest";
import {
  buildErrorStatus,
  createStaticQueryClient,
  renderWithQueryClient,
} from "./helpers/ui-test-utils";

function relativeLuminance(hex: string): number {
  const normalized = hex.replace("#", "");
  const r = Number.parseInt(normalized.slice(0, 2), 16) / 255;
  const g = Number.parseInt(normalized.slice(2, 4), 16) / 255;
  const b = Number.parseInt(normalized.slice(4, 6), 16) / 255;
  const linearize = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("ADR-074 画布反转：Layout 根背景回落 colorBgLayout（侧栏与次级区灰、不透黑）", () => {
  it("theme no longer overrides Layout.bodyBg; headerBg/siderBg stay transparent", () => {
    for (const isDark of [false, true]) {
      const theme = buildAppTheme(isDark);
      const layout = (theme.components as Record<string, Record<string, unknown>>).Layout!;
      // bodyBg 覆写已删：.ant-layout 根回落 antd 默认 = colorBgLayout（灰底不透明）
      expect(layout.bodyBg).toBeUndefined();
      expect(layout.headerBg).toBe("transparent");
      expect(layout.siderBg).toBe("transparent");
      // Cheeses Mono 侧栏与次级区底色：亮 #fbfbfc / 暗 #151619；主区画布白/深灰
      expect(theme.token!.colorBgLayout).toBe(isDark ? "#151619" : "#fbfbfc");
      expect(theme.token!.colorBgContainer).toBe(isDark ? "#18191c" : "#ffffff");
    }
  });

  it("WCAG 2.1 AA contrast >= 4.5 for derived AntD Mono tokens & interactive controls in light and dark themes", () => {
    for (const isDark of [false, true]) {
      const theme = buildAppTheme(isDark);
      const derived = antdTheme.getDesignToken(theme);
      const components = theme.components as Record<string, Record<string, unknown>>;

      const textTiers = [derived.colorText, derived.colorTextSecondary, derived.colorTextTertiary];
      const surfaces = [
        derived.colorBgContainer,
        derived.colorBgLayout,
        derived.colorPrimaryBg,
        derived.controlItemBgActive,
      ];

      for (const fg of textTiers) {
        for (const bg of surfaces) {
          expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
        }
      }

      for (const bg of [derived.colorPrimaryBg, derived.colorPrimaryBgHover]) {
        expect(contrastRatio(derived.colorPrimary, bg)).toBeGreaterThanOrEqual(4.5);
      }

      const controlForegrounds = [
        components.Button!.primaryColor as string,
        components.Checkbox!.colorWhite as string,
        components.Radio!.colorWhite as string,
        components.Switch!.handleBg as string,
      ];

      for (const fg of controlForegrounds) {
        expect(contrastRatio(fg, derived.colorPrimary)).toBeGreaterThanOrEqual(4.5);
      }

      // W1 外部复核补齐：Menu 选中态、Tree 选中态与 colorLink 在浅/深双主题下的 WCAG AA (≥ 4.5:1)
      expect(
        contrastRatio(
          components.Menu!.itemSelectedColor as string,
          components.Menu!.itemSelectedBg as string,
        ),
      ).toBeGreaterThanOrEqual(4.5);

      expect(
        contrastRatio(
          components.Tree!.directoryNodeSelectedColor as string,
          components.Tree!.directoryNodeSelectedBg as string,
        ),
      ).toBeGreaterThanOrEqual(4.5);

      for (const bg of [derived.colorBgContainer, derived.colorBgLayout]) {
        expect(contrastRatio(derived.colorLink, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("WCAG 2.1 AA contrast >= 4.5 for --graph-card-muted in theme.css against light/dark colorBgContainer", () => {
    const themeCss = fs.readFileSync(
      path.resolve(import.meta.dirname, "../src/styles/theme.css"),
      "utf8",
    );
    const lightMatch = themeCss.match(/:root\s*\{[^}]*--graph-card-muted:\s*(#[0-9a-fA-F]{6})/);
    const darkMatch = themeCss.match(/\.dark\s*\{[^}]*--graph-card-muted:\s*(#[0-9a-fA-F]{6})/);
    expect(lightMatch?.[1]).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(darkMatch?.[1]).toMatch(/^#[0-9a-fA-F]{6}$/);

    const lightContainerBg = buildAppTheme(false).token!.colorBgContainer as string;
    const darkContainerBg = buildAppTheme(true).token!.colorBgContainer as string;
    expect(contrastRatio(lightMatch![1]!, lightContainerBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(darkMatch![1]!, darkContainerBg)).toBeGreaterThanOrEqual(4.5);
  });

  it("App root .ant-layout carries no inline transparent background and the header keeps its own container bg (white canvas)", () => {
    const client = createStaticQueryClient();
    client.setQueryData(queryKeys.authStatus, {
      auth_mode: "disabled_local_only",
      authenticated: true,
      needs_bootstrap: false,
      oidc_enabled: false,
      account: null,
      user: null,
      steward_domain_ids: [],
    });
    client.setQueryData(queryKeys.systemStatus, { ...buildErrorStatus("x"), load_error: null });
    const html = renderWithQueryClient(
      client,
      <ConfigProvider theme={buildAppTheme(false)}>
        <App />
      </ConfigProvider>,
    );
    // 根/内层 .ant-layout 一律不再写内联透明背景（bodyBg 回落 colorBgLayout，灰底不透明）
    expect(html).not.toMatch(
      /class="(?:ant |)ant-layout[^"]*"[^>]*style="[^"]*background:\s*transparent/,
    );
    // 顶栏白框背景仍在（colorBgContainer 内联，testid 位于 style 之后）
    expect(html).toMatch(
      /<header[^>]*style="background:#ffffff;[^"]*"[^>]*data-testid="app-top-bar"/,
    );
  });
});
