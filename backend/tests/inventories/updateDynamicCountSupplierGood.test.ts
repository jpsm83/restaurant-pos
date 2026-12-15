/**
 * Stock moves once per order-line occurrence.
 *
 * Two lines of the same good, or the same add-on twice on one line, each
 * take their ingredient quantity. Cancelling those occurrences puts both back.
 */

import { describe, it, expect } from "vitest";
import mongoose, { Types } from "mongoose";

import updateDynamicCountSupplierGood from "../../src/inventories/updateDynamicCountSupplierGood.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Inventory from "../../src/models/inventory.ts";
import Supplier from "../../src/models/supplier.ts";
import SupplierGood from "../../src/models/supplierGood.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";

const addr = {
  country: "USA",
  state: "CA",
  city: "LA",
  street: "Main",
  buildingNumber: "1",
  postCode: "90001",
};

describe("updateDynamicCountSupplierGood", () => {
  it("removes and restores ingredient quantity once per line of the same good", async () => {
    const unique = new Types.ObjectId().toString();
    const business = await createTestBusiness({
      tradeName: `Stock-${unique}`,
      legalName: `Stock LLC ${unique}`,
      email: `stock-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-STOCK-${unique}`,
      currencyTrade: "USD",
      address: addr,
    });
    const supplier = await Supplier.create({
      businessId: business._id,
      tradeName: "Mill",
      legalName: "Mill LLC",
      email: `mill-${unique}@test.com`,
      phoneNumber: "9999999999",
      taxNumber: `SUP-${unique}`,
      currentlyInUse: true,
      address: addr,
    });
    const supplierGood = await SupplierGood.create({
      businessId: business._id,
      supplierId: supplier._id,
      name: "Flour",
      keyword: "flour",
      mainCategory: "Food",
      currentlyInUse: true,
      measurementUnit: "kg",
      pricePerMeasurementUnit: 3,
      parLevel: 10,
    });
    const inventory = await Inventory.create({
      businessId: business._id,
      setFinalCount: false,
      inventoryGoods: [
        {
          supplierGoodId: supplierGood._id,
          dynamicSystemCount: 10,
          monthlyCounts: [],
        },
      ],
    });
    const good = await BusinessGood.create({
      businessId: business._id,
      name: "Burger",
      keyword: "burger",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 18,
      costPrice: 4,
      ingredients: [
        {
          supplierGoodId: supplierGood._id,
          measurementUnit: "kg",
          requiredQuantity: 2,
        },
      ],
    });

    const move = async (direction: "add" | "remove") => {
      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        const result = await updateDynamicCountSupplierGood(
          [good._id, good._id],
          direction,
          session,
        );
        if (result !== true) {
          await session.abortTransaction();
          return result;
        }
        await session.commitTransaction();
        return result;
      } finally {
        session.endSession();
      }
    };

    expect(await move("remove")).toBe(true);
    const afterSend = await Inventory.findById(inventory._id).lean();
    expect(afterSend?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(6);

    expect(await move("add")).toBe(true);
    const afterCancel = await Inventory.findById(inventory._id).lean();
    expect(afterCancel?.inventoryGoods?.[0]?.dynamicSystemCount).toBe(10);
  });
});
