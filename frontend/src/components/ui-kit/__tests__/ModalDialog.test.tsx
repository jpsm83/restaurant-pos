import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "@/test/i18nTestUtils";
import { ModalDialog } from "../ModalDialog";

describe("ModalDialog", () => {
  it("renders its title, description, and body when open", async () => {
    await renderWithI18n(
      <ModalDialog
        open
        onOpenChange={() => undefined}
        title="Dialog title"
        description="Dialog description"
      >
        <p>Dialog body</p>
      </ModalDialog>,
    );

    expect(
      screen.getByRole("heading", { name: "Dialog title" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Dialog description")).toBeInTheDocument();
    expect(screen.getByText("Dialog body")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
      "Dialog description",
    );
  });

  it("requests dismissal when Escape is pressed", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    await renderWithI18n(
      <ModalDialog
        open
        onOpenChange={onOpenChange}
        title="Dialog title"
        description="Dialog description"
      >
        <p>Dialog body</p>
      </ModalDialog>,
    );

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
