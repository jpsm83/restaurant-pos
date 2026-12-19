/**
 * Service → POS tab workspace — draft builder, edit/remove, and batch send
 * against the mocked HTTP boundary.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithI18n } from "@/test/i18nTestUtils";
import BusinessPosTabPage from "../BusinessPosTabPage";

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

const sentOrder = {
  _id: "o-sent",
  orderStatus: "Sent",
  billingStatus: "Open",
  batchId: "batch-1",
  businessGoodId: { _id: "g1", name: "Burger", sellingPrice: 12 },
  addOns: [],
  orderGrossPrice: 12,
  orderNetPrice: 12,
  orderCostPrice: 0,
};

const draftOrder = {
  _id: "o-draft-1",
  orderStatus: "Draft",
  billingStatus: "Open",
  businessGoodId: { _id: "g1", name: "Burger", sellingPrice: 12 },
  addOns: [{ _id: "g-cheese", name: "Cheese", sellingPrice: 1.5 }],
  choiceSelections: [{ choiceGroupId: "cg-doneness", choiceLabel: "Medium" }],
  comments: "Less salt",
  orderGrossPrice: 13.5,
  orderNetPrice: 13.5,
  orderCostPrice: 0,
};

const tab = {
  _id: "si1",
  dailyReferenceNumber: 7,
  salesInstanceStatus: "Occupied",
  guests: 2,
  salesPointId: { salesPointName: "Table 1" },
  batches: [{ identificationCode: "A-1", orders: [sentOrder] }],
};

function good(overrides: Record<string, unknown>) {
  return {
    name: "",
    description: undefined,
    mainCategory: "Food",
    subcategory: { id: "sc1", label: "Mains", mainCategory: "Food" },
    sellingPrice: 1,
    onMenu: true,
    addOn: false,
    simple: true,
    availability: "Available",
    images: [],
    choiceGroups: [],
    keyword: "item",
    ...overrides,
  };
}

const goods = [
  good({
    id: "g1",
    name: "Burger",
    sellingPrice: 12,
    choiceGroups: [
      {
        id: "cg-doneness",
        name: "Doneness",
        required: true,
        choices: [{ label: "Rare" }, { label: "Medium" }],
      },
      {
        id: "cg-sauce",
        name: "Sauce",
        required: false,
        choices: [{ label: "Ketchup" }, { label: "Mayo" }],
      },
    ],
  }),
  good({ id: "g-cheese", name: "Cheese", sellingPrice: 1.5, addOn: true }),
  good({ id: "g-bacon", name: "Bacon", sellingPrice: 2, addOn: true }),
  good({
    id: "g-86",
    name: "Truffle pasta",
    sellingPrice: 20,
    availability: "Manually unavailable",
  }),
  good({ id: "g-off", name: "Secret dish", sellingPrice: 9, onMenu: false }),
  good({ id: "g-recipe", name: "Mushroom risotto", sellingPrice: 14, simple: false }),
];

let promotions: unknown[] = [];

function renderPage(language?: "en" | "es") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: 0 },
    },
  });

  return renderWithI18n(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/business/b1/pos/si1"]}>
        <Routes>
          <Route
            path="/business/:businessId/pos/:salesInstanceId"
            element={<BusinessPosTabPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
    { language },
  );
}

describe("BusinessPosTabPage", () => {
  beforeEach(() => {
    promotions = [];
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
    mockPost.mockResolvedValue({ data: draftOrder });
    mockPatch.mockResolvedValue({ data: draftOrder });
    mockDelete.mockResolvedValue({ data: undefined });
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1") {
        return Promise.resolve({ data: tab });
      }
      if (url === "/api/v1/orders/salesInstance/si1") {
        return Promise.resolve({ data: [draftOrder, sentOrder] });
      }
      if (url === "/api/v1/business/b1/goods") {
        return Promise.resolve({ data: goods });
      }
      if (url === "/api/v1/promotions/business/b1") {
        return Promise.resolve({ data: promotions });
      }
      if (url === "/api/v1/business/b1/profile") {
        return Promise.resolve({
          data: { timezone: "UTC", currencyTrade: "USD" },
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
  });

  it("shows drafts and sent batches, and builds a draft with choices, repeated add-ons and a comment", async () => {
    const user = userEvent.setup();
    await renderPage();

    expect(await screen.findByText("Table 1")).toBeInTheDocument();
    expect(screen.getByText("Batch A-1")).toBeInTheDocument();
    expect(screen.getByText(/Less salt/)).toBeInTheDocument();

    const mainGood = screen.getByLabelText("Main good");
    expect(screen.queryByRole("option", { name: "Truffle pasta" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Secret dish" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Mushroom risotto" }),
    ).not.toBeInTheDocument();
    await user.selectOptions(mainGood, "g1");

    const addDraft = screen.getByRole("button", { name: "Add draft" });
    expect(addDraft).toBeDisabled();

    await user.click(screen.getByLabelText("Rare"));
    // Optional groups may be chosen and cleared again before adding.
    await user.click(screen.getByLabelText("Mayo"));
    await user.click(screen.getByLabelText("No choice"));
    expect(addDraft).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Add add-on" }));
    await user.click(screen.getByRole("button", { name: "Add add-on" }));
    await user.type(screen.getByLabelText("Kitchen comment"), "Extra napkins");

    await user.click(addDraft);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith("/api/v1/orders", {
        businessGoodId: "g1",
        addOns: ["g-cheese", "g-cheese"],
        choiceSelections: [
          { choiceGroupId: "cg-doneness", choiceLabel: "Rare" },
        ],
        orderGrossPrice: 15,
        orderNetPrice: 15,
        orderCostPrice: 0,
        comments: "Extra napkins",
        salesInstanceId: "si1",
        businessId: "b1",
        dailyReferenceNumber: 7,
      });
    });
  });

  it("prices the draft preview and payload with the shared promotion algorithm", async () => {
    const user = userEvent.setup();
    promotions = [
      {
        promotionName: "Lunch 20%",
        promotionPeriod: {
          start: "2026-01-01T00:00:00.000Z",
          end: "2026-12-31T23:59:59.000Z",
        },
        weekDays: [
          "Monday",
          "Tuesday",
          "Wednesday",
          "Thursday",
          "Friday",
          "Saturday",
          "Sunday",
        ],
        activePromotion: true,
        promotionType: { discountPercent: 20 },
        businessGoodsToApplyIds: [{ _id: "g1", name: "Burger" }],
        applyToDelivery: false,
      },
    ];
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Main good"),
      "g1",
    );
    expect(await screen.findByText(/Promotion: Lunch 20%/)).toBeInTheDocument();
    expect(screen.getByText(/\$9\.60/)).toBeInTheDocument();

    await user.click(screen.getByLabelText("Medium"));
    await user.click(screen.getByRole("button", { name: "Add draft" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/orders",
        expect.objectContaining({
          orderGrossPrice: 12,
          orderNetPrice: 9.6,
          promotionApplyed: "Lunch 20%",
        }),
      );
    });
  });

  it("edits a draft before sending", async () => {
    const user = userEvent.setup();
    await renderPage();

    await user.click(await screen.findByRole("button", { name: "Edit draft" }));

    const comment = screen.getByLabelText("Kitchen comment");
    expect(comment).toHaveValue("Less salt");
    await user.clear(comment);
    await user.type(comment, "Very little salt");
    await user.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith(
        "/api/v1/orders/o-draft-1",
        expect.objectContaining({
          businessGoodId: "g1",
          addOns: ["g-cheese"],
          choiceSelections: [
            { choiceGroupId: "cg-doneness", choiceLabel: "Medium" },
          ],
          comments: "Very little salt",
          orderGrossPrice: 13.5,
          orderNetPrice: 13.5,
        }),
      );
    });
  });

  it("removes a draft, leaving nothing behind", async () => {
    const user = userEvent.setup();
    await renderPage();

    await user.click(await screen.findByRole("button", { name: "Remove draft" }));

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith("/api/v1/orders/o-draft-1");
    });
  });

  it("sends selected drafts as one batch and shows the identification code", async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValue({
      data: {
        batch: { identificationCode: "B-9" },
        orders: [{ _id: "o-draft-1", orderNetPrice: 13.5 }],
      },
    });
    await renderPage();

    await user.click(
      await screen.findByLabelText("Select draft Burger"),
    );
    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith("/api/v1/batches", {
        orderIds: ["o-draft-1"],
      });
    });
    expect(
      await screen.findByText(/Batch B-9 sent\. Total \$13\.50/),
    ).toBeInTheDocument();
  });

  it("blocks editing and sending a draft whose good became unavailable", async () => {
    const unavailableDraft = {
      _id: "o-draft-86",
      orderStatus: "Draft",
      businessGoodId: { _id: "g-86", name: "Truffle pasta", sellingPrice: 20 },
      addOns: [],
      orderGrossPrice: 20,
      orderNetPrice: 20,
      orderCostPrice: 0,
    };
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1") {
        return Promise.resolve({ data: tab });
      }
      if (url === "/api/v1/orders/salesInstance/si1") {
        return Promise.resolve({
          data: [draftOrder, unavailableDraft, sentOrder],
        });
      }
      if (url === "/api/v1/business/b1/goods") {
        return Promise.resolve({ data: goods });
      }
      if (url === "/api/v1/promotions/business/b1") {
        return Promise.resolve({ data: promotions });
      }
      if (url === "/api/v1/business/b1/profile") {
        return Promise.resolve({
          data: { timezone: "UTC", currencyTrade: "USD" },
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    await renderPage();

    expect(
      await screen.findByText(
        "A good on this draft is no longer available.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("checkbox", { name: "Select draft Truffle pasta" }),
    ).not.toBeInTheDocument();
    // Only the orderable Burger draft keeps its edit control.
    expect(
      screen.getAllByRole("button", { name: "Edit draft" }),
    ).toHaveLength(1);
  });

  it("uses Spanish copy for the workspace chrome", async () => {
    await renderPage("es");

    expect(await screen.findByText("Lote A-1")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Añadir borrador" }),
    ).toBeDisabled();
  });

  it("surfaces a backend refusal when adding a draft fails", async () => {
    const user = userEvent.setup();
    const failure = Object.assign(new Error("bad request"), {
      isAxiosError: true,
      response: {
        status: 400,
        data: { type: "https://api.example/bad-request", detail: "nope" },
      },
    });
    mockPost.mockRejectedValue(failure);
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Main good"),
      "g1",
    );
    await user.click(screen.getByLabelText("Rare"));
    await user.click(screen.getByRole("button", { name: "Add draft" }));

    expect(
      await screen.findByText(/Could not add the draft/),
    ).toBeInTheDocument();
  });
});
