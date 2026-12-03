// @vitest-environment happy-dom
import { App } from "@/App";
import { buildAppTheme } from "@/lib/antd-theme";
import { queryKeys } from "@/lib/query-keys";
import { ConfigProvider } from "antd";
import { describe, expect, it } from "vitest";
import {
  buildErrorStatus,
  createStaticQueryClient,
  renderWithQueryClient,
} from "./helpers/ui-test-utils";

describe("ADR-043 灰底白框：Layout 根背景回落 colorBgLayout（不透黑）", () => {
  it("theme no longer overrides Layout.bodyBg; headerBg/siderBg stay transparent", () => {
    for (const isDark of [false, true]) {
      const theme = buildAppTheme(isDark);
      const layout = (theme.components as Record<string, Record<string, unknown>>).Layout!;
      // bodyBg 覆写已删：.ant-layout 根回落 antd 默认 = colorBgLayout（灰底不透明）
      expect(layout.bodyBg).toBeUndefined();
      expect(layout.headerBg).toBe("transparent");
      expect(layout.siderBg).toBe("transparent");
      // 灰底层级仍锁定：亮 #f6f7f9 / 暗 #111214
      expect(theme.token!.colorBgLayout).toBe(isDark ? "#111214" : "#f6f7f9");
      expect(theme.token!.colorBgContainer).toBe(isDark ? "#18191c" : "#ffffff");
    }
  });

  it("App root .ant-layout carries no inline transparent background and the header keeps its own container bg (white frame on gray)", () => {
    const client = createStaticQueryClient();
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
