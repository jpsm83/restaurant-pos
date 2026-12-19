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

const voidOrder = {
  _id: "o-void",
  orderStatus: "Sent",
  billingStatus: "Void",
  billingReasonCode: "wrongItem",
  billingReasonNote: "secret reason note",
  batchId: "batch-1",
  businessGoodId: { _id: "g-cheese", name: "Cheese", sellingPrice: 1.5 },
  addOns: [],
  orderGrossPrice: 1.5,
  orderNetPrice: 1.5,
  orderCostPrice: 0,
};

const tab = {
  _id: "si1",
  dailyReferenceNumber: 7,
  salesInstanceStatus: "Occupied",
  guests: 2,
  salesPointId: { salesPointName: "Table 1" },
  batches: [{ identificationCode: "A-1", orders: [sentOrder, voidOrder] }],
  payments: [
    {
      _id: "p1",
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 5,
      tipAmount: 1,
      takenAt: "2026-01-01T12:00:00.000Z",
    },
  ],
  totalNetOwed: 12,
  totalSettled: 5,
  outstandingBalance: 7,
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
let accessLayer = "employee";

function accessSnapshot() {
  return {
    businessId: "b1",
    effectiveLayer: accessLayer,
    source: "membership",
    jobRoles: [],
    capabilities: [],
    canEnterBusiness: true,
  };
}

function mockWorkspaceGets(
  overrides: { tabData?: unknown; ordersData?: unknown } = {},
) {
  mockGet.mockImplementation((url: string) => {
    if (url === "/api/v1/salesInstances/si1") {
      return Promise.resolve({ data: overrides.tabData ?? tab });
    }
    if (url === "/api/v1/orders/salesInstance/si1") {
      return Promise.resolve({
        data: overrides.ordersData ?? [draftOrder, sentOrder],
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
    if (url === "/api/v1/business/b1/access") {
      return Promise.resolve({ data: accessSnapshot() });
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}

/** Pick a reason in the correction form's shadcn Select by its label. */
async function chooseCorrectionReason(
  user: ReturnType<typeof userEvent.setup>,
  optionName: string,
) {
  await user.click(screen.getByRole("combobox", { name: "Reason" }));
  await user.click(
    await screen.findByRole("option", { name: optionName }),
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
    accessLayer = "employee";
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
    mockPost.mockResolvedValue({ data: draftOrder });
    mockPatch.mockResolvedValue({ data: draftOrder });
    mockDelete.mockResolvedValue({ data: undefined });
    mockWorkspaceGets();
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
    mockWorkspaceGets({
      ordersData: [draftOrder, unavailableDraft, sentOrder],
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
    expect(screen.getByText("Cuenta")).toBeInTheDocument();
    expect(screen.getByText("Saldo pendiente")).toBeInTheDocument();
    expect(screen.getByText(/Tarjeta/)).toBeInTheDocument();
    expect(screen.getByText("Anulado")).toBeInTheDocument();
  });

  it("lets a manager void a sent order with an Other reason note", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    mockPatch.mockResolvedValue({
      data: { billingStatus: "Void", billingReasonCode: "other" },
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Void" }),
    );
    await chooseCorrectionReason(user, "Other");
    await user.type(
      screen.getByLabelText("Reason note"),
      "Guest left without paying",
    );
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith("/api/v1/orders/o-sent/void", {
        reasonCode: "other",
        reasonNote: "Guest left without paying",
      });
    });
  });

  it("lets a manager invite a sent order with a catalogue reason and no note", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    mockPatch.mockResolvedValue({
      data: { billingStatus: "Invitation", billingReasonCode: "guestRecovery" },
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Invite" }),
    );
    await chooseCorrectionReason(user, "Guest recovery");
    // A note is only offered with the Other reason.
    expect(
      screen.queryByLabelText("Reason note"),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith(
        "/api/v1/orders/o-sent/invitation",
        { reasonCode: "guestRecovery" },
      );
    });
  });

  it("lets a manager apply a percentage manual discount with a reason", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    mockPatch.mockResolvedValue({
      data: { discountPercentage: 10, orderNetPrice: 10.8 },
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Manual discount" }),
    );
    await user.type(screen.getByLabelText("Discount percentage"), "10");
    await chooseCorrectionReason(user, "Manager discretion");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith(
        "/api/v1/orders/o-sent/manual-discount",
        { discountPercentage: 10, reasonCode: "managerDiscretion" },
      );
    });
  });

  it("lets a manager cancel a sent order", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    await renderPage();

    // The first cancel control belongs to the open Burger line.
    const [cancelButton] = await screen.findAllByRole("button", {
      name: "Cancel order",
    });
    await user.click(cancelButton);

    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith("/api/v1/orders/o-sent");
    });
  });

  it("hides manager corrections from a non-manager", async () => {
    await renderPage();

    expect(
      await screen.findByText("Batch A-1"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Void" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Invite" }),
    ).not.toBeInTheDocument();
  });

  it("offers Paid-line recovery corrections on a closed tab to a manager", async () => {
    accessLayer = "manager";
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        batches: [
          {
            identificationCode: "A-1",
            orders: [{ ...sentOrder, billingStatus: "Paid" }],
          },
        ],
      },
    });
    await renderPage();

    expect(
      await screen.findByText("This tab is closed."),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Void" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Cancel order" }),
    ).toBeInTheDocument();
    // A settled line never takes a manual discount.
    expect(
      screen.queryByRole("button", { name: "Manual discount" }),
    ).not.toBeInTheDocument();
  });

  it("surfaces a backend refusal on a correction without losing the workspace", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    const failure = Object.assign(new Error("forbidden"), {
      isAxiosError: true,
      response: {
        status: 403,
        data: { type: "https://api.example/forbidden", detail: "denied" },
      },
    });
    mockPatch.mockRejectedValue(failure);
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Void" }),
    );
    await chooseCorrectionReason(user, "Wrong item");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(
      await screen.findByText("You do not have permission to do that."),
    ).toBeInTheDocument();
    // The workspace and the open correction form survive the refusal.
    expect(screen.getByText("Batch A-1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add draft" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Apply" })).toBeInTheDocument();
  });

  it("names the reopen-the-day remedy when the bill-edit window refuses", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    const failure = Object.assign(new Error("conflict"), {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          type: "https://api.example/conflict",
          detail: "Reopen the work day before changing this bill",
        },
      },
    });
    mockPatch.mockRejectedValue(failure);
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Void" }),
    );
    await chooseCorrectionReason(user, "Wrong item");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    expect(
      await screen.findByText(/Reopen the work day/),
    ).toBeInTheDocument();
  });

  it("refreshes the bill after a correction", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    mockPatch.mockResolvedValue({
      data: { billingStatus: "Void", billingReasonCode: "wrongItem" },
    });
    const refreshedTab = {
      ...tab,
      batches: [
        {
          identificationCode: "A-1",
          orders: [
            { ...sentOrder, billingStatus: "Void" },
            voidOrder,
          ],
        },
      ],
      totalNetOwed: 0,
      totalSettled: 5,
      outstandingBalance: 0,
    };
    let tabFetches = 0;
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1") {
        tabFetches += 1;
        return Promise.resolve({
          data: tabFetches > 1 ? refreshedTab : tab,
        });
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
      if (url === "/api/v1/business/b1/access") {
        return Promise.resolve({ data: accessSnapshot() });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    await renderPage();

    expect(await screen.findAllByText("Uncharged")).toHaveLength(1);
    await user.click(
      await screen.findByRole("button", { name: "Void" }),
    );
    await chooseCorrectionReason(user, "Wrong item");
    await user.click(screen.getByRole("button", { name: "Apply" }));

    await waitFor(() => {
      expect(screen.getAllByText("Uncharged")).toHaveLength(2);
    });
    expect(screen.getByText(/\$0\.00/)).toBeInTheDocument();
  });

  it("shows the bill with payments, outstanding balance, and uncharged void lines without reasons", async () => {
    await renderPage();

    expect(
      await screen.findByText(/Outstanding balance/),
    ).toBeInTheDocument();
    expect(screen.getByText(/\$7\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Card/)).toBeInTheDocument();
    expect(screen.getByText(/\$5\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Tip \$1\.00/)).toBeInTheDocument();
    expect(screen.getByText("Void")).toBeInTheDocument();
    expect(screen.getByText(/Uncharged/)).toBeInTheDocument();
    // Billing reasons are staff records the bill view never renders.
    expect(screen.queryByText(/secret reason note/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Wrong item/)).not.toBeInTheDocument();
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
