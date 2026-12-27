import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";
import { flushModalMotion } from "./ui-test-utils";

export async function respondToUnsavedDialog(
  user: UserEvent,
  name: "留在本页继续编辑" | "放弃修改并离开",
) {
  const dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("存在未保存的修改");
  await user.click(within(dialog).getByRole("button", { name }));
  await waitFor(() => {
    flushModalMotion();
    expect(screen.queryAllByRole("dialog", { hidden: true })).toHaveLength(0);
  });
}
