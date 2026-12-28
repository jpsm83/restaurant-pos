/**
 * Sales points authoring page — access gate, empty list invite, create happy
 * path with issued QR, and English/Spanish copy.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "@/test/i18nTestUtils";
import BusinessSalesPointsPage from "../BusinessSalesPointsPage";

const { mockGet, mockPost, mockPatch, mockDelete } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
  mockPatch: vi.fn(),
  mockDelete: vi.fn(),
}));

vi.mock("@/services/http", () => ({
  http: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

const managerAccess = {
  businessId: "b1",
  effectiveLayer: "manager",
  source: "membership",
  jobRoles: ["Manager"],
  capabilities: [],
  canEnterBusiness: true,
};

const createdPoint = {
  id: "sp1",
  salesPointName: "Table 1",
  salesPointType: "table",
  selfOrdering: false,
  qrCode: "a".repeat(64),
  businessId: "b1",
  deleted: false,
};

function renderPage(language?: "en" | "es") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: 0 },
    },
  });

  return renderWithI18n(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/business/b1/sales-points"]}>
        <Routes>
          <Route
            path="/business/:businessId/sales-points"
            element={<BusinessSalesPointsPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
    { language },
  );
}

function useEndpoints(options: {
  access?: typeof managerAccess;
  points?: typeof createdPoint[];
}) {
  mockGet.mockImplementation((url: string) => {
    if (url === "/api/v1/business/b1/access") {
      return Promise.resolve({ data: options.access ?? managerAccess });
    }
    if (url === "/api/v1/business/b1/sales-points") {
      return Promise.resolve({ data: options.points ?? [] });
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}

describe("BusinessSalesPointsPage", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
  });

  it("shows the empty state when the venue has no points", async () => {
    useEndpoints({ points: [] });

    await renderPage();

    expect(await screen.findByText("No sales points yet")).toBeInTheDocument();
    expect(
      screen.getByText("Add the first served point to get started."),
    ).toBeInTheDocument();
  });

  it("lets a manager create a served point and shows the issued QR", async () => {
    useEndpoints({ points: [] });
    mockPost.mockResolvedValue({ data: createdPoint });
    const user = userEvent.setup();

    await renderPage();

    await user.type(await screen.findByLabelText("Name"), "Table 1");
    await user.click(screen.getByRole("button", { name: "Save sales point" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/business/b1/sales-points",
        {
          salesPointName: "Table 1",
          salesPointType: "table",
          selfOrdering: false,
        },
        { headers: { "Idempotency-Key": expect.any(String) } },
      );
    });

    expect(
      await screen.findByText(
        `Created Table 1. QR identity: ${createdPoint.qrCode}`,
      ),
    ).toBeInTheDocument();
  });

  it.each([
    ["employee", "Waiter"],
    ["supervisor", "Supervisor"],
  ] as const)(
    "shows the access-denied state for a %s",
    async (layer, jobRole) => {
      useEndpoints({
        access: {
          ...managerAccess,
          effectiveLayer: layer,
          jobRoles: [jobRole],
        },
      });

      await renderPage();

      expect(
        await screen.findByText("Sales points are not available"),
      ).toBeInTheDocument();
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(mockGet).toHaveBeenCalledWith("/api/v1/business/b1/access", {
        signal: expect.any(AbortSignal),
      });
    },
  );

  it("shows the issued QR when self-ordering is off", async () => {
    useEndpoints({
      points: [{ ...createdPoint, selfOrdering: false }],
    });

    await renderPage();

    expect(
      await screen.findByText(`QR: ${createdPoint.qrCode}`),
    ).toBeInTheDocument();
    expect(screen.getByText("Self-ordering off")).toBeInTheDocument();
  });

  it("lets a manager edit an existing point in place", async () => {
    useEndpoints({ points: [createdPoint] });
    mockPatch.mockResolvedValue({
      data: { ...createdPoint, salesPointName: "Table 2", selfOrdering: true },
    });
    const user = userEvent.setup();

    await renderPage();

    await user.click(await screen.findByRole("button", { name: "Edit" }));

    const row = screen.getByRole("listitem");
    const nameInput = within(row).getByLabelText("Name");
    await user.clear(nameInput);
    await user.type(nameInput, "Table 2");
    await user.click(within(row).getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith(
        "/api/v1/business/b1/sales-points/sp1",
        {
          salesPointName: "Table 2",
          salesPointType: "table",
          selfOrdering: false,
        },
      );
    });

    expect(await screen.findByText("Updated Table 2.")).toBeInTheDocument();
  });

  it("lets a manager reissue a point's QR identity", async () => {
    useEndpoints({ points: [createdPoint] });
    const newQr = "b".repeat(64);
    mockPost.mockResolvedValue({ data: { ...createdPoint, qrCode: newQr } });
    const user = userEvent.setup();

    await renderPage();

    await user.click(await screen.findByRole("button", { name: "Reissue QR" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/business/b1/sales-points/sp1/reissue-qr",
        undefined,
        { headers: { "Idempotency-Key": expect.any(String) } },
      );
    });

    expect(
      await screen.findByText(
        `Reissued the QR for Table 1. New identity: ${newQr}`,
      ),
    ).toBeInTheDocument();
  });

  it("lets a manager delete an active point", async () => {
    useEndpoints({ points: [createdPoint] });
    mockDelete.mockResolvedValue({ data: undefined });
    const user = userEvent.setup();

    await renderPage();

    await user.click(await screen.findByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith(
        "/api/v1/business/b1/sales-points/sp1",
        { headers: { "Idempotency-Key": expect.any(String) } },
      );
    });
  });

  it("lets a manager reactivate a deleted point", async () => {
    useEndpoints({
      points: [{ ...createdPoint, deleted: true }],
    });
    mockPost.mockResolvedValue({
      data: { ...createdPoint, deleted: false },
    });
    const user = userEvent.setup();

    await renderPage();

    expect(await screen.findByText("Deleted")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Reactivate" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/business/b1/sales-points/sp1/reactivate",
        undefined,
        { headers: { "Idempotency-Key": expect.any(String) } },
      );
    });
  });

  it("renders the created message in Spanish", async () => {
    useEndpoints({ points: [] });
    mockPost.mockResolvedValue({ data: createdPoint });
    const user = userEvent.setup();

    await renderPage("es");

    await user.type(await screen.findByLabelText("Nombre"), "Table 1");
    await user.click(
      screen.getByRole("button", { name: "Guardar punto de venta" }),
    );

    expect(
      await screen.findByText(
        `Se creó Table 1. Identidad QR: ${createdPoint.qrCode}`,
      ),
    ).toBeInTheDocument();
  });

  it("renders Spanish authoring copy", async () => {
    useEndpoints({ points: [] });

    await renderPage("es");

    expect(
      await screen.findByRole("heading", { name: "Puntos de venta" }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("Aún no hay puntos de venta"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Guardar punto de venta" }),
    ).toBeInTheDocument();
  });
});
