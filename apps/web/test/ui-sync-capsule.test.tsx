// @vitest-environment happy-dom
import { AppSideNav } from "@/components/shell/AppSideNav";
import type { PrimarySection } from "@/lib/router";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupDomShims } from "./helpers/ui-test-utils";

describe("SPEC AppSideNav merged sidebar (v3.13 W2)", () => {
  beforeEach(() => {
    setupDomShims();
  });

  afterEach(() => {
    cleanup();
  });

  it("defaults to 232px expanded sidebar without AntD Badge, and collapses to 60px via collapsed prop", () => {
    const { container, rerender } = render(
      <AppSideNav activeSection="sources" onSelect={() => undefined} />,
    );

    const nav = screen.getByTestId("nav-rail");
    expect(nav.getAttribute("data-collapsed")).toBe("false");
    expect(nav.className).toContain("w-[232px]");
    expect(container.querySelector(".ant-badge")).toBeNull();
    expect(screen.getByTestId("merged-subnav-host").hidden).toBe(false);

    rerender(<AppSideNav activeSection="sources" collapsed onSelect={() => undefined} />);
    expect(nav.getAttribute("data-collapsed")).toBe("true");
    expect(nav.className).toContain("w-[60px]");
    expect(screen.getByTestId("merged-subnav-host").hidden).toBe(true);
  });

  it("renders four business items plus bottom 设置 entry with aria-current tracking", () => {
    const { rerender } = render(<AppSideNav activeSection="sources" onSelect={() => undefined} />);

    expect(screen.getByTestId("nav-search")).not.toBeNull();
    expect(screen.getByTestId("nav-sources")).not.toBeNull();
    expect(screen.getByTestId("nav-glossary")).not.toBeNull();
    expect(screen.getByTestId("nav-graph")).not.toBeNull();
    expect(screen.getByTestId("nav-sources").getAttribute("aria-current")).toBe("page");

    const settingsItem = screen.getByTestId("nav-settings");
    expect(settingsItem.getAttribute("role")).toBe("menuitem");
    expect(settingsItem.getAttribute("aria-label")).toBe("设置");
    expect(settingsItem.textContent).toContain("设置");
    expect(settingsItem.getAttribute("aria-current")).toBeNull();

    rerender(<AppSideNav activeSection="settings" onSelect={() => undefined} />);
    expect(screen.getByTestId("nav-settings").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("nav-sources").getAttribute("aria-current")).toBeNull();
  });

  it("emits onSelect with the settings section when the gear entry is clicked", () => {
    const selected: PrimarySection[] = [];
    render(<AppSideNav activeSection="glossary" onSelect={(section) => selected.push(section)} />);

    screen.getByTestId("nav-settings").click();
    expect(selected).toEqual(["settings"]);
  });
});
