/**
 * Service → POS tab workspace — draft builder, edit/remove, and batch send
 * against the mocked HTTP boundary.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithI18n } from "@/test/i18nTestUtils";
import BusinessPosTabPage from "../BusinessPosTabPage";

const { mockGet, mockPost, mockPut, mockPatch, mockDelete } = vi.hoisted(
  () => ({
    mockGet: vi.fn(),
    mockPost: vi.fn(),
    mockPut: vi.fn(),
    mockPatch: vi.fn(),
    mockDelete: vi.fn(),
  }),
);

vi.mock("@/services/http", () => ({
  http: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    put: (...args: unknown[]) => mockPut(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

const authState = vi.hoisted(() => ({ currentUserId: "u1" }));

vi.mock("@/auth/store/AuthContext", () => ({
  useAuth: () => ({
    state: {
      status: "authenticated",
      user: {
        id: authState.currentUserId,
        email: "u@test.local",
        type: "user",
        role: "Customer",
      },
      error: null,
    },
  }),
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
  responsibleByUserId: { _id: "u1" },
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

const billDocument = {
  copyKind: "reprint",
  billNumber: 12,
  issuedAt: "2026-01-01T17:30:00.000Z",
  workDay: "2026-01-01",
  timezone: "America/New_York",
  currency: "USD",
  venue: {
    tradeName: "Test Restaurant",
    address: {
      country: "USA",
      state: "CA",
      city: "Los Angeles",
      street: "Main St",
      buildingNumber: "123",
      postCode: "90001",
    },
  },
  company: { legalName: "Test Restaurant LLC", taxNumber: "TAX-416" },
  salesPoint: { name: "Table 1", type: "table" },
  batches: [{ identificationCode: "A-1" }],
  lines: [
    {
      orderId: "o-1",
      mainGoodName: "Burger",
      addOnNames: ["Fries"],
      grossAmount: 13,
      netAmount: 12,
      billingStatus: "Open",
      uncharged: false,
      promotionName: "Lunch deal",
    },
    {
      orderId: "o-2",
      mainGoodName: "Cheese",
      addOnNames: [],
      grossAmount: 1.5,
      netAmount: 1.5,
      billingStatus: "Void",
      uncharged: true,
    },
  ],
  taxBreakdown: [
    { category: "Food", ratePercent: 10, taxableAmount: 12, taxAmount: 1.09 },
  ],
  totalOwed: 12,
  totalSettled: 5,
  outstandingBalance: 7,
  payments: [
    {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 5,
      tipAmount: 1,
    },
  ],
};

const receiptDocument = {
  copyKind: "reprint",
  receiptNumber: 1,
  billNumber: 12,
  issuedAt: "2026-01-01T18:00:00.000Z",
  workDay: "2026-01-01",
  timezone: "America/New_York",
  currency: "USD",
  venue: {
    tradeName: "Test Restaurant",
    address: {
      country: "USA",
      state: "CA",
      city: "Los Angeles",
      street: "Main St",
      buildingNumber: "123",
      postCode: "90001",
    },
  },
  company: { legalName: "Test Restaurant LLC", taxNumber: "TAX-416" },
  salesPoint: { name: "Table 1", type: "table" },
  batches: [{ identificationCode: "A-1" }],
  lines: [
    {
      orderId: "o-1",
      mainGoodName: "Burger",
      addOnNames: ["Fries"],
      grossAmount: 13,
      netAmount: 12,
      billingStatus: "Paid",
      uncharged: false,
      promotionName: "Lunch deal",
      allergens: ["Gluten", "Milk"],
    },
    {
      orderId: "o-2",
      mainGoodName: "Salad",
      addOnNames: [],
      grossAmount: 1.5,
      netAmount: 1.5,
      billingStatus: "Invitation",
      uncharged: true,
      allergens: [],
    },
  ],
  taxBreakdown: [
    { category: "Food", ratePercent: 10, taxableAmount: 12, taxAmount: 1.09 },
    { category: "Tip", ratePercent: 10, taxableAmount: 1, taxAmount: 0.09 },
  ],
  reviewQr: {
    token: "a".repeat(64),
    url: `https://app.example.com/review/${"a".repeat(64)}`,
    qrDataUrl: "data:image/png;base64,review-qr",
  },
  totalOwed: 12,
  totalSettled: 12,
  outstandingBalance: 0,
  payments: [
    {
      paymentMethodType: "Card",
      methodBranch: "Visa",
      amount: 12,
      tipAmount: 1,
      tenderedAmount: 15,
      changeAmount: 2,
      keptAmount: 0,
    },
  ],
};

/** Another open staff tab (si2, Table 2) the workspace can pull orders from. */
const sourceDraftOrder = {
  _id: "o-source-draft",
  orderStatus: "Draft",
  billingStatus: "Open",
  businessGoodId: { _id: "g1", name: "Burger", sellingPrice: 12 },
  addOns: [],
  comments: "Source draft",
  orderGrossPrice: 12,
  orderNetPrice: 12,
  orderCostPrice: 0,
};

const sourceSentOrder = {
  _id: "o-source-sent",
  orderStatus: "Sent",
  billingStatus: "Open",
  batchId: "batch-2",
  businessGoodId: { _id: "g1", name: "Burger", sellingPrice: 12 },
  addOns: [],
  orderGrossPrice: 12,
  orderNetPrice: 12,
  orderCostPrice: 0,
};

const sourcePaidOrder = {
  ...sourceSentOrder,
  _id: "o-source-paid",
  billingStatus: "Paid",
  batchId: "batch-3",
};

const sourcePaidDraftOrder = {
  _id: "o-source-paid-draft",
  orderStatus: "Draft",
  billingStatus: "Paid",
  businessGoodId: { _id: "g1", name: "Burger", sellingPrice: 12 },
  addOns: [{ _id: "g-cheese", name: "Cheese", sellingPrice: 1.5 }],
  orderGrossPrice: 13.5,
  orderNetPrice: 13.5,
  orderCostPrice: 0,
};

const sourceTab = {
  _id: "si2",
  dailyReferenceNumber: 8,
  salesInstanceStatus: "Occupied",
  guests: 3,
  responsibleByUserId: { _id: "u1" },
  salesPointId: { salesPointName: "Table 2" },
  batches: [
    { identificationCode: "B-2", orders: [sourceSentOrder] },
    { identificationCode: "B-3", orders: [sourcePaidOrder] },
  ],
  payments: [],
  outstandingBalance: 12,
};

const posPointsFixture = [
  {
    id: "sp1",
    salesPointName: "Table 1",
    salesPointType: "Served",
    selfOrdering: false,
    available: false,
    openTab: {
      salesInstanceId: "si1",
      responsibleByUserId: "u1",
      responsibleEmployeeName: "Ana",
    },
  },
  {
    id: "sp2",
    salesPointName: "Table 2",
    salesPointType: "Served",
    selfOrdering: false,
    available: false,
    openTab: {
      salesInstanceId: "si2",
      responsibleByUserId: "u1",
      responsibleEmployeeName: "Ana",
    },
  },
];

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
let posPoints: unknown[] = [];
let sourceTabData: unknown = null;
let sourceOrdersData: unknown[] = [];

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

interface MockTabOverride {
  tabData?: unknown;
  ordersData?: unknown;
  billData?: unknown;
  receiptData?: unknown;
}

