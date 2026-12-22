/**
 * Service → POS — served-point list/grid and the open-tab happy path.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithI18n } from "@/test/i18nTestUtils";
import BusinessPosPage from "../BusinessPosPage";

const { mockGet, mockPost } = vi.hoisted(() => ({
  mockGet: vi.fn(),
  mockPost: vi.fn(),
}));

vi.mock("@/services/http", () => ({
  http: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

vi.mock("@/auth/store/AuthContext", () => ({
  useAuth: () => ({
    state: {
      status: "authenticated",
      user: {
        id: "u1",
        email: "u@test.local",
        type: "user",
        role: "Customer",
      },
      error: null,
    },
  }),
}));

const points = [
  {
    id: "sp1",
    salesPointName: "Table 1",
    salesPointType: "table",
    selfOrdering: false,
    available: true,
  },
  {
    id: "sp2",
    salesPointName: "Bar",
    salesPointType: "bar",
    selfOrdering: true,
    available: false,
  },
];

function keyedWriteConfig() {
  return expect.objectContaining({
    headers: expect.objectContaining({
      "Idempotency-Key": expect.any(String),
    }),
  });
}

function idempotencyKeysFor(url: string): unknown[] {
  return mockPost.mock.calls
    .filter(([callUrl]) => callUrl === url)
    .map(
      ([, , config]) =>
        (config as { headers?: Record<string, unknown> } | undefined)?.headers?.[
          "Idempotency-Key"
        ],
    );
}

function renderPage(language?: "en" | "es") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: 0 },
    },
  });

  return renderWithI18n(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/business/b1/pos"]}>
        <Routes>
          <Route path="/business/:businessId/pos" element={<BusinessPosPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
    { language },
  );
}

describe("BusinessPosPage", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/sales-points/pos") {
        return Promise.resolve({ data: points });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
  });

  it("opens a staff tab from the grid and switches to the list", async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValue({ data: { message: "ok" } });
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/sales-points/pos") {
        return Promise.resolve({ data: points });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    await renderPage();

    expect(await screen.findByText("Table 1")).toBeInTheDocument();
    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.getByText("Occupied")).toBeInTheDocument();
    expect(screen.getByText("Self-ordering off")).toBeInTheDocument();
    expect(screen.getByText("Self-ordering on")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open tab" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.clear(screen.getByLabelText("Guests"));
    await user.type(screen.getByLabelText("Guests"), "4");
    await user.type(screen.getByLabelText(/Client name/), "Ada");
    await user.click(screen.getByRole("button", { name: "Open tab" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/salesInstances",
        {
          businessId: "b1",
          salesPointId: "sp1",
          guests: 4,
          clientName: "Ada",
        },
        keyedWriteConfig(),
      );
    });
    expect(await screen.findByText("Opened a tab on Table 1.")).toBeInTheDocument();
  });

  it("uses Spanish copy for the same open path", async () => {
    await renderPage("es");

    expect(await screen.findByText("Mesa")).toBeInTheDocument();
    expect(screen.getByText("Disponible")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abrir cuenta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cuadrícula" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("requests a handover on another employee's open tab", async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValue({ data: { message: "ok" } });
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/sales-points/pos") {
        return Promise.resolve({
          data: [
            {
              id: "sp2",
              salesPointName: "Table 2",
              salesPointType: "table",
              selfOrdering: false,
              available: false,
              openTab: {
                salesInstanceId: "si1",
                responsibleByUserId: "other-user",
                responsibleEmployeeName: "Ada User",
              },
            },
          ],
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    await renderPage();

    expect(await screen.findByText("Table 2")).toBeInTheDocument();
    expect(screen.getByText("Responsible: Ada User")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Request handover" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/salesInstances/si1/handover/request",
        undefined,
        keyedWriteConfig(),
      );
    });
    expect(await screen.findByText("Handover requested.")).toBeInTheDocument();
  });

  it("links an occupied tab card to its workspace", async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/sales-points/pos") {
        return Promise.resolve({
          data: [
            {
              id: "sp2",
              salesPointName: "Table 2",
              salesPointType: "table",
              selfOrdering: false,
              available: false,
              openTab: {
                salesInstanceId: "si1",
                responsibleByUserId: "u1",
                responsibleEmployeeName: "Me",
              },
            },
          ],
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    await renderPage();

    expect(
      await screen.findByRole("link", { name: "Open workspace" }),
    ).toHaveAttribute("href", "/business/b1/pos/si1");
  });

  it("does not offer a handover request on one's own open tab", async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/sales-points/pos") {
        return Promise.resolve({
          data: [
            {
              id: "sp2",
              salesPointName: "Table 2",
              salesPointType: "table",
              selfOrdering: false,
              available: false,
              openTab: {
                salesInstanceId: "si1",
                responsibleByUserId: "u1",
                responsibleEmployeeName: "Me",
              },
            },
          ],
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });

    await renderPage();

    expect(await screen.findByText("Table 2")).toBeInTheDocument();
    expect(screen.getByText("Responsible: Me")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Request handover" }),
    ).not.toBeInTheDocument();
  });

  it("reuses one Idempotency-Key when a failed open is retried", async () => {
    const user = userEvent.setup();
    let openCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances") {
        openCalls += 1;
        if (openCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({ data: { message: "ok" } });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    await renderPage();

    await user.click(await screen.findByRole("button", { name: "Open tab" }));
    await waitFor(() => expect(openCalls).toBe(1));
    expect(
      await screen.findByText(/We could not reach the server/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open tab" }));
    await waitFor(() => expect(openCalls).toBe(2));

    const keys = idempotencyKeysFor("/api/v1/salesInstances");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("reuses one Idempotency-Key when a failed handover request is retried", async () => {
    const user = userEvent.setup();
    let handoverCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/handover/request") {
        handoverCalls += 1;
        if (handoverCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({ data: { message: "ok" } });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/sales-points/pos") {
        return Promise.resolve({
          data: [
            {
              id: "sp2",
              salesPointName: "Table 2",
              salesPointType: "table",
              selfOrdering: false,
              available: false,
              openTab: {
                salesInstanceId: "si1",
                responsibleByUserId: "other-user",
                responsibleEmployeeName: "Ada User",
              },
            },
          ],
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Request handover" }),
    );
    await waitFor(() => expect(handoverCalls).toBe(1));
    expect(
      await screen.findByText(/We could not reach the server/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Request handover" }));
    await waitFor(() => expect(handoverCalls).toBe(2));
    expect(await screen.findByText("Handover requested.")).toBeInTheDocument();

    const keys = idempotencyKeysFor(
      "/api/v1/salesInstances/si1/handover/request",
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

});
