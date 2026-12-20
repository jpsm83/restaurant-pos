import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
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
  });
});