function mockWorkspaceGets(
  overrides: {
    tabData?: unknown;
    ordersData?: unknown;
    promotionsFail?: boolean;
    billData?: unknown;
    receiptData?: unknown;
    currencyTrade?: string;
    timezone?: string;
    tabs?: Record<string, MockTabOverride>;
  } = {},
) {
  mockGet.mockImplementation((url: string) => {
    const tabMatch =
      /^\/api\/v1\/salesInstances\/([^/]+)(?:\/(bill|receipt))?$/.exec(url);
    if (tabMatch && overrides.tabs?.[tabMatch[1]]) {
      const entry = overrides.tabs[tabMatch[1]];
      if (!tabMatch[2]) return Promise.resolve({ data: entry.tabData });
      if (tabMatch[2] === "bill" && entry.billData !== undefined) {
        return Promise.resolve({ data: entry.billData });
      }
      if (tabMatch[2] === "receipt" && entry.receiptData !== undefined) {
        return Promise.resolve({ data: entry.receiptData });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }
    const ordersMatch = /^\/api\/v1\/orders\/salesInstance\/([^/]+)$/.exec(url);
    if (ordersMatch && overrides.tabs?.[ordersMatch[1]]) {
      return Promise.resolve({
        data: overrides.tabs[ordersMatch[1]].ordersData ?? [],
      });
    }
    if (url === "/api/v1/salesInstances/si1") {
      return Promise.resolve({ data: overrides.tabData ?? tab });
    }
    if (url === "/api/v1/salesInstances/si1/bill") {
      if (overrides.billData !== undefined) {
        return Promise.resolve({ data: overrides.billData });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    }
    if (url === "/api/v1/salesInstances/si1/receipt") {
      if (overrides.receiptData !== undefined) {
        return Promise.resolve({ data: overrides.receiptData });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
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
      if (overrides.promotionsFail) {
        return Promise.reject(serverError(500, "boom"));
      }
      return Promise.resolve({ data: promotions });
    }
    if (url === "/api/v1/business/b1/profile") {
      return Promise.resolve({
        data: {
          timezone: overrides.timezone ?? "UTC",
          currencyTrade: overrides.currencyTrade ?? "USD",
        },
      });
    }
    if (url === "/api/v1/business/b1/access") {
      return Promise.resolve({ data: accessSnapshot() });
    }
    if (url === "/api/v1/business/b1/sales-points/pos") {
      return Promise.resolve({ data: posPoints });
    }
    if (url === "/api/v1/salesInstances/si2") {
      return Promise.resolve({ data: sourceTabData });
    }
    if (url === "/api/v1/orders/salesInstance/si2") {
      return Promise.resolve({ data: sourceOrdersData });
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}

/** An Axios-shaped server failure rejection, as the services map it. */
function serverError(
  status: number,
  detail: string,
  type: string = `https://api.example/${status}`,
) {
  return Object.assign(new Error(`server ${status}`), {
    isAxiosError: true,
    response: {
      status,
      data: { type, detail },
    },
  });
}

/** A successful POST /payments payload; tests override the tender outcome. */
function paymentResult(overrides: Record<string, unknown> = {}) {
  return {
    payment: { _id: "p1" },
    tenderedAmount: 0,
    changeAmount: 0,
    keptAmount: 0,
    totalNetOwed: 12,
    totalSettled: 12,
    outstandingBalance: 0,
    salesInstanceClosed: true,
    ...overrides,
  };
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

function paymentIdempotencyKeys(): unknown[] {
  return idempotencyKeysFor("/api/v1/payments");
}

function batchIdempotencyKeys(): unknown[] {
  return idempotencyKeysFor("/api/v1/batches");
}

function keyedWriteConfig() {
  return expect.objectContaining({
    headers: expect.objectContaining({
      "Idempotency-Key": expect.any(String),
    }),
  });
}

/**
 * Sequential part-payments against `baseTab` (which carries the initial
 * outstanding balance): each POST /payments records the amount, swaps the
 * tab read to the settled-so-far bill, and resolves its tender outcome for
 * the running settled total.
 */
function mockSequentialPayments(
  baseTab: Record<string, unknown> & { outstandingBalance: number },
  idPrefix: string,
) {
  const initialOutstanding = baseTab.outstandingBalance;
  const paymentAmounts: number[] = [];
  mockPost.mockImplementation((url: string, body?: { amount?: number }) => {
    if (url !== "/api/v1/payments") {
      return Promise.resolve({ data: draftOrder });
    }
    paymentAmounts.push(body?.amount ?? 0);
    const settled = paymentAmounts.reduce((sum, amount) => sum + amount, 0);
    mockWorkspaceGets({
      tabData: {
        ...baseTab,
        payments: paymentAmounts.map((amount, index) => ({
          _id: `${idPrefix}-${index}`,
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          amount,
        })),
        outstandingBalance: initialOutstanding - settled,
        totalSettled: settled,
      },
    });
    return Promise.resolve({
      data: paymentResult({
        payment: { _id: `${idPrefix}-${paymentAmounts.length}` },
        tenderedAmount: body?.amount ?? 0,
        totalNetOwed: initialOutstanding,
        totalSettled: settled,
        outstandingBalance: initialOutstanding - settled,
        salesInstanceClosed: settled >= initialOutstanding,
      }),
    });
  });
  return paymentAmounts;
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

function TestNavigator() {
  const navigate = useNavigate();
  return (
    <div>
      <button
        type="button"
        onClick={() => navigate("/business/b1/pos/si2")}
      >
        Navigate to si2
      </button>
      <button
        type="button"
        onClick={() => navigate("/business/b1/pos/si1")}
      >
        Navigate to si1
      </button>
    </div>
  );
}

function renderPage(language?: "en" | "es", navigable = false) {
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
        {navigable ? <TestNavigator /> : null}
      </MemoryRouter>
    </QueryClientProvider>,
    { language },
  );
}

describe("BusinessPosTabPage", () => {
  beforeEach(() => {
    authState.currentUserId = "u1";
    promotions = [];
    accessLayer = "employee";
    posPoints = [];
    sourceTabData = null;
    sourceOrdersData = [];
    mockGet.mockReset();
    mockPost.mockReset();
    mockPut.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
    mockPost.mockResolvedValue({ data: draftOrder });
    mockPut.mockResolvedValue({ data: { salesInstanceId: "si1" } });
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
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/batches",
        { orderIds: ["o-draft-1"] },
        keyedWriteConfig(),
      );
    });
    expect(
      await screen.findByText(/Batch B-9 sent\. Total \$13\.50/),
    ).toBeInTheDocument();
  });

  it("reuses one Idempotency-Key when a failed Send attempt is retried", async () => {
    const user = userEvent.setup();
    let batchCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/batches") {
        batchCalls += 1;
        if (batchCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: {
            batch: { identificationCode: "B-9" },
            orders: [{ _id: "o-draft-1", orderNetPrice: 13.5 }],
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByLabelText("Select draft Burger"),
    );
    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );
    await waitFor(() => {
      expect(batchCalls).toBe(1);
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );
    expect(
      await screen.findByText(/Batch B-9 sent\. Total \$13\.50/),
    ).toBeInTheDocument();

    const keys = batchIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("keeps the same Idempotency-Key after an ambiguous gateway failure", async () => {
    const user = userEvent.setup();
    let batchCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/batches") {
        batchCalls += 1;
        if (batchCalls === 1) {
          return Promise.reject(serverError(503, "gateway timeout"));
        }
        return Promise.resolve({
          data: {
            batch: { identificationCode: "B-9" },
            orders: [{ _id: "o-draft-1", orderNetPrice: 13.5 }],
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByLabelText("Select draft Burger"),
    );
    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );
    await waitFor(() => {
      expect(batchCalls).toBe(1);
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );
    expect(
      await screen.findByText(/Batch B-9 sent\. Total \$13\.50/),
    ).toBeInTheDocument();

    const keys = batchIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("mints a new Idempotency-Key for a new Send after a completed one", async () => {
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
    expect(
      await screen.findByText(/Batch B-9 sent\. Total \$13\.50/),
    ).toBeInTheDocument();

    await user.click(
      await screen.findByLabelText("Select draft Burger"),
    );
    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );
    await waitFor(() => {
      expect(batchIdempotencyKeys()).toHaveLength(2);
    });

    const keys = batchIdempotencyKeys();
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toEqual(expect.any(String));
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("blocks sending but allows editing a draft whose good became unavailable", async () => {
    const user = userEvent.setup();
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
    // Sending stays blocked (no select checkbox)…
    expect(
      screen.queryByRole("checkbox", { name: "Select draft Truffle pasta" }),
    ).not.toBeInTheDocument();
    // …but editing is offered so the 86'd good can be swapped in place.
    const editButtons = await screen.findAllByRole("button", {
      name: "Edit draft",
    });
    expect(editButtons).toHaveLength(2);
    await user.click(editButtons[1]);
    expect(
      await screen.findByText(
        "The selected good is no longer available; choose an available good to continue.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save draft" }),
    ).toBeDisabled();
  });

  it("blocks adding a draft when promotions fail to load", async () => {
    mockWorkspaceGets({ promotionsFail: true });
    await renderPage();

    expect(
      await screen.findByText(/Promotions could not be loaded/),
    ).toBeInTheDocument();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByLabelText("Main good"), "g1");
    expect(
      screen.getByRole("button", { name: "Add draft" }),
    ).toBeDisabled();
  });

  it("uses Spanish copy for the workspace chrome", async () => {
    const user = userEvent.setup();
    await renderPage("es");

    expect(await screen.findByText("Lote A-1")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Añadir borrador" }),
    ).toBeDisabled();
    expect(screen.getByText("Cuenta")).toBeInTheDocument();
    expect(screen.getByText("Saldo pendiente")).toBeInTheDocument();
    expect(screen.getByText("Tarjeta · Visa")).toBeInTheDocument();
    expect(screen.getByText("Anulado")).toBeInTheDocument();
    // The pay screen renders in Spanish too, interpolated labels included.
    expect(screen.getByText("Pagar")).toBeInTheDocument();
    await user.selectOptions(
      screen.getByLabelText("Reparto del pago"),
      "equal",
    );
    expect(screen.getByText("Parte 1")).toBeInTheDocument();
    expect(screen.getByText("Parte 2")).toBeInTheDocument();
    expect(screen.getByLabelText("Método de pago")).toBeInTheDocument();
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
    const failure = serverError(403, "denied");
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
    const failure = serverError(
      409,
      "Reopen the work day before changing this bill",
    );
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

  it("shows the customer bill document once requested with number, reprint marker, and required content, keeping the internal summary", async () => {
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: billDocument,
    });
    await renderPage();

    expect(await screen.findByText("Customer bill")).toBeInTheDocument();
    expect(screen.getByText("Bill 12")).toBeInTheDocument();
    expect(screen.getByText("Reprint")).toBeInTheDocument();
    expect(screen.getByText("Test Restaurant")).toBeInTheDocument();
    expect(screen.getByText(/Main St 123/)).toBeInTheDocument();
    expect(
      screen.getByText("Legal name: Test Restaurant LLC"),
    ).toBeInTheDocument();
    expect(screen.getByText("Tax number: TAX-416")).toBeInTheDocument();
    expect(screen.getByText(/Issued:/)).toBeInTheDocument();
    expect(screen.getByText(/Work day:/)).toBeInTheDocument();
    expect(
      screen.getByText("Sales point: Table 1 (Table)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Batch codes: A-1")).toBeInTheDocument();
    expect(screen.getByText("Items")).toBeInTheDocument();
    expect(screen.getAllByText("Burger").length).toBeGreaterThan(0);
    expect(screen.getByText("Add-ons: Fries")).toBeInTheDocument();
    expect(screen.getByText("Promotion: Lunch deal")).toBeInTheDocument();
    expect(screen.getByText("Tax breakdown")).toBeInTheDocument();
    expect(screen.getByText("Food")).toBeInTheDocument();
    expect(screen.getAllByText("$1.09").length).toBeGreaterThan(0);
    expect(screen.getByText("Total owed")).toBeInTheDocument();
    expect(screen.getByText("Total settled")).toBeInTheDocument();
    expect(screen.getAllByText("Outstanding balance")).toHaveLength(2);
    expect(screen.getAllByText("Card · Visa").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Tip $1.00").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("region", { name: "Review us" }),
    ).not.toBeInTheDocument();

    // The internal bill summary stays as the workspace for corrections.
    expect(screen.getByText("Bill")).toBeInTheDocument();
    expect(screen.getByText("Batch A-1")).toBeInTheDocument();
  });

  it("shows the original customer bill returned by the first request without a reprint marker", async () => {
    const user = userEvent.setup();
    let liveTab: typeof tab & { billNumber?: number } = {
      ...tab,
      responsibleByUserId: { _id: "someone-else" },
      payments: [],
      outstandingBalance: 12,
    };
    mockWorkspaceGets({ tabData: liveTab });
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/requestBill") {
        liveTab = {
          ...liveTab,
          salesInstanceStatus: "Bill",
          billNumber: 12,
        };
        mockWorkspaceGets({ tabData: liveTab });
        return Promise.resolve({
          data: {
            salesInstanceId: "si1",
            salesInstanceStatus: "Bill",
            bill: {
              ...billDocument,
              copyKind: "original",
              payments: [],
              totalSettled: 0,
              outstandingBalance: 12,
            },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Request bill" }),
    );

    expect(await screen.findByText("Customer bill")).toBeInTheDocument();
    expect(screen.getByText("Bill 12")).toBeInTheDocument();
    expect(screen.queryByText("Reprint")).not.toBeInTheDocument();
  });

  it("shows the frozen receipt on a closed tab marked as a reprint in English and Spanish", async () => {
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    const { unmount } = await renderPage();

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    expect(screen.getByText("Receipt 1")).toBeInTheDocument();
    expect(screen.getByText("Bill 12")).toBeInTheDocument();
    expect(screen.getByText("Reprint")).toBeInTheDocument();
    expect(screen.getByText("Allergens: Gluten, Milk")).toBeInTheDocument();
    expect(screen.getByText("No declared allergens")).toBeInTheDocument();
    expect(screen.getByText("Tendered $15.00")).toBeInTheDocument();
    expect(screen.getByText("Change $2.00")).toBeInTheDocument();
    expect(screen.getAllByText("Tip $1.00").length).toBeGreaterThan(0);
    const reviewBlock = screen.getByRole("region", { name: "Review us" });
    expect(reviewBlock).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Review us QR code" }),
    ).toHaveAttribute("src", receiptDocument.reviewQr.qrDataUrl);
    unmount();

    await renderPage("es");
    expect(await screen.findByText("Recibo del cliente")).toBeInTheDocument();
    expect(screen.getByText("Recibo 1")).toBeInTheDocument();
    expect(screen.getByText("Cuenta 12")).toBeInTheDocument();
    expect(screen.getByText("Reimpresión")).toBeInTheDocument();
    expect(screen.getByText("Alérgenos: Gluten, Milk")).toBeInTheDocument();
    expect(screen.getByText("Sin alérgenos declarados")).toBeInTheDocument();
    expect(screen.getByText(/Entregado/)).toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "Valóranos" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Código QR para valorarnos" }),
    ).toHaveAttribute("src", receiptDocument.reviewQr.qrDataUrl);
  });

  it("shows the supersedes marker on replacement bill and receipt documents in English and Spanish", async () => {
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: { ...billDocument, supersedesNumber: 11 },
    });
    const billEnglish = await renderPage();
    expect(await screen.findByText("Supersedes 11")).toBeInTheDocument();
    billEnglish.unmount();

    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Closed", receiptNumber: 2 },
      receiptData: {
        ...receiptDocument,
        receiptNumber: 2,
        supersedesNumber: 1,
      },
    });
    const receiptSpanish = await renderPage("es");
    expect(await screen.findByText("Sustituye a 1")).toBeInTheDocument();
    receiptSpanish.unmount();

    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: { ...billDocument, supersedesNumber: 11 },
    });
    const billSpanish = await renderPage("es");
    expect(await screen.findByText("Sustituye a 11")).toBeInTheDocument();
    billSpanish.unmount();
  });

  it("shows the original receipt returned by a closing payment without a reprint mark", async () => {
    const user = userEvent.setup();
    const openTab = {
      ...tab,
      payments: [],
      totalNetOwed: 12,
      totalSettled: 0,
      outstandingBalance: 12,
    };
    mockWorkspaceGets({ tabData: openTab });
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        return Promise.resolve({
          data: paymentResult({
            receipt: { ...receiptDocument, copyKind: "original" },
          }),
        });
      }
      return Promise.resolve({ data: {} });
    });
    await renderPage();

    await user.type(await screen.findByLabelText("Amount"), "12");
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    expect(screen.getByText("Receipt 1")).toBeInTheDocument();
    expect(screen.queryByText("Reprint")).not.toBeInTheDocument();
    expect(screen.getByText("Allergens: Gluten, Milk")).toBeInTheDocument();
  });

  it("shows the original receipt returned by a zero-owed close", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({ tabData: zeroOwedTab, ordersData: [sentOrder] });
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/salesInstances/si1/closeZeroOwedBill"
        ? Promise.resolve({
            data: {
              salesInstanceStatus: "Closed",
              receipt: { ...receiptDocument, copyKind: "original" },
            },
          })
        : Promise.resolve({ data: {} }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Close tab (nothing owed)" }),
    );

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    expect(screen.getByText("Receipt 1")).toBeInTheDocument();
    expect(screen.queryByText("Reprint")).not.toBeInTheDocument();
  });

  it("does not leak an original receipt across tab navigation and reads a reprint on return", async () => {
    const user = userEvent.setup();
    const closedTab1 = {
      ...tab,
      salesInstanceStatus: "Closed",
      receiptNumber: 1,
      payments: [],
      totalNetOwed: 12,
      totalSettled: 12,
      outstandingBalance: 0,
    };
    const tabs: Record<string, MockTabOverride> = {
      si1: {
        tabData: {
          ...tab,
          payments: [],
          totalNetOwed: 12,
          totalSettled: 0,
          outstandingBalance: 12,
        },
        ordersData: [sentOrder],
        receiptData: { ...receiptDocument, copyKind: "reprint" },
      },
      si2: {
        tabData: { ...closedTab1, receiptNumber: 2, billNumber: 2 },
        ordersData: [sentOrder],
        receiptData: {
          ...receiptDocument,
          copyKind: "reprint",
          receiptNumber: 2,
          billNumber: 2,
        },
      },
    };
    mockWorkspaceGets({ tabs });
    mockPost.mockImplementation((url: string) => {
      if (url !== "/api/v1/payments") {
        return Promise.resolve({ data: {} });
      }
      tabs.si1.tabData = closedTab1;
      tabs.si1.receiptData = { ...receiptDocument, copyKind: "reprint" };
      return Promise.resolve({
        data: paymentResult({
          receipt: { ...receiptDocument, copyKind: "original" },
        }),
      });
    });
    await renderPage(undefined, true);

    await user.type(await screen.findByLabelText("Amount"), "12");
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    expect(await screen.findByText("Receipt 1")).toBeInTheDocument();
    expect(screen.queryByText("Reprint")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Navigate to si2" }));
    expect(await screen.findByText("Receipt 2")).toBeInTheDocument();
    expect(screen.getByText("Reprint")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Navigate to si1" }));
    expect(await screen.findByText("Receipt 1")).toBeInTheDocument();
    expect(await screen.findByText("Reprint")).toBeInTheDocument();
  });

  it("renders the customer bill labels in Spanish", async () => {
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: billDocument,
    });
    await renderPage("es");

    expect(await screen.findByText("Cuenta del cliente")).toBeInTheDocument();
    expect(screen.getByText("Cuenta 12")).toBeInTheDocument();
    expect(screen.getByText("Reimpresión")).toBeInTheDocument();
    expect(
      screen.getByText("Punto de venta: Table 1 (Mesa)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Razón social: Test Restaurant LLC"),
    ).toBeInTheDocument();
    expect(screen.getByText("NIF: TAX-416")).toBeInTheDocument();
    expect(screen.getByText("Artículos")).toBeInTheDocument();
    expect(screen.getByText("Desglose de impuestos")).toBeInTheDocument();
    expect(screen.getByText("Total adeudado")).toBeInTheDocument();
  });

  it("shows the bill with payments, outstanding balance, and uncharged void lines without reasons", async () => {
    await renderPage();

    expect(
      await screen.findByText(/Outstanding balance/),
    ).toBeInTheDocument();
    expect(screen.getByText(/\$7\.00/)).toBeInTheDocument();
    expect(screen.getByText("Card · Visa")).toBeInTheDocument();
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
    const failure = serverError(400, "nope");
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

  it("lets any employee request the bill, shows Bill status, and keeps the builder available", async () => {
    const user = userEvent.setup();
    // The signed-in employee is not the tab's responsible employee.
    let liveTab = {
      ...tab,
      responsibleByUserId: { _id: "someone-else" },
      payments: [],
      outstandingBalance: 12,
    };
    mockWorkspaceGets({ tabData: liveTab });
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/requestBill") {
        liveTab = { ...liveTab, salesInstanceStatus: "Bill" };
        mockWorkspaceGets({ tabData: liveTab });
        return Promise.resolve({ data: { salesInstanceStatus: "Bill" } });
      }
      if (url === "/api/v1/batches") {
        return Promise.resolve({
          data: {
            batch: { identificationCode: "B-9" },
            orders: [{ _id: "o-draft-1", orderNetPrice: 13.5 }],
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Request bill" }),
    );

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/salesInstances/si1/requestBill",
        {},
        keyedWriteConfig(),
      );
    });
    expect(await screen.findByText(/Bill requested/)).toBeInTheDocument();
    // Orders can still be built and sent while the tab is in Bill.
    expect(screen.getByLabelText("Main good")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Request bill" }),
    ).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Main good"), "g1");
    await user.click(screen.getByLabelText("Rare"));
    await user.click(screen.getByRole("button", { name: "Add draft" }));
    await user.click(
      await screen.findByLabelText("Select draft Burger"),
    );
    await user.click(
      screen.getByRole("button", { name: "Send selected drafts" }),
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/batches",
        { orderIds: ["o-draft-1"] },
        keyedWriteConfig(),
      );
    });
    expect(
      await screen.findByText(/Batch B-9 sent\. Total \$13\.50/),
    ).toBeInTheDocument();
  });

  it("records a cash payment with tendered amount and shows the change, offering no tip line", async () => {
    const user = userEvent.setup();
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        return Promise.resolve({
          data: paymentResult({
            payment: { _id: "p2" },
            tenderedAmount: 10,
            changeAmount: 3,
          }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    const amount = await screen.findByLabelText("Amount");
    await user.clear(amount);
    await user.type(amount, "7");
    // Cash never offers a tip line.
    expect(screen.queryByLabelText("Tip")).not.toBeInTheDocument();
    expect(screen.queryByText("No tip")).not.toBeInTheDocument();

    await user.type(screen.getByLabelText("Tendered amount"), "10");
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        {
          salesInstanceId: "si1",
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          amount: 7,
          tenderedAmount: 10,
          surplusDisposition: "change",
        },
        keyedWriteConfig(),
      );
    });
    expect(await screen.findByText("Change $3.00")).toBeInTheDocument();
    expect(screen.getByText(/tab is closed/)).toBeInTheDocument();
  });

  it("reuses one Idempotency-Key when a failed Pay attempt is retried", async () => {
    const user = userEvent.setup();
    let paymentCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        paymentCalls += 1;
        if (paymentCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: paymentResult({ payment: { _id: "p-retry" } }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    const record = await screen.findByRole("button", {
      name: "Record payment",
    });
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(1));
    await waitFor(() => expect(record).toBeEnabled());
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(2));
    expect(await screen.findByText(/tab is closed/)).toBeInTheDocument();

    const keys = paymentIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("mints a new Idempotency-Key when a corrected payload follows a failed Pay", async () => {
    const user = userEvent.setup();
    let paymentCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        paymentCalls += 1;
        if (paymentCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: paymentResult({
            payment: { _id: "p-corrected" },
            totalSettled: 3,
            outstandingBalance: 4,
            salesInstanceClosed: false,
          }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    const record = await screen.findByRole("button", {
      name: "Record payment",
    });
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(1));
    await waitFor(() => expect(record).toBeEnabled());
    const amount = screen.getByLabelText("Amount");
    await user.clear(amount);
    await user.type(amount, "3");
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(2));

    const keys = paymentIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toEqual(expect.any(String));
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("mints a new Idempotency-Key for a new Pay after a completed decline", async () => {
    const user = userEvent.setup();
    let paymentCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        paymentCalls += 1;
        if (paymentCalls === 1) {
          return Promise.reject(
            serverError(
              403,
              "Only the tab's responsible employee can close this tab with a payment.",
            ),
          );
        }
        return Promise.resolve({
          data: paymentResult({ payment: { _id: "p-after-decline" } }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    const record = await screen.findByRole("button", {
      name: "Record payment",
    });
    await user.click(record);
    expect(
      await screen.findByText(
        /Closing a tab is for its responsible employee only/,
      ),
    ).toBeInTheDocument();
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(2));

    const keys = paymentIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toEqual(expect.any(String));
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("keeps the same Idempotency-Key after an in-flight duplicate conflict", async () => {
    const user = userEvent.setup();
    let paymentCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        paymentCalls += 1;
        if (paymentCalls === 1) {
          return Promise.reject(
            serverError(
              409,
              "Another attempt is running",
              "https://restaurant-pos.app/errors/idempotency-in-progress",
            ),
          );
        }
        return Promise.resolve({
          data: paymentResult({ payment: { _id: "p-in-flight-retry" } }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    const record = await screen.findByRole("button", {
      name: "Record payment",
    });
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(1));
    await waitFor(() => expect(record).toBeEnabled());
    await user.click(record);
    await waitFor(() => expect(paymentCalls).toBe(2));

    const keys = paymentIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("records a card payment by branch with a percentage tip", async () => {
    const user = userEvent.setup();
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        return Promise.resolve({
          data: paymentResult({
            payment: { _id: "p3", tipAmount: 0.7 },
            tenderedAmount: 7.7,
          }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Payment method"),
      "Card",
    );
    await user.selectOptions(screen.getByLabelText("Card type"), "Mastercard");
    await user.selectOptions(screen.getByLabelText("Tip"), "percentage");
    await user.type(screen.getByLabelText("Tip percentage"), "10");
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        {
          salesInstanceId: "si1",
          paymentMethodType: "Card",
          methodBranch: "Mastercard",
          amount: 7,
          tipPercentage: 10,
        },
        keyedWriteConfig(),
      );
    });
    expect(await screen.findByText(/tab is closed/)).toBeInTheDocument();
  });

  it("records a card payment with a fixed tip and a tendered surplus recorded as tip", async () => {
    const user = userEvent.setup();
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/payments") {
        return Promise.resolve({
          data: paymentResult({
            payment: { _id: "p5", tipAmount: 3 },
            tenderedAmount: 10,
          }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Payment method"),
      "Card",
    );
    await user.selectOptions(screen.getByLabelText("Tip"), "fixed");
    await user.type(screen.getByLabelText("Tip amount"), "1.5");
    await user.type(screen.getByLabelText("Tendered amount"), "10");
    await user.selectOptions(
      screen.getByLabelText("Surplus from tendered amount"),
      "tip",
    );
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        {
          salesInstanceId: "si1",
          paymentMethodType: "Card",
          methodBranch: "Visa",
          amount: 7,
          tipAmount: 1.5,
          tenderedAmount: 10,
          surplusDisposition: "tip",
        },
        keyedWriteConfig(),
      );
    });
    // The recorded tip (explicit 1.5 + 1.5 surplus-as-tip) is confirmed.
    expect(await screen.findByText("Tip $3.00")).toBeInTheDocument();
  });

  it("surfaces the backend refusal on a non-responsible closing attempt while partial payments work", async () => {
    const user = userEvent.setup();
    const forbidden = serverError(
      403,
      "Only the tab's responsible employee can close this tab with a payment.",
    );
    mockWorkspaceGets({
      tabData: { ...tab, responsibleByUserId: { _id: "someone-else" } },
    });
    mockPost.mockImplementation((url: string, body?: { amount?: number }) => {
      if (url === "/api/v1/payments") {
        // The server refuses only the covering (closing) payment.
        if ((body?.amount ?? 0) >= 7) return Promise.reject(forbidden);
        return Promise.resolve({
          data: paymentResult({
            payment: { _id: "p4" },
            tenderedAmount: 3,
            totalSettled: 8,
            outstandingBalance: 4,
            salesInstanceClosed: false,
          }),
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    const record = await screen.findByRole("button", {
      name: "Record payment",
    });
    // The full outstanding amount would close the tab: the hint sets the
    // expectation, and the attempt itself is refused by the backend.
    expect(
      screen.getByText("Only the responsible employee can close this tab."),
    ).toBeInTheDocument();
    expect(record).toBeEnabled();
    await user.click(record);
    expect(
      await screen.findByText(/Closing a tab is for its responsible employee only/),
    ).toBeInTheDocument();

    const amount = screen.getByLabelText("Amount");
    await user.clear(amount);
    await user.type(amount, "3");
    await user.click(record);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        expect.objectContaining({ amount: 3 }),
        keyedWriteConfig(),
      );
    });
    expect(
      await screen.findByText(/\$4\.00 still outstanding/),
    ).toBeInTheDocument();
  });

  it("surfaces the backend refusal when a closing payment is refused", async () => {
    const user = userEvent.setup();
    const failure = serverError(
      403,
      "Only the tab's responsible employee can close this tab with a payment.",
    );
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/payments"
        ? Promise.reject(failure)
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Record payment" }),
    );

    expect(
      await screen.findByText(/Closing a tab is for its responsible employee only/),
    ).toBeInTheDocument();
  });

  it("settles an equal split part by part, defaulting the share count to the guest count", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: { ...tab, payments: [], outstandingBalance: 10, totalSettled: 0 },
    });
    const paymentAmounts = mockSequentialPayments(
      { ...tab, payments: [], outstandingBalance: 10, totalSettled: 0 },
      "p-eq",
    );
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Split arrangement"),
      "equal",
    );
    expect(screen.getByLabelText("Number of shares")).toHaveValue(2);
    expect(screen.getByText("Part 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(paymentAmounts).toEqual([5]));

    await user.click(
      await screen.findByRole("button", { name: "Record payment" }),
    );
    await waitFor(() => expect(paymentAmounts).toEqual([5, 5]));
    const keys = paymentIdempotencyKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("validates by-amount parts and auto-fills the final part", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: { ...tab, payments: [], outstandingBalance: 10, totalSettled: 0 },
    });
    const paymentAmounts = mockSequentialPayments(
      { ...tab, payments: [], outstandingBalance: 10, totalSettled: 0 },
      "p-amt",
    );
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Split arrangement"),
      "amount",
    );
    await user.click(screen.getByRole("button", { name: "Add part amount" }));
    const partInput = screen.getByLabelText("Part 1 amount");
    await user.type(partInput, "0");
    expect(await screen.findByText(/Each entered part must be positive/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record payment" })).toBeDisabled();

    await user.clear(partInput);
    await user.type(partInput, "4");
    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(paymentAmounts).toEqual([4]));

    // The final part auto-fills the remaining 6 and closes the tab.
    await user.click(
      await screen.findByRole("button", { name: "Record payment" }),
    );
    await waitFor(() => expect(paymentAmounts).toEqual([4, 6]));
  });

  it("splits by selected lines before the first payment, then falls back to a single part", async () => {
    const user = userEvent.setup();
    const burgerLine = { ...sentOrder, _id: "o-burger", orderNetPrice: 5 };
    const cheeseLine = {
      ...sentOrder,
      _id: "o-cheese",
      businessGoodId: { _id: "g-cheese", name: "Cheese", sellingPrice: 7 },
      orderGrossPrice: 7,
      orderNetPrice: 7,
    };
    const initialTab = {
      ...tab,
      payments: [] as unknown[],
      outstandingBalance: 12,
      totalSettled: 0,
      batches: [{ identificationCode: "A-9", orders: [burgerLine, cheeseLine] }],
    };
    mockWorkspaceGets({ tabData: initialTab });
    const paymentAmounts = mockSequentialPayments(initialTab, "p-line");
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Split arrangement"),
      "lines",
    );
    await user.click(screen.getByLabelText("Select line Burger"));
    expect(await screen.findByText("Part 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(paymentAmounts).toEqual([5]));

    // By-lines is not offered after the first payment; the rest is one part.
    await waitFor(() => {
      expect(
        screen.queryByRole("option", { name: "By selected lines" }),
      ).not.toBeInTheDocument();
    });
    await user.click(
      await screen.findByRole("button", { name: "Record payment" }),
    );
    await waitFor(() => expect(paymentAmounts).toEqual([5, 7]));
  });

  it("does not offer by-lines splitting once a payment is recorded", async () => {
    await renderPage();

    await screen.findByLabelText("Split arrangement");
    expect(
      screen.queryByRole("option", { name: "By selected lines" }),
    ).not.toBeInTheDocument();
  });

  const zeroOwedTab = {
    ...tab,
    salesInstanceStatus: "Bill",
    payments: [] as unknown[],
    outstandingBalance: 0,
    totalSettled: 0,
  };

  it("closes a zero-owed bill with no payment when the responsible employee acts", async () => {
    const user = userEvent.setup();
    let liveTab = { ...zeroOwedTab };
    mockWorkspaceGets({ tabData: liveTab, ordersData: [sentOrder] });
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/closeZeroOwedBill") {
        liveTab = { ...liveTab, salesInstanceStatus: "Closed" };
        mockWorkspaceGets({ tabData: liveTab, ordersData: [sentOrder] });
        return Promise.resolve({ data: { salesInstanceStatus: "Closed" } });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", {
        name: "Close tab (nothing owed)",
      }),
    );

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/salesInstances/si1/closeZeroOwedBill",
        {},
        keyedWriteConfig(),
      );
    });
    expect(
      mockPost.mock.calls.filter(([url]) => url === "/api/v1/payments"),
    ).toHaveLength(0);
    expect(
      await screen.findByText("This tab is closed."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close tab (nothing owed)" }),
    ).not.toBeInTheDocument();
  });

  it("does not offer the zero-owed close while drafts remain", async () => {
    mockWorkspaceGets({
      tabData: zeroOwedTab,
      ordersData: [draftOrder, sentOrder],
    });
    await renderPage();

    expect(
      await screen.findByText("Send or remove drafts before closing."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Close tab (nothing owed)" }),
    ).not.toBeInTheDocument();
  });

  it("surfaces the backend refusal on a zero-owed close attempt by another employee", async () => {
    const user = userEvent.setup();
    const forbidden = serverError(
      403,
      "Only the tab's responsible employee can close this tab.",
    );
    mockWorkspaceGets({
      tabData: { ...zeroOwedTab, responsibleByUserId: { _id: "someone-else" } },
      ordersData: [sentOrder],
    });
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/salesInstances/si1/closeZeroOwedBill"
        ? Promise.reject(forbidden)
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    expect(
      await screen.findByText(
        "Only the responsible employee can close this tab.",
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Close tab (nothing owed)" }),
    );
    expect(
      await screen.findByText(/Closing a tab is for its responsible employee only/),
    ).toBeInTheDocument();
  });

  it("shows the kept surplus when a cash tender surplus is kept", async () => {
    const user = userEvent.setup();
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/payments"
        ? Promise.resolve({
            data: paymentResult({
              payment: { _id: "p6" },
              tenderedAmount: 10,
              keptAmount: 3,
            }),
          })
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    await user.type(await screen.findByLabelText("Tendered amount"), "10");
    await user.selectOptions(
      screen.getByLabelText("Surplus from tendered amount"),
      "keep",
    );
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        expect.objectContaining({
          tenderedAmount: 10,
          surplusDisposition: "keep",
        }),
        keyedWriteConfig(),
      );
    });
    expect(
      await screen.findByText("Surplus kept $3.00"),
    ).toBeInTheDocument();
  });

  it("names the tendered shortfall instead of silently disabling submit", async () => {
    const user = userEvent.setup();
    await renderPage();

    const tendered = await screen.findByLabelText("Tendered amount");
    await user.type(tendered, "5");

    expect(
      await screen.findByText(/Tendered amount must cover/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record payment" })).toBeDisabled();
    expect(tendered).toHaveAccessibleDescription(/must cover/);
  });

  it("accepts a tendered amount that exactly covers a percentage tip at the rounding boundary", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: { ...tab, payments: [], outstandingBalance: 14.5, totalSettled: 0 },
    });
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/payments"
        ? Promise.resolve({
            data: paymentResult({
              payment: { _id: "p7", tipAmount: 2.17 },
              tenderedAmount: 16.67,
            }),
          })
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Payment method"),
      "Card",
    );
    await user.selectOptions(screen.getByLabelText("Tip"), "percentage");
    await user.type(screen.getByLabelText("Tip percentage"), "15");
    await user.type(screen.getByLabelText("Tendered amount"), "16.67");
    // The server rounds 14.50 × 15% to a 2.17 tip, so 16.67 exactly covers
    // amount + tip and must not read as a tendered shortfall.
    expect(screen.queryByText(/must cover/)).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        expect.objectContaining({
          amount: 14.5,
          tipPercentage: 15,
          tenderedAmount: 16.67,
        }),
        keyedWriteConfig(),
      );
    });
    expect(await screen.findByText("Tip $2.17")).toBeInTheDocument();
  });

  it("names an invalid tip instead of silently disabling submit", async () => {
    const user = userEvent.setup();
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Payment method"),
      "Card",
    );
    await user.selectOptions(screen.getByLabelText("Tip"), "fixed");
    await user.type(screen.getByLabelText("Tip amount"), "-1");

    expect(await screen.findByText(/Check the tip/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record payment" })).toBeDisabled();
  });

  it("defaults shares to 1 without a guest count and validates the share count", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: {
        ...tab,
        guests: undefined,
        payments: [],
        outstandingBalance: 10,
        totalSettled: 0,
      },
    });
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Split arrangement"),
      "equal",
    );
    const shares = screen.getByLabelText("Number of shares");
    expect(shares).toHaveValue(1);

    await user.clear(shares);
    await user.type(shares, "0");
    expect(
      await screen.findByText(/Check the number of shares/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Record payment" })).toBeDisabled();
  });

  it("starts a fresh arrangement after a mode switch instead of resurrecting paid parts", async () => {
    const user = userEvent.setup();
    const baseTab = { ...tab, payments: [], outstandingBalance: 10, totalSettled: 0 };
    mockWorkspaceGets({ tabData: baseTab });
    const paymentAmounts = mockSequentialPayments(baseTab, "p-amt");
    await renderPage();

    await user.selectOptions(
      await screen.findByLabelText("Split arrangement"),
      "amount",
    );
    await user.click(screen.getByRole("button", { name: "Add part amount" }));
    await user.type(screen.getByLabelText("Part 1 amount"), "4");
    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(paymentAmounts).toEqual([4]));

    // Switching away and back starts over against the $6 still owed: the
    // paid $4 part is history, not due again, and its receipt clears.
    await user.selectOptions(screen.getByLabelText("Split arrangement"), "single");
    expect(
      screen.queryByText(/\$6\.00 still outstanding/),
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Split arrangement"), "amount");
    expect(screen.queryByLabelText("Part 1 amount")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Amount")).toHaveValue(6);

    await user.click(screen.getByRole("button", { name: "Record payment" }));
    await waitFor(() => expect(paymentAmounts).toEqual([4, 6]));
  });

  it("does not offer by-lines on a legacy tab with Paid lines but no payments", async () => {
    const paidLine = { ...sentOrder, _id: "o-paid", billingStatus: "Paid" };
    mockWorkspaceGets({
      tabData: {
        ...tab,
        payments: [],
        batches: [{ identificationCode: "A-1", orders: [paidLine, sentOrder] }],
      },
    });
    await renderPage();

    await screen.findByLabelText("Split arrangement");
    expect(
      screen.queryByRole("option", { name: "By selected lines" }),
    ).not.toBeInTheDocument();
  });

  it("does not let an out-of-range share count block a single payment", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: {
        ...tab,
        guests: 8,
        payments: [],
        outstandingBalance: 0.05,
        totalSettled: 0,
      },
    });
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/payments"
        ? Promise.resolve({
            data: paymentResult({
              payment: { _id: "p8" },
              tenderedAmount: 0.05,
            }),
          })
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Record payment" }),
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/payments",
        expect.objectContaining({ amount: 0.05 }),
        keyedWriteConfig(),
      );
    });
  });

  it("surfaces a backend refusal when requesting the bill fails", async () => {
    const user = userEvent.setup();
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/salesInstances/si1/requestBill"
        ? Promise.reject(serverError(400, "bad status"))
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Request bill" }),
    );
    expect(
      await screen.findByText(/Could not request the bill/),
    ).toBeInTheDocument();
  });

  it("pulls selected drafts from another open tab into this tab without approval", async () => {
    const user = userEvent.setup();
    posPoints = posPointsFixture;
    sourceTabData = sourceTab;
    sourceOrdersData = [sourceDraftOrder, sourcePaidDraftOrder, sourceSentOrder];
    const transferBodies: unknown[] = [];
    mockPost.mockImplementation((url: string, body?: unknown) => {
      if (url === "/api/v1/salesInstances/si1/transferOrders") {
        transferBodies.push(body);
        mockWorkspaceGets({
          ordersData: [draftOrder, sentOrder, sourceDraftOrder],
        });
        return Promise.resolve({
          data: {
            sourceSalesInstanceId: "si2",
            destinationSalesInstanceId: "si1",
            movedOrderCount: 1,
            movedBatchCount: 0,
            skippedPaidDraftCount: 0,
            skippedPaidBatchCount: 0,
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    // No approval step appears anywhere in the flow.
    expect(
      screen.queryByRole("button", { name: /approve/i }),
    ).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");

    // A Paid draft is explained and never offered, like a Paid batch line.
    expect(
      await screen.findByRole("checkbox", {
        name: "Pull draft Burger + Cheese",
      }),
    ).toBeDisabled();
    expect(
      screen.getByText(/Paid draft — paid orders never move/),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("checkbox", { name: "Pull draft Burger" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Pull into this tab" }),
    );

    await waitFor(() => expect(transferBodies).toHaveLength(1));
    expect(transferBodies[0]).toEqual({
      sourceSalesInstanceId: "si2",
      mode: "drafts",
      orderIds: ["o-source-draft"],
    });
    expect(
      await screen.findByText("Pulled 1 order into this tab."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/batch moved with them/),
    ).not.toBeInTheDocument();
    // The workspace refreshed without a reload: the pulled draft now sits
    // among this tab's drafts (its kitchen comment is unique to the list).
    expect(await screen.findByText("Source draft")).toBeInTheDocument();
  });

  it("does not offer sent pulls to a non-manager receiver", async () => {
    const user = userEvent.setup();
    posPoints = posPointsFixture;
    sourceTabData = sourceTab;
    sourceOrdersData = [sourceDraftOrder, sourceSentOrder];
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");

    expect(
      await screen.findByText(/manager-and-above responsible employee/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Sent batches" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Full contents" }),
    ).not.toBeInTheDocument();
  });

  it("moves whole sent batches and full contents for a manager receiver", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    posPoints = posPointsFixture;
    sourceTabData = sourceTab;
    sourceOrdersData = [
      sourceDraftOrder,
      sourceSentOrder,
      { ...sourceSentOrder, _id: "o-source-void", billingStatus: "Void" },
      sourcePaidOrder,
    ];
    const transferBodies: unknown[] = [];
    mockPost.mockImplementation((url: string, body?: unknown) => {
      if (url === "/api/v1/salesInstances/si1/transferOrders") {
        transferBodies.push(body);
        return Promise.resolve({
          data: {
            sourceSalesInstanceId: "si2",
            destinationSalesInstanceId: "si1",
            movedOrderCount: 2,
            movedBatchCount: 1,
            skippedPaidDraftCount: 1,
            skippedPaidBatchCount: 1,
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");

    await user.click(
      await screen.findByRole("radio", { name: "Sent batches" }),
    );
    // A batch holding a Paid line is never offered: paid orders never move.
    expect(
      await screen.findByRole("checkbox", { name: "Pull batch B-3" }),
    ).toBeDisabled();
    expect(screen.getByText(/Contains a paid line/)).toBeInTheDocument();

    // The batch total counts chargeable lines only: its Void line (same
    // $12) must not inflate the $12 sent line to $24.
    const batchRow = screen
      .getByRole("checkbox", { name: "Pull batch B-2" })
      .closest("li");
    expect(batchRow).toHaveTextContent("$12.00");
    expect(batchRow).not.toHaveTextContent("$24.00");

    await user.click(
      screen.getByRole("checkbox", { name: "Pull batch B-2" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Pull into this tab" }),
    );
    await waitFor(() =>
      expect(transferBodies).toEqual([
        {
          sourceSalesInstanceId: "si2",
          mode: "batches",
          batchIds: ["batch-2"],
        },
      ]),
    );

    // Full contents needs no selection and reports what stayed behind.
    await user.click(screen.getByRole("radio", { name: "Full contents" }));
    await user.click(
      screen.getByRole("button", { name: "Pull into this tab" }),
    );
    await waitFor(() => expect(transferBodies).toHaveLength(2));
    expect(transferBodies[1]).toEqual({
      sourceSalesInstanceId: "si2",
      mode: "fullContents",
    });
    expect(
      await screen.findByText("Pulled 2 orders into this tab."),
    ).toBeInTheDocument();
    expect(screen.getByText("1 batch moved with them.")).toBeInTheDocument();
    expect(
      screen.getByText("Left behind on the source tab: 1 paid draft."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "1 batch with paid lines stayed on the source tab.",
      ),
    ).toBeInTheDocument();
  });

  it("warns and disables sent pulls when the source tab already has payments", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    posPoints = posPointsFixture;
    sourceTabData = {
      ...sourceTab,
      payments: [
        {
          _id: "p9",
          paymentMethodType: "Cash",
          methodBranch: "Cash",
          amount: 5,
        },
      ],
    };
    sourceOrdersData = [sourceDraftOrder, sourceSentOrder];
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");

    expect(
      await screen.findByText(
        /has recorded payments, so its sent orders cannot be pulled/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Sent batches" })).toBeDisabled();
    expect(
      screen.getByRole("radio", { name: "Full contents" }),
    ).toBeDisabled();
    // Drafts remain pullable: the backend allows them despite payments.
    expect(
      screen.getByRole("checkbox", { name: "Pull draft Burger" }),
    ).not.toBeDisabled();
  });

  it("explains a refused sent pull in readable terms", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    posPoints = posPointsFixture;
    sourceTabData = sourceTab;
    sourceOrdersData = [sourceDraftOrder, sourceSentOrder];
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/salesInstances/si1/transferOrders"
        ? Promise.reject(
            serverError(
              409,
              "Sent orders cannot be pulled once the source tab has recorded payments.",
            ),
          )
        : Promise.resolve({ data: draftOrder }),
    );
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");
    // A payment landing after the panel loaded races the sent pull to a
    // backend refusal, which the panel explains without raw server text.
    await user.click(
      await screen.findByRole("radio", { name: "Sent batches" }),
    );
    await user.click(
      await screen.findByRole("checkbox", { name: "Pull batch B-2" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Pull into this tab" }),
    );
    expect(
      await screen.findByText(
        /This pull was refused\. The source tab may have recorded payments, contain a paid order, or have been closed/,
      ),
    ).toBeInTheDocument();
  });

  it("hides the pull panel from anyone but the destination tab's responsible employee", async () => {
    authState.currentUserId = "u2";
    await renderPage();

    expect(await screen.findByText("Table 1")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open panel" }),
    ).not.toBeInTheDocument();
  });

  it("pulls selected drafts in Spanish", async () => {
    const user = userEvent.setup();
    posPoints = posPointsFixture;
    sourceTabData = sourceTab;
    sourceOrdersData = [
      sourceDraftOrder,
      {
        ...sourceDraftOrder,
        _id: "o-source-draft-2",
        addOns: [{ _id: "g-cheese", name: "Cheese", sellingPrice: 1.5 }],
      },
      sourceSentOrder,
    ];
    const transferBodies: unknown[] = [];
    mockPost.mockImplementation((url: string, body?: unknown) => {
      if (url === "/api/v1/salesInstances/si1/transferOrders") {
        transferBodies.push(body);
        const orderIds = (body as { orderIds?: string[] }).orderIds ?? [];
        return Promise.resolve({
          data: {
            sourceSalesInstanceId: "si2",
            destinationSalesInstanceId: "si1",
            movedOrderCount: orderIds.length,
            movedBatchCount: 0,
            skippedPaidDraftCount: 0,
            skippedPaidBatchCount: 0,
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage("es");

    await user.click(
      await screen.findByRole("button", { name: "Abrir panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Cuenta de origen"), "si2");
    await user.click(
      await screen.findByRole("checkbox", { name: "Traer borrador Burger" }),
    );
    await user.click(
      screen.getByRole("checkbox", {
        name: "Traer borrador Burger + Cheese",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Traer a esta cuenta" }),
    );

    await waitFor(() =>
      expect(transferBodies).toEqual([
        {
          sourceSalesInstanceId: "si2",
          mode: "drafts",
          orderIds: ["o-source-draft", "o-source-draft-2"],
        },
      ]),
    );
    expect(
      await screen.findByText("Se trajeron 2 pedidos a esta cuenta."),
    ).toBeInTheDocument();

    // The singular branch renders in Spanish too.
    await user.click(
      screen.getByRole("checkbox", { name: "Traer borrador Burger" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Traer a esta cuenta" }),
    );
    expect(
      await screen.findByText("Se trajo 1 pedido a esta cuenta."),
    ).toBeInTheDocument();
  });

  it("captures an optional customer receipt email on an open bill with validation", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: billDocument,
    });
    mockPut.mockResolvedValue({
      data: {
        salesInstanceId: "si1",
        customerReceiptEmail: "guest@example.com",
      },
    });
    await renderPage();

    const input = await screen.findByLabelText(
      "Customer receipt email (optional)",
    );
    expect(input).toHaveAttribute("type", "email");

    await user.click(screen.getByRole("button", { name: "Save email" }));
    expect(
      screen.getByText("Enter a valid email address."),
    ).toBeInTheDocument();
    expect(mockPut).not.toHaveBeenCalled();

    await user.type(input, "not-an-email");
    await user.click(screen.getByRole("button", { name: "Save email" }));
    expect(
      screen.getByText("Enter a valid email address."),
    ).toBeInTheDocument();
    expect(mockPut).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, " Guest@Example.com ");
    await user.click(screen.getByRole("button", { name: "Save email" }));

    await waitFor(() => {
      expect(mockPut).toHaveBeenCalledWith(
        "/api/v1/salesInstances/si1/customerReceiptEmail",
        { email: "guest@example.com" },
      );
    });
    expect(await screen.findByText("Receipt email saved.")).toBeInTheDocument();

    mockPut.mockResolvedValue({
      data: { salesInstanceId: "si1", customerReceiptEmail: null },
    });
    await user.click(screen.getByRole("button", { name: "Remove email" }));
    await waitFor(() => {
      expect(mockPut).toHaveBeenLastCalledWith(
        "/api/v1/salesInstances/si1/customerReceiptEmail",
        { email: null },
      );
    });
    expect(await screen.findByText("Receipt email removed.")).toBeInTheDocument();
    expect(input).toHaveValue("");
  });

  it("shows the customer receipt email field in Spanish only on an open bill", async () => {
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: billDocument,
    });
    const { unmount } = await renderPage("es");
    expect(
      await screen.findByLabelText(
        "Correo del cliente para el recibo (opcional)",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Guardar correo" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Eliminar correo" }),
    ).toBeInTheDocument();
    unmount();

    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        billNumber: 12,
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    await renderPage();
    expect(
      await screen.findByText("Customer receipt"),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Customer receipt email (optional)"),
    ).not.toBeInTheDocument();

    mockWorkspaceGets({ tabData: { ...tab, salesInstanceStatus: "Occupied" } });
    await renderPage();
    expect(
      await screen.findByText("Table 1"),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Customer receipt email (optional)"),
    ).not.toBeInTheDocument();
  });

  it("surfaces a backend refusal when saving the customer receipt email fails", async () => {
    const user = userEvent.setup();
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: billDocument,
    });
    mockPut.mockRejectedValue(serverError(409, "Request the bill first."));
    await renderPage();

    const input = await screen.findByLabelText(
      "Customer receipt email (optional)",
    );
    await user.type(input, "guest@example.com");
    await user.click(screen.getByRole("button", { name: "Save email" }));
    expect(
      await screen.findByText(/The tab must be an open staff tab/),
    ).toBeInTheDocument();

    await user.type(input, "x");
    expect(
      screen.queryByText(/Could not save the customer email/),
    ).not.toBeInTheDocument();
  });

  it("lets a manager forward an issued paid receipt through a validated dialog", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    mockPost.mockImplementation((url: string, body?: unknown) =>
      url === "/api/v1/salesInstances/si1/forward"
        ? Promise.resolve({
            data: {
              salesInstanceId: "si1",
              kind: (body as { kind: string }).kind,
              number: 1,
              recipient: "forwarded@example.com",
            },
          })
        : Promise.resolve({ data: {} }),
    );
    await renderPage();

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Forward copy" }),
    );

    const dialog = screen.getByRole("dialog");
    const input = within(dialog).getByLabelText("Customer email");
    expect(input).toHaveAttribute("type", "email");

    await user.click(
      within(dialog).getByRole("button", { name: "Send copy" }),
    );
    expect(
      within(dialog).getByText("Enter a valid email address."),
    ).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();

    await user.type(input, " Forwarded@Example.com ");
    await user.click(
      within(dialog).getByRole("button", { name: "Send copy" }),
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/salesInstances/si1/forward",
        { kind: "receipt", email: "forwarded@example.com" },
        keyedWriteConfig(),
      );
    });
    expect(
      await screen.findByText("Forwarded copy sent."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hides Forward copy from non-managers and on unpaid bills, and localizes it in Spanish", async () => {
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    const { unmount } = await renderPage();
    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Forward copy" }),
    ).not.toBeInTheDocument();
    unmount();

    accessLayer = "manager";
    mockWorkspaceGets({
      tabData: { ...tab, salesInstanceStatus: "Bill", billNumber: 12 },
      billData: billDocument,
    });
    const open = await renderPage();
    expect(await screen.findByText("Customer bill")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Forward copy" }),
    ).not.toBeInTheDocument();
    open.unmount();

    accessLayer = "manager";
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    await renderPage("es");
    expect(await screen.findByText("Recibo del cliente")).toBeInTheDocument();
    await userEvent.setup().click(
      screen.getByRole("button", { name: "Reenviar copia" }),
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Reenviar copia")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Correo del cliente")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Enviar copia" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Cancelar" }),
    ).toBeInTheDocument();
  });

  it("forwards a paid bill with kind bill and surfaces a backend refusal", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        billNumber: 12,
        receiptNumber: 1,
      },
      billData: billDocument,
      receiptData: receiptDocument,
    });
    mockPost.mockImplementation((url: string, body?: unknown) =>
      url === "/api/v1/salesInstances/si1/forward"
        ? Promise.resolve({
            data: {
              salesInstanceId: "si1",
              kind: (body as { kind: string }).kind,
              number: 12,
              recipient: "bill@example.com",
            },
          })
        : Promise.resolve({ data: {} }),
    );
    const { unmount } = await renderPage();

    expect(await screen.findByText("Customer bill")).toBeInTheDocument();
    const forwardButtons = screen.getAllByRole("button", {
      name: "Forward copy",
    });
    await user.click(forwardButtons[forwardButtons.length - 1]);
    const dialog = screen.getByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("Customer email"),
      "bill@example.com",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Send copy" }),
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        "/api/v1/salesInstances/si1/forward",
        { kind: "bill", email: "bill@example.com" },
        keyedWriteConfig(),
      );
    });
    unmount();

    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    mockPost.mockRejectedValue(
      serverError(409, "Only an already-paid issued document."),
    );
    await renderPage();
    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Forward copy" }));
    const failedDialog = screen.getByRole("dialog");
    await user.type(
      within(failedDialog).getByLabelText("Customer email"),
      "guest@example.com",
    );
    await user.click(
      within(failedDialog).getByRole("button", { name: "Send copy" }),
    );
    expect(
      await screen.findByText(/already-paid issued bill or receipt/),
    ).toBeInTheDocument();
  });

  it("explains a closed source tab and offers no pull from it", async () => {
    const user = userEvent.setup();
    posPoints = posPointsFixture;
    sourceTabData = { ...sourceTab, salesInstanceStatus: "Closed" };
    sourceOrdersData = [sourceDraftOrder];
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");

    expect(
      await screen.findByText(/The source tab is closed/),
    ).toBeInTheDocument();
    await user.click(
      await screen.findByRole("checkbox", { name: "Pull draft Burger" }),
    );
    expect(
      screen.getByRole("button", { name: "Pull into this tab" }),
    ).toBeDisabled();
  });

  it("formats a frozen customer document in its snapshotted currency, not the live profile", async () => {
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
      currencyTrade: "EUR",
    });
    await renderPage();

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    expect(screen.getAllByText("$12.00").length).toBeGreaterThan(0);
  });

  it("reads the replacement receipt after a reopened-day amendment replaces the close-success original", async () => {
    const user = userEvent.setup();
    accessLayer = "manager";
    const openPayableTab = {
      ...tab,
      payments: [],
      batches: [
        { identificationCode: "A-1", orders: [sentOrder] },
      ],
      totalNetOwed: 12,
      totalSettled: 0,
      outstandingBalance: 12,
    };
    const closedTab = (receiptNumber: number) => ({
      ...tab,
      salesInstanceStatus: "Closed",
      receiptNumber,
      payments: [],
      batches: [
        {
          identificationCode: "A-1",
          orders: [{ ...sentOrder, billingStatus: "Paid" }],
        },
      ],
      totalNetOwed: 12,
      totalSettled: 12,
      outstandingBalance: 0,
    });
    let receiptVersion = 1;
    let tabFetches = 0;
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1") {
        tabFetches += 1;
        return Promise.resolve({
          data:
            tabFetches === 1
              ? openPayableTab
              : closedTab(receiptVersion),
        });
      }
      if (url === "/api/v1/salesInstances/si1/receipt") {
        return Promise.resolve({
          data: {
            ...receiptDocument,
            copyKind: "reprint",
            receiptNumber: receiptVersion,
            billNumber: receiptVersion,
            ...(receiptVersion > 1
              ? { supersedesNumber: receiptVersion - 1 }
              : {}),
          },
        });
      }
      if (url === "/api/v1/orders/salesInstance/si1") {
        return Promise.resolve({ data: [sentOrder] });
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
    mockPost.mockImplementation((url: string) =>
      url === "/api/v1/payments"
        ? Promise.resolve({
            data: paymentResult({
              receipt: { ...receiptDocument, copyKind: "original" },
            }),
          })
        : Promise.resolve({ data: {} }),
    );
    mockDelete.mockImplementation(() => {
      receiptVersion = 2;
      return Promise.resolve({ data: undefined });
    });
    await renderPage();

    await user.type(await screen.findByLabelText("Amount"), "12");
    await user.click(screen.getByRole("button", { name: "Record payment" }));

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    expect(screen.getByText("Receipt 1")).toBeInTheDocument();
    expect(screen.queryByText("Reprint")).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Cancel order" }),
    );

    expect(await screen.findByText("Receipt 2")).toBeInTheDocument();
    expect(screen.getByText("Supersedes 1")).toBeInTheDocument();
    expect(screen.getByText("Reprint")).toBeInTheDocument();
    expect(screen.queryByText("Receipt 1")).not.toBeInTheDocument();
  });

  it("reuses one Idempotency-Key when a failed request-bill attempt is retried", async () => {
    const user = userEvent.setup();
    let requestBillCalls = 0;
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/requestBill") {
        requestBillCalls += 1;
        if (requestBillCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: {
            salesInstanceId: "si1",
            salesInstanceStatus: "Bill",
            bill: { ...billDocument, copyKind: "original" },
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Request bill" }),
    );
    await waitFor(() => expect(requestBillCalls).toBe(1));
    expect(
      await screen.findByText(/We could not reach the server/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Request bill" }));
    await waitFor(() => expect(requestBillCalls).toBe(2));

    const keys = idempotencyKeysFor(
      "/api/v1/salesInstances/si1/requestBill",
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("reuses one Idempotency-Key when a failed zero-owed close is retried", async () => {
    const user = userEvent.setup();
    let closeCalls = 0;
    mockWorkspaceGets({ tabData: zeroOwedTab, ordersData: [sentOrder] });
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/closeZeroOwedBill") {
        closeCalls += 1;
        if (closeCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: { salesInstanceStatus: "Closed" },
        });
      }
      return Promise.resolve({ data: {} });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", {
        name: "Close tab (nothing owed)",
      }),
    );
    await waitFor(() => expect(closeCalls).toBe(1));
    expect(
      await screen.findByText(/We could not reach the server/),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Close tab (nothing owed)" }),
    );
    await waitFor(() => expect(closeCalls).toBe(2));

    const keys = idempotencyKeysFor(
      "/api/v1/salesInstances/si1/closeZeroOwedBill",
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("reuses one Idempotency-Key when a failed order-transfer attempt is retried", async () => {
    const user = userEvent.setup();
    let transferCalls = 0;
    accessLayer = "manager";
    posPoints = posPointsFixture;
    sourceTabData = sourceTab;
    sourceOrdersData = [sourceDraftOrder, sourceSentOrder];
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/salesInstances/si1/transferOrders") {
        transferCalls += 1;
        if (transferCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: {
            sourceSalesInstanceId: "si2",
            destinationSalesInstanceId: "si1",
            movedOrderCount: 1,
            movedBatchCount: 0,
            skippedPaidDraftCount: 0,
            skippedPaidBatchCount: 0,
          },
        });
      }
      return Promise.resolve({ data: draftOrder });
    });
    await renderPage();

    await user.click(
      await screen.findByRole("button", { name: "Open panel" }),
    );
    await user.selectOptions(screen.getByLabelText("Source tab"), "si2");
    await user.click(
      await screen.findByRole("checkbox", { name: "Pull draft Burger" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Pull into this tab" }),
    );
    await waitFor(() => expect(transferCalls).toBe(1));
    expect(
      await screen.findByText(/We could not reach the server/),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Pull into this tab" }),
    );
    await waitFor(() => expect(transferCalls).toBe(2));

    const keys = idempotencyKeysFor(
      "/api/v1/salesInstances/si1/transferOrders",
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
  });

  it("reuses one Idempotency-Key when a failed forward is retried, then mints a new one for a new forward", async () => {
    const user = userEvent.setup();
    let forwardCalls = 0;
    accessLayer = "manager";
    mockWorkspaceGets({
      tabData: {
        ...tab,
        salesInstanceStatus: "Closed",
        receiptNumber: 1,
      },
      receiptData: receiptDocument,
    });
    mockPost.mockImplementation((url: string, body?: unknown) => {
      if (url === "/api/v1/salesInstances/si1/forward") {
        forwardCalls += 1;
        if (forwardCalls === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({
          data: {
            salesInstanceId: "si1",
            kind: (body as { kind: string }).kind,
            number: 1,
            recipient: (body as { email: string }).email,
          },
        });
      }
      return Promise.resolve({ data: {} });
    });
    await renderPage();

    expect(await screen.findByText("Customer receipt")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Forward copy" }));
    const dialog = screen.getByRole("dialog");
    await user.type(
      within(dialog).getByLabelText("Customer email"),
      "first@example.com",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Send copy" }),
    );
    await waitFor(() => expect(forwardCalls).toBe(1));
    expect(
      await screen.findByText(/Could not forward the document/),
    ).toBeInTheDocument();

    await user.click(
      within(dialog).getByRole("button", { name: "Send copy" }),
    );
    await waitFor(() => expect(forwardCalls).toBe(2));
    expect(
      await screen.findByText("Forwarded copy sent."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Forward copy" }));
    const secondDialog = screen.getByRole("dialog");
    await user.type(
      within(secondDialog).getByLabelText("Customer email"),
      "second@example.com",
    );
    await user.click(
      within(secondDialog).getByRole("button", { name: "Send copy" }),
    );
    await waitFor(() => expect(forwardCalls).toBe(3));

    const keys = idempotencyKeysFor(
      "/api/v1/salesInstances/si1/forward",
    );
    expect(keys).toHaveLength(3);
    expect(keys[0]).toEqual(expect.any(String));
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toEqual(expect.any(String));
    expect(keys[2]).not.toBe(keys[0]);
  });

});
