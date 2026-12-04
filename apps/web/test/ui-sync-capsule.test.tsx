// @vitest-environment happy-dom
import { AppSideNav } from "@/components/shell/AppSideNav";
import type { PrimarySection } from "@/lib/router";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

describe("SPEC AppSideNav auto-expand/collapse (ADR-045 auto-ontology NavRail)", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to 48px collapsed rail without badges, expands on mouse enter and collapses on mouse leave", async () => {
    const { container } = render(
      <AppSideNav activeSection="documents" onSelect={() => undefined} />,
    );

    const nav = screen.getByTestId("nav-rail");
    const hoverSurface = nav.firstElementChild as HTMLElement;
    expect(nav.getAttribute("data-collapsed")).toBe("true");
    // 彻底移除导航角标（ADR-045）
    expect(container.querySelector(".ant-badge")).toBeNull();

    fireEvent.mouseEnter(hoverSurface);
    expect(nav.getAttribute("data-collapsed")).toBe("false");

    fireEvent.mouseLeave(hoverSurface);
    await waitFor(() => expect(nav.getAttribute("data-collapsed")).toBe("true"));
  });

  it("renders three business items plus the bottom gear 设置 entry with aria-current tracking (ADR-054②)", () => {
    const { rerender } = render(
      <AppSideNav activeSection="documents" onSelect={() => undefined} />,
    );

    // 业务主视图三项保持不变
    expect(screen.getByTestId("nav-concepts")).not.toBeNull();
    expect(screen.getByTestId("nav-graph")).not.toBeNull();
    expect(screen.getByTestId("nav-documents")).not.toBeNull();
    expect(screen.getByTestId("nav-documents").getAttribute("aria-current")).toBe("page");

    // 底部齿轮「设置」入口：menuitem 文案、aria-current 跟随设置路由
    const settingsItem = screen.getByTestId("nav-settings");
    expect(settingsItem.getAttribute("role")).toBe("menuitem");
    expect(settingsItem.getAttribute("aria-label")).toBe("设置");
    expect(settingsItem.textContent).toContain("设置");
    expect(settingsItem.getAttribute("aria-current")).toBeNull();

    rerender(<AppSideNav activeSection="settings" onSelect={() => undefined} />);
    expect(screen.getByTestId("nav-settings").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("nav-documents").getAttribute("aria-current")).toBeNull();
  });

  it("emits onSelect with the settings section when the gear entry is clicked", () => {
    const selected: PrimarySection[] = [];
    render(<AppSideNav activeSection="concepts" onSelect={(section) => selected.push(section)} />);

    screen.getByTestId("nav-settings").click();
    expect(selected).toEqual(["settings"]);
  });
});
