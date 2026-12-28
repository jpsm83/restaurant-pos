/**
 * Venue Menu page — access gate, seeded tree, empty goods list, and i18n copy.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, type AxiosResponse } from "axios";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccessCapabilityKey } from "restaurant-pos-packages/access";
import { renderWithI18n } from "@/test/i18nTestUtils";
import BusinessMenuPage from "../BusinessMenuPage";
import type { SubcategoryTree } from "@/services/subcategories/subcategoriesService";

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

const managerAccess: {
  businessId: string;
  effectiveLayer: string;
  source: string;
  jobRoles: string[];
  capabilities: AccessCapabilityKey[];
  canEnterBusiness: boolean;
} = {
  businessId: "b1",
  effectiveLayer: "manager",
  source: "membership",
  jobRoles: ["Manager"],
  capabilities: [],
  canEnterBusiness: true,
};

const seededTree: SubcategoryTree = {
  categories: [
    {
      mainCategory: "Food",
      nodes: [
        {
          id: "n1",
          label: "Starter",
          mainCategory: "Food",
          parentId: null,
          seeded: true,
          children: [],
        },
        {
          id: "n2",
          label: "Main",
          mainCategory: "Food",
          parentId: null,
          seeded: true,
          children: [],
        },
      ],
    },
    {
      mainCategory: "Beverage",
      nodes: [
        {
          id: "n3",
          label: "Beer",
          mainCategory: "Beverage",
          parentId: null,
          seeded: true,
          children: [],
        },
      ],
    },
  ],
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
      <MemoryRouter initialEntries={["/business/b1/menu"]}>
        <Routes>
          <Route
            path="/business/:businessId/menu"
            element={<BusinessMenuPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
    { language },
  );
}

function axiosFailure(
  status: number,
  type: string,
  detail?: string,
  errors?: Array<{ path: string; message: string }>,
) {
  const response = {
    status,
    data: { type, detail, errors },
  } as AxiosResponse;
  return new AxiosError(
    detail ?? type,
    "ERR_BAD_REQUEST",
    undefined,
    undefined,
    response,
  );
}

function useEndpoints(options: {
  access?: typeof managerAccess;
  tree?: SubcategoryTree;
  goods?: unknown[];
  choiceGroups?: unknown[];
  accessError?: unknown;
  treeError?: unknown;
}) {
  mockGet.mockImplementation((url: string) => {
    if (url === "/api/v1/business/b1/access") {
      if (options.accessError) return Promise.reject(options.accessError);
      return Promise.resolve({ data: options.access ?? managerAccess });
    }
    if (url === "/api/v1/business/b1/subcategories") {
      if (options.treeError) return Promise.reject(options.treeError);
      return Promise.resolve({ data: options.tree ?? seededTree });
    }
    if (url === "/api/v1/business/b1/choice-groups") {
      return Promise.resolve({ data: options.choiceGroups ?? [] });
    }
    if (url === "/api/v1/business/b1/goods") {
      return Promise.resolve({ data: options.goods ?? [] });
    }
    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}

describe("BusinessMenuPage", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockPatch.mockReset();
    mockDelete.mockReset();
  });

  it("renders the seeded tree and an empty goods list", async () => {
    useEndpoints({});

    await renderPage();

    expect(await screen.findByRole("heading", { name: "Menu" })).toBeInTheDocument();
    expect(screen.getAllByText("Starter").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Main").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Beer").length).toBeGreaterThan(0);
    expect(screen.getByText("No goods yet")).toBeInTheDocument();
    expect(
      screen.getByText("Add the first good to this venue's menu."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rename" })).not.toBeInTheDocument();
  });

  it("shows the access-denied state for an employee", async () => {
    useEndpoints({
      access: {
        ...managerAccess,
        effectiveLayer: "employee",
        jobRoles: ["Waiter"],
      },
    });

    await renderPage();

    expect(
      await screen.findByText("You cannot manage the menu"),
    ).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it("shows the access-denied state for a supervisor", async () => {
    useEndpoints({
      access: {
        ...managerAccess,
        effectiveLayer: "supervisor",
        jobRoles: ["Supervisor"],
      },
    });

    await renderPage();

    expect(
      await screen.findByText("You cannot manage the menu"),
    ).toBeInTheDocument();
  });

  it("shows the loading state while access resolves", async () => {
    mockGet.mockReturnValue(new Promise(() => undefined));

    await renderPage();

    expect(screen.getByText("Loading menu...")).toBeInTheDocument();
  });

  it("renders English chrome and authored labels in Spanish", async () => {
    useEndpoints({});

    await renderPage("es");

    expect(await screen.findByRole("heading", { name: "Carta" })).toBeInTheDocument();
    expect(screen.getAllByText("Starter").length).toBeGreaterThan(0);
    expect(screen.getByText("Aún no hay productos")).toBeInTheDocument();
  });

  it("shows the tree error state", async () => {
    useEndpoints({
      treeError: axiosFailure(500, "https://restaurant-pos.app/errors/internal"),
    });

    await renderPage();

    expect(await screen.findByText("Could not load the menu")).toBeInTheDocument();
  });

  it("renders the tree for an Owner", async () => {
    useEndpoints({
      access: {
        ...managerAccess,
        effectiveLayer: "admin",
        source: "ownership",
        jobRoles: [],
      },
    });

    await renderPage();

    expect(await screen.findByRole("heading", { name: "Menu" })).toBeInTheDocument();
    expect(screen.getAllByText("Starter").length).toBeGreaterThan(0);
  });

  it("lets a manager save a simple good flagged as an add-on", async () => {
    useEndpoints({});
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/subcategories") {
        return Promise.resolve({
          data: {
            id: "n-new",
            label: "Tacos",
            mainCategory: "Food",
            parentId: null,
            seeded: false,
            children: [],
          },
        });
      }
      if (url === "/api/v1/business/b1/choice-groups") {
        return Promise.resolve({
          data: {
            id: "cg1",
            name: "Doneness",
            required: true,
            choices: [{ label: "Rare" }, { label: "Medium" }],
          },
        });
      }
      return Promise.resolve({
        data: {
          id: "g1",
          name: "Extra cheese",
          keyword: "cheese",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 1.5,
          preparationTime: 2,
          onMenu: true,
          addOn: true,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      });
    });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByRole("heading", { name: "Menu" });

    await user.type(screen.getByLabelText("Name"), "Extra cheese");
    await user.type(screen.getByLabelText("Keyword"), "cheese");
    await user.click(screen.getByRole("combobox", { name: "Subcategory" }));
    await user.click(screen.getByRole("option", { name: "Starter" }));
    await user.type(screen.getByLabelText("Selling price"), "1.5");
    await user.type(
      screen.getByLabelText("Preparation time (minutes)"),
      "2",
    );
    await user.click(screen.getByText("Add-on"));
    await user.click(screen.getByRole("button", { name: "Save good" }));

    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods",
      expect.objectContaining({
        name: "Extra cheese",
        keyword: "cheese",
        mainCategory: "Food",
        subcategoryId: "n1",
        taxCategory: "Food",
        sellingPrice: 1.5,
        preparationTime: 2,
        onMenu: true,
        addOn: true,
        choiceGroupIds: [],
      }),
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("lets a manager create a choice group and assign it to a good", async () => {
    useEndpoints({
      choiceGroups: [
        {
          id: "cg1",
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }, { label: "Medium" }],
        },
      ],
    });
    mockPost.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/choice-groups") {
        return Promise.resolve({
          data: {
            id: "cg2",
            name: "Spice",
            required: false,
            choices: [{ label: "Mild" }, { label: "Hot" }],
          },
        });
      }
      return Promise.resolve({
        data: {
          id: "g1",
          name: "Steak",
          keyword: "steak",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 20,
          preparationTime: 10,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [
            {
              id: "cg1",
              name: "Doneness",
              required: true,
              choices: [{ label: "Rare" }, { label: "Medium" }],
            },
          ],
        },
      });
    });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByRole("heading", { name: "Choice groups" });

    await user.type(screen.getByLabelText("Group name"), "Spice");
    await user.type(
      screen.getByLabelText("Choices (one per line)"),
      "Mild\nHot",
    );
    await user.click(screen.getByRole("button", { name: "Save choice group" }));

    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/choice-groups",
      expect.objectContaining({
        name: "Spice",
        required: true,
        choices: [{ label: "Mild" }, { label: "Hot" }],
      }),
      { headers: { "Idempotency-Key": expect.any(String) } },
    );

    await user.type(screen.getByLabelText("Name"), "Steak");
    await user.type(screen.getByLabelText("Keyword"), "steak");
    await user.click(screen.getByRole("combobox", { name: "Subcategory" }));
    await user.click(screen.getByRole("option", { name: "Starter" }));
    await user.type(screen.getByLabelText("Selling price"), "20");
    await user.type(
      screen.getByLabelText("Preparation time (minutes)"),
      "10",
    );
    await user.click(
      screen.getByRole("checkbox", { name: /Doneness/ }),
    );
    await user.click(screen.getByRole("button", { name: "Save good" }));

    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods",
      expect.objectContaining({
        name: "Steak",
        choiceGroupIds: ["cg1"],
      }),
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("lets a manager edit a choice group's name, required flag, and choices", async () => {
    useEndpoints({
      choiceGroups: [
        {
          id: "cg1",
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }, { label: "Medium" }],
        },
      ],
    });
    mockPatch.mockResolvedValue({
      data: {
        id: "cg1",
        name: "Spice",
        required: false,
        choices: [{ label: "Mild" }, { label: "Hot" }],
      },
    });

    const user = userEvent.setup();
    await renderPage();
    await user.click(await screen.findByRole("button", { name: "Edit" }));

    const name = screen.getByDisplayValue("Doneness");
    await user.clear(name);
    await user.type(name, "Spice");
    const requiredBoxes = screen.getAllByRole("checkbox", { name: "Required" });
    await user.click(requiredBoxes[requiredBoxes.length - 1]!);
    const choiceFields = screen.getAllByLabelText("Choices (one per line)");
    const choices = choiceFields[choiceFields.length - 1]!;
    await user.clear(choices);
    await user.type(choices, "Mild\nHot");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(mockPatch).toHaveBeenCalledWith(
      "/api/v1/business/b1/choice-groups/cg1",
      expect.objectContaining({
        name: "Spice",
        required: false,
        choices: [{ label: "Mild" }, { label: "Hot" }],
      }),
    );
  });

  it("shows named goods when deleting a choice group still in use", async () => {
    useEndpoints({
      choiceGroups: [
        {
          id: "cg1",
          name: "Doneness",
          required: true,
          choices: [{ label: "Rare" }],
        },
      ],
    });
    mockDelete.mockRejectedValue(
      axiosFailure(
        409,
        "https://restaurant-pos.app/errors/conflict",
        "Choice group is still assigned to goods.",
        [{ path: "goods", message: "Steak" }],
      ),
    );

    const user = userEvent.setup();
    await renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Delete Doneness" }),
    );

    expect(
      await screen.findByText(
        "Cannot delete: goods still use it: Steak",
      ),
    ).toBeInTheDocument();
  });

  it("lets a manager change the price of an existing good", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });
    mockPatch.mockResolvedValue({
      data: {
        id: "g1",
        name: "Cheese Burger",
        sellingPrice: 15,
        images: [],
        choiceGroups: [],
      },
    });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByText("Cheese Burger");

    const price = screen.getByLabelText("Price for Cheese Burger");
    await user.clear(price);
    await user.type(price, "15");
    await user.click(
      screen.getByRole("button", { name: "Save price for Cheese Burger" }),
    );

    expect(mockPatch).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods/g1",
      expect.objectContaining({
        name: "Cheese Burger",
        keyword: "burger",
        mainCategory: "Food",
        subcategoryId: "n1",
        taxCategory: "Food",
        sellingPrice: 15,
        preparationTime: 8,
        onMenu: true,
        addOn: false,
        choiceGroupIds: [],
      }),
    );
  });

  it("translates the price editor copy in Spanish", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });

    await renderPage("es");

    expect(
      await screen.findByLabelText("Precio de Cheese Burger"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Guardar precio de Cheese Burger" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Guardar imágenes de Cheese Burger" }),
    ).toBeInTheDocument();
  });

  it("lets a manager add, reorder, and remove images on create and edit", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [
            { id: "img1", url: "https://cdn.example/a.jpg" },
            { id: "img2", url: "https://cdn.example/b.jpg" },
          ],
          choiceGroups: [],
        },
      ],
    });
    mockPost.mockResolvedValue({
      data: {
        id: "g2",
        name: "Fries",
        keyword: "fries",
        mainCategory: "Food",
        subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
        taxCategory: "Food",
        sellingPrice: 4,
        preparationTime: 3,
        onMenu: true,
        addOn: false,
        availability: "Available",
        images: [{ id: "img-new", url: "https://cdn.example/new.jpg" }],
        choiceGroups: [],
      },
    });
    mockPatch.mockResolvedValue({
      data: {
        id: "g1",
        name: "Cheese Burger",
        keyword: "burger",
        mainCategory: "Food",
        subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
        taxCategory: "Food",
        sellingPrice: 12.99,
        preparationTime: 8,
        onMenu: true,
        addOn: false,
        availability: "Available",
        images: [{ id: "img2", url: "https://cdn.example/b.jpg" }],
        choiceGroups: [],
      },
    });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByText("Cheese Burger");

    await user.click(screen.getByRole("button", { name: "Move image 2 up" }));
    await user.click(screen.getByRole("button", { name: "Remove image 2" }));
    await user.click(
      screen.getByRole("button", { name: "Save images for Cheese Burger" }),
    );

    expect(mockPatch).toHaveBeenCalled();
    const [, patchBody] = mockPatch.mock.calls[0] as [string, FormData];
    expect(patchBody).toBeInstanceOf(FormData);
    expect(patchBody.get("imageIds")).toBe(JSON.stringify(["img2"]));

    const createFile = new File(["img"], "fries.png", { type: "image/png" });
    await user.type(screen.getByLabelText("Name"), "Fries");
    await user.type(screen.getByLabelText("Keyword"), "fries");
    await user.click(screen.getByRole("combobox", { name: "Subcategory" }));
    await user.click(screen.getByRole("option", { name: "Starter" }));
    await user.type(screen.getByLabelText("Selling price"), "4");
    await user.type(
      screen.getByLabelText("Preparation time (minutes)"),
      "3",
    );
    const imageInputs = screen.getAllByLabelText("Images");
    await user.upload(imageInputs[0]!, createFile);
    await user.click(screen.getByRole("button", { name: "Save good" }));

    expect(mockPost).toHaveBeenCalled();
    const goodsPosts = mockPost.mock.calls.filter(
      ([url]) => url === "/api/v1/business/b1/goods",
    );
    expect(goodsPosts.length).toBeGreaterThan(0);
    const [, createBody] = goodsPosts[0] as [string, FormData];
    expect(createBody).toBeInstanceOf(FormData);
    expect(createBody.get("name")).toBe("Fries");
    expect(createBody.getAll("images")).toHaveLength(1);
  });

  it("posts a new node under a main category", async () => {
    useEndpoints({});
    mockPost.mockResolvedValue({
      data: {
        id: "n-new",
        label: "Tacos",
        mainCategory: "Food",
        parentId: null,
        seeded: false,
        children: [],
      },
    });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByRole("heading", { name: "Menu" });

    await user.click(screen.getAllByRole("button", { name: "Add subcategory" })[0]);
    await user.type(screen.getByLabelText("Label"), "Tacos");
    await user.click(screen.getAllByRole("button", { name: "Add subcategory" })[0]);

    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/subcategories",
      { label: "Tacos", mainCategory: "Food" },
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("names the three availability states and explains the 86 work-day rule", async () => {
    useEndpoints({
      access: {
        ...managerAccess,
        capabilities: ["markClearManualUnavailability"],
      },
      goods: [
        {
          id: "g-available",
          name: "Open Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 10,
          preparationTime: 5,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
        {
          id: "g-sold",
          name: "Sold Soup",
          keyword: "soup",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 8,
          preparationTime: 4,
          onMenu: true,
          addOn: false,
          availability: "Sold out",
          images: [],
          choiceGroups: [],
        },
        {
          id: "g-86",
          name: "86 Fries",
          keyword: "fries",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 4,
          preparationTime: 3,
          onMenu: true,
          addOn: false,
          availability: "Manually unavailable",
          images: [],
          choiceGroups: [],
        },
      ],
    });

    await renderPage();
    await screen.findByText("Open Burger");

    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.getByText("Sold out")).toBeInTheDocument();
    expect(screen.getByText("Manually unavailable")).toBeInTheDocument();
    expect(
      screen.getByText(
        "An 86 lasts until someone clears it or the next work day starts.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mark 86 for Open Burger" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Clear 86 for 86 Fries" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Mark 86 for Sold Soup/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Clear 86 for Sold Soup/i }),
    ).not.toBeInTheDocument();
  });

  it("hides the 86 controls when the caller lacks the capability", async () => {
    useEndpoints({
      access: {
        ...managerAccess,
        capabilities: [],
      },
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });

    await renderPage();
    await screen.findByText("Cheese Burger");

    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Mark 86/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Clear 86/i }),
    ).not.toBeInTheDocument();
  });

  it("marks and clears 86 through the menu client", async () => {
    const availableGood = {
      id: "g1",
      name: "Cheese Burger",
      keyword: "burger",
      mainCategory: "Food",
      subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
      taxCategory: "Food",
      sellingPrice: 12.99,
      preparationTime: 8,
      onMenu: true,
      addOn: false,
      availability: "Available" as const,
      images: [],
      choiceGroups: [],
    };
    const markedGood = {
      ...availableGood,
      availability: "Manually unavailable" as const,
    };
    let goodsList: unknown[] = [availableGood];
    useEndpoints({
      access: {
        ...managerAccess,
        capabilities: ["markClearManualUnavailability"],
      },
      goods: goodsList,
    });
    mockGet.mockImplementation((url: string) => {
      if (url === "/api/v1/business/b1/access") {
        return Promise.resolve({
          data: {
            ...managerAccess,
            capabilities: ["markClearManualUnavailability"],
          },
        });
      }
      if (url === "/api/v1/business/b1/subcategories") {
        return Promise.resolve({ data: seededTree });
      }
      if (url === "/api/v1/business/b1/choice-groups") {
        return Promise.resolve({ data: [] });
      }
      if (url === "/api/v1/business/b1/goods") {
        return Promise.resolve({ data: goodsList });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    mockPost.mockImplementation((url: string) => {
      if (url.endsWith("/mark-unavailable")) {
        goodsList = [markedGood];
        return Promise.resolve({ data: markedGood });
      }
      if (url.endsWith("/clear-unavailable")) {
        goodsList = [availableGood];
        return Promise.resolve({ data: availableGood });
      }
      return Promise.reject(new Error(`Unexpected POST: ${url}`));
    });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByText("Cheese Burger");

    await user.click(
      screen.getByRole("button", { name: "Mark 86 for Cheese Burger" }),
    );
    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods/g1/mark-unavailable",
    );

    await screen.findByRole("button", { name: "Clear 86 for Cheese Burger" });
    await user.click(
      screen.getByRole("button", { name: "Clear 86 for Cheese Burger" }),
    );
    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods/g1/clear-unavailable",
    );
  });

  it("shows Spanish availability copy with matching keys", async () => {
    useEndpoints({
      access: {
        ...managerAccess,
        capabilities: ["markClearManualUnavailability"],
      },
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });

    await renderPage("es");
    await screen.findByText("Cheese Burger");

    expect(screen.getByText("Disponible")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Un 86 dura hasta que alguien lo quite o empiece el siguiente día laboral.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Marcar 86 para Cheese Burger" }),
    ).toBeInTheDocument();
  });

  it("deletes a good through the menu client", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });
    mockDelete.mockResolvedValue({ data: undefined });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByText("Cheese Burger");

    await user.click(
      screen.getByRole("button", { name: "Delete Cheese Burger" }),
    );

    expect(mockDelete).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods/g1",
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("names the open-order and set-menu blockers on delete", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });
    mockDelete.mockRejectedValueOnce(
      axiosFailure(
        409,
        "https://restaurant-pos.app/errors/conflict",
        "Business good is still used by an open order.",
        [{ path: "openOrder", message: "Open order" }],
      ),
    );

    const user = userEvent.setup();
    await renderPage();
    await screen.findByText("Cheese Burger");
    await user.click(
      screen.getByRole("button", { name: "Delete Cheese Burger" }),
    );

    expect(
      await screen.findByText(
        "Cannot delete: an open order still uses this good.",
      ),
    ).toBeInTheDocument();

    mockDelete.mockRejectedValueOnce(
      axiosFailure(
        409,
        "https://restaurant-pos.app/errors/conflict",
        "Business good is still a set-menu member.",
        [{ path: "setMenu", message: "Lunch Combo" }],
      ),
    );
    await user.click(
      screen.getByRole("button", { name: "Delete Cheese Burger" }),
    );
    expect(
      await screen.findByText(
        "Cannot delete: still a set-menu member of Lunch Combo",
      ),
    ).toBeInTheDocument();
  });

  it("asks for deleted goods and reactivates one", async () => {
    const activeGood = {
      id: "g1",
      name: "Live Burger",
      keyword: "burger",
      mainCategory: "Food",
      subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
      taxCategory: "Food",
      sellingPrice: 12.99,
      preparationTime: 8,
      onMenu: true,
      addOn: false,
      availability: "Available" as const,
      images: [],
      choiceGroups: [],
    };
    const deletedGood = {
      ...activeGood,
      id: "g2",
      name: "Retired Burger",
      deleted: true as const,
    };
    let includeDeleted = false;
    useEndpoints({ goods: [activeGood] });
    mockGet.mockImplementation((url: string, config?: { params?: { includeDeleted?: boolean } }) => {
      if (url === "/api/v1/business/b1/access") {
        return Promise.resolve({ data: managerAccess });
      }
      if (url === "/api/v1/business/b1/subcategories") {
        return Promise.resolve({ data: seededTree });
      }
      if (url === "/api/v1/business/b1/choice-groups") {
        return Promise.resolve({ data: [] });
      }
      if (url === "/api/v1/business/b1/goods") {
        includeDeleted = config?.params?.includeDeleted === true;
        return Promise.resolve({
          data: includeDeleted ? [activeGood, deletedGood] : [activeGood],
        });
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    mockPost.mockResolvedValue({ data: { ...deletedGood, deleted: undefined } });

    const user = userEvent.setup();
    await renderPage();
    await screen.findByText("Live Burger");
    expect(screen.queryByText("Retired Burger")).not.toBeInTheDocument();

    await user.click(screen.getByLabelText("Show deleted goods"));
    expect(await screen.findByText("Retired Burger")).toBeInTheDocument();
    expect(screen.getByText("Deleted")).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Reactivate Retired Burger" }),
    );
    expect(mockPost).toHaveBeenCalledWith(
      "/api/v1/business/b1/goods/g2/reactivate",
      undefined,
      { headers: { "Idempotency-Key": expect.any(String) } },
    );
  });

  it("translates delete and reactivate copy in Spanish", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
          deleted: true,
        },
      ],
    });

    await renderPage("es");
    await screen.findByText("Cheese Burger");

    expect(screen.getByText("Eliminado")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reactivar Cheese Burger" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Mostrar productos eliminados")).toBeInTheDocument();
  });

  it("translates the set-menu delete blocker in Spanish", async () => {
    useEndpoints({
      goods: [
        {
          id: "g1",
          name: "Cheese Burger",
          keyword: "burger",
          mainCategory: "Food",
          subcategory: { id: "n1", label: "Starter", mainCategory: "Food" },
          taxCategory: "Food",
          sellingPrice: 12.99,
          preparationTime: 8,
          onMenu: true,
          addOn: false,
          availability: "Available",
          images: [],
          choiceGroups: [],
        },
      ],
    });
    mockDelete.mockRejectedValue(
      axiosFailure(
        409,
        "https://restaurant-pos.app/errors/conflict",
        "Business good is still a set-menu member.",
        [{ path: "setMenu", message: "Lunch Combo" }],
      ),
    );

    const user = userEvent.setup();
    await renderPage("es");
    await screen.findByText("Cheese Burger");
    await user.click(
      screen.getByRole("button", { name: "Eliminar Cheese Burger" }),
    );

    expect(
      await screen.findByText(
        "No se puede eliminar: sigue siendo miembro del menú combinado Lunch Combo",
      ),
    ).toBeInTheDocument();
  });
});
