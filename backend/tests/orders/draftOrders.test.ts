/**
 * Service tests for the draft order lifecycle (Phase 3.4, #391).
 *
 * These exercise `createDraftOrder`, `editDraftOrder`, `removeDraftOrder` and
 * `validateChoiceSelections` directly: a draft moves no stock and sits in no
 * batch, only a draft may be edited or removed, and choice selections are
 * validated against the groups the main good offers.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { Types } from "mongoose";
import createDraftOrder from "../../src/orders/createDraftOrder.ts";
import editDraftOrder from "../../src/orders/editDraftOrder.ts";
import removeDraftOrder from "../../src/orders/removeDraftOrder.ts";
import { validateChoiceSelections } from "../../src/businessGoods/choiceGroups.ts";
import { createTestBusiness } from "../helpers/fixtures.ts";
import Order from "../../src/models/order.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import ChoiceGroup from "../../src/models/choiceGroup.ts";
import updateDynamicCountSupplierGood from "../../src/inventories/updateDynamicCountSupplierGood.ts";

vi.mock("../../src/inventories/updateDynamicCountSupplierGood.ts", () => ({
  default: vi.fn(async () => true as const),
}));

const stockUpdate = vi.mocked(updateDynamicCountSupplierGood);

describe("Draft order services", () => {
  let businessId: Types.ObjectId;
  let otherBusinessId: Types.ObjectId;
  let salesInstanceId: Types.ObjectId;
  let goodId: Types.ObjectId;
  let requiredGroupId: Types.ObjectId;
  let optionalGroupId: Types.ObjectId;
  let creatorUserId: Types.ObjectId;

  const draft = () => ({
    businessGoodId: goodId,
    addOns: undefined,
    choiceSelections: [
      { choiceGroupId: requiredGroupId, choiceLabel: "Medium" },
    ],
    orderGrossPrice: 20,
    orderNetPrice: 20,
    orderCostPrice: 8,
    comments: "No sauce",
  });

  beforeEach(async () => {
    stockUpdate.mockClear();
    creatorUserId = new Types.ObjectId();

    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const business = await createTestBusiness({
      tradeName: `Svc-${unique}`,
      legalName: `Svc LLC ${unique}`,
      email: `svc-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-S-${unique}`,
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "LA",
        street: "Main",
        buildingNumber: "1",
        postCode: "90001",
      },
    });
    businessId = business._id;

    const other = await createTestBusiness({
      tradeName: `Svc-other-${unique}`,
      legalName: `Svc Other LLC ${unique}`,
      email: `svc-other-${unique}@restaurant.com`,
      phoneNumber: "1234567890",
      taxNumber: `TAX-SO-${unique}`,
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "LA",
        street: "Main",
        buildingNumber: "1",
        postCode: "90001",
      },
    });
    otherBusinessId = other._id;

    const salesPoint = await SalesPoint.create({
      businessId,
      salesPointName: "Main Counter",
      salesPointType: "Counter",
    });
    const salesInstance = await SalesInstance.create({
      businessId,
      salesPointId: salesPoint._id,
      dailyReferenceNumber: 1,
      guests: 2,
      salesInstanceStatus: "Occupied",
    });
    salesInstanceId = salesInstance._id;

    requiredGroupId = (
      await ChoiceGroup.create({
        businessId,
        name: "Doneness",
        required: true,
        choices: [{ label: "Rare" }, { label: "Medium" }, { label: "Well done" }],
      })
    )._id;

    optionalGroupId = (
      await ChoiceGroup.create({
        businessId,
        name: "Spice",
        required: false,
        choices: [{ label: "Mild" }, { label: "Hot" }],
      })
    )._id;

    const good = await BusinessGood.create({
      businessId,
      name: "Steak",
      keyword: "steak",
      mainCategory: "Food",
      onMenu: true,
      available: true,
      sellingPrice: 20,
      costPrice: 8,
      choiceGroupIds: [requiredGroupId, optionalGroupId],
    });
    goodId = good._id;
  });

  describe("createDraftOrder", () => {
    it("creates a Draft that moves no stock and sits in no batch", async () => {
      const result = await createDraftOrder({
        dailyReferenceNumber: 1,
        order: draft(),
        createdByUserId: creatorUserId,
        salesInstanceId,
        businessId,
      });

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.order.orderStatus).toBe("Draft");

      expect(stockUpdate).not.toHaveBeenCalled();

      const instance = await SalesInstance.findById(salesInstanceId).lean();
      expect(instance?.salesGroup ?? []).toEqual([]);

      const stored = await Order.findById(result.order._id).lean();
      expect(stored?.orderStatus).toBe("Draft");
      expect(stored?.choiceSelections).toEqual([
        { choiceGroupId: requiredGroupId, choiceLabel: "Medium" },
      ]);
      expect(stored?.comments).toBe("No sauce");
    });

    it("refuses a closed sales instance", async () => {
      await SalesInstance.updateOne(
        { _id: salesInstanceId },
        { $set: { salesInstanceStatus: "Closed" } },
      );

      const result = await createDraftOrder({
        dailyReferenceNumber: 1,
        order: draft(),
        createdByUserId: creatorUserId,
        salesInstanceId,
        businessId,
      });

      expect(result).toEqual({
        ok: false,
        reason: "invalid",
        detail: "SalesInstance is closed!",
      });
      expect(stockUpdate).not.toHaveBeenCalled();
    });

    it("refuses a good from another business", async () => {
      const foreignGood = await BusinessGood.create({
        businessId: otherBusinessId,
        name: "Foreign Steak",
        keyword: "foreign",
        mainCategory: "Food",
        onMenu: true,
        available: true,
        sellingPrice: 20,
        costPrice: 8,
      });

      const result = await createDraftOrder({
        dailyReferenceNumber: 1,
        order: { ...draft(), businessGoodId: foreignGood._id },
        createdByUserId: creatorUserId,
        salesInstanceId,
        businessId,
      });

      expect(result).toEqual({
        ok: false,
        reason: "invalid",
        detail: "BusinessGood not found for this business!",
      });
      expect(stockUpdate).not.toHaveBeenCalled();
    });
  });

  describe("editDraftOrder", () => {
    it("edits a draft and refuses a sent order", async () => {
      const created = await createDraftOrder({
        dailyReferenceNumber: 1,
        order: draft(),
        createdByUserId: creatorUserId,
        salesInstanceId,
        businessId,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const edited = await editDraftOrder({
        orderId: created.order._id,
        order: { ...draft(), comments: "Well done, no salt" },
        businessId,
        orderStatus: "Draft",
      });
      expect(edited.ok).toBe(true);
      expect(stockUpdate).not.toHaveBeenCalled();

      const stored = await Order.findById(created.order._id).lean();
      expect(stored?.comments).toBe("Well done, no salt");

      const refused = await editDraftOrder({
        orderId: created.order._id,
        order: draft(),
        businessId,
        orderStatus: "Sent",
      });
      expect(refused).toEqual({ ok: false, reason: "not_draft" });
    });
  });

  describe("removeDraftOrder", () => {
    it("hard-deletes a draft and leaves a sent order", async () => {
      const created = await createDraftOrder({
        dailyReferenceNumber: 1,
        order: draft(),
        createdByUserId: creatorUserId,
        salesInstanceId,
        businessId,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      const sent = await Order.create({
        businessId,
        businessGoodId: goodId,
        salesInstanceId,
        dailyReferenceNumber: 1,
        billingStatus: "Open",
        orderStatus: "Sent",
        orderGrossPrice: 20,
        orderNetPrice: 20,
        orderCostPrice: 8,
      });

      expect(await removeDraftOrder(created.order._id)).toEqual({ ok: true });
      expect(stockUpdate).not.toHaveBeenCalled();
      expect(
        await Order.findById(created.order._id).setOptions({ includeDeleted: true }).lean(),
      ).toBeNull();

      expect(await removeDraftOrder(sent._id)).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect(await Order.findById(sent._id).lean()).not.toBeNull();
    });
  });

  describe("validateChoiceSelections", () => {
    const selection = (groupId: Types.ObjectId, label: string) => ({
      choiceGroupId: groupId,
      choiceLabel: label,
    });

    it("accepts a required choice with an optional group empty", async () => {
      const result = await validateChoiceSelections({
        businessGoodId: goodId,
        businessId,
        selections: [selection(requiredGroupId, "Medium")],
      });
      expect(result).toBe(true);
    });

    it("rejects a missing required choice, a duplicate group, and an unknown label", async () => {
      expect(
        await validateChoiceSelections({
          businessGoodId: goodId,
          businessId,
          selections: [],
        }),
      ).toBe("Choice group 'Doneness' requires a choice!");

      expect(
        await validateChoiceSelections({
          businessGoodId: goodId,
          businessId,
          selections: [
            selection(requiredGroupId, "Rare"),
            selection(requiredGroupId, "Medium"),
          ],
        }),
      ).toBe("Only one choice per group is allowed!");

      expect(
        await validateChoiceSelections({
          businessGoodId: goodId,
          businessId,
          selections: [selection(requiredGroupId, "Raw")],
        }),
      ).toBe("Choice label 'Raw' is not offered by group 'Doneness'!");
    });

    it("rejects a group the good does not offer", async () => {
      const otherGroup = await ChoiceGroup.create({
        businessId,
        name: "Side",
        required: false,
        choices: [{ label: "Fries" }],
      });

      expect(
        await validateChoiceSelections({
          businessGoodId: goodId,
          businessId,
          selections: [selection(otherGroup._id, "Fries")],
        }),
      ).toBe("Choice group is not offered by this business good!");
    });
  });
});
