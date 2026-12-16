import type { ReactNode } from "react";
import { screen } from "@testing-library/react";
import { useForm } from "react-hook-form";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "@/test/i18nTestUtils";
import BusinessTaxSettingsPage from "../BusinessTaxSettingsPage";

vi.mock("@/components/BusinessProfileSettingsFormShell", () => ({
  BusinessProfileSettingsLoadingCard: ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  ),
  BusinessProfileSettingsFormShell: ({
    children,
  }: {
    children: (ctx: Record<string, unknown>) => ReactNode;
  }) => {
    const { register } = useForm({
      defaultValues: {
        taxConfig: {
          Food: 0,
          "Non-alcoholic drinks": 0,
          "Alcoholic drinks": 0,
          Merchandise: 0,
          Tobacco: 0,
          Tip: 0,
        },
      },
    });
    return <main>{children({ register })}</main>;
  },
}));

describe("BusinessTaxSettingsPage", () => {
  it("renders the tax rates section", async () => {
    await renderWithI18n(
      <MemoryRouter initialEntries={["/business/1/settings/tax"]}>
        <Routes>
          <Route
            path="/business/:businessId/settings/tax"
            element={<BusinessTaxSettingsPage />}
          />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      screen.getByRole("heading", { level: 2, name: "Tax rates" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Food")).toBeInTheDocument();
    expect(screen.getByLabelText("Non-alcoholic drinks")).toBeInTheDocument();
    expect(screen.getByLabelText("Tip")).toBeInTheDocument();
    expect(screen.getAllByText("%")).toHaveLength(6);
  });

  it("renders tax copy in Spanish", async () => {
    await renderWithI18n(
      <MemoryRouter initialEntries={["/business/1/settings/tax"]}>
        <Routes>
          <Route
            path="/business/:businessId/settings/tax"
            element={<BusinessTaxSettingsPage />}
          />
        </Routes>
      </MemoryRouter>,
      { language: "es" },
    );

    expect(
      screen.getByRole("heading", { level: 2, name: "Tipos impositivos" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Comida")).toBeInTheDocument();
    expect(screen.getByLabelText("Bebidas sin alcohol")).toBeInTheDocument();
    expect(screen.getByLabelText("Propina")).toBeInTheDocument();
  });
});
