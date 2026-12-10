/**
 * Soft-delete rail helpers — mark and clear (reactivate) pair.
 */
import { describe, expect, it } from "vitest";
import { Types } from "mongoose";

import BusinessGood from "../../src/models/businessGood.ts";
import {
  clearDeletedById,
  markAsDeletedById,
} from "../../src/models/softDelete.ts";
import {
  createTestBusiness,
  createTestBusinessGood,
  createTestOwnerCompany,
} from "../helpers/fixtures.ts";

describe("soft-delete mark/clear helpers", () => {
  it("clears the marker, timestamp, and deletedBy on a soft-deleted row", async () => {
    const owner = await createTestOwnerCompany();
    const business = await createTestBusiness({
      companyId: owner.company._id,
      tradeName: "Soft Delete Venue",
      legalName: "Soft Delete Venue LLC",
      email: "soft-delete@venue.com",
      phoneNumber: "5550009999",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "Los Angeles",
        street: "Main St",
        buildingNumber: "1",
        postCode: "90001",
      },
    });
    const good = await createTestBusinessGood({
      businessId: business._id,
      subcategoryId: new Types.ObjectId(),
      name: "Restore Me",
    });
    const actorId = new Types.ObjectId().toString();

    expect(await markAsDeletedById(BusinessGood, String(good._id), {
      deletedBy: actorId,
    })).toBe(true);

    const deleted = await BusinessGood.findById(good._id)
      .setOptions({ includeDeleted: true })
      .lean();
    expect(deleted?.deleted).toBe(true);
    expect(deleted?.deletedAt).toBeInstanceOf(Date);
    expect(String(deleted?.deletedBy)).toBe(actorId);

    expect(await clearDeletedById(BusinessGood, String(good._id))).toBe(true);

    const restored = await BusinessGood.findById(good._id).lean();
    expect(restored?.deleted).toBe(false);
    expect(restored?.deletedAt).toBeUndefined();
    expect(restored?.deletedBy).toBeUndefined();
  });

  it("returns false when the row is already active", async () => {
    const owner = await createTestOwnerCompany();
    const business = await createTestBusiness({
      companyId: owner.company._id,
      tradeName: "Active Soft Delete Venue",
      legalName: "Active Soft Delete Venue LLC",
      email: "active-soft-delete@venue.com",
      phoneNumber: "5550008888",
      taxNumber: `TAX-${new Types.ObjectId()}`,
      currencyTrade: "USD",
      address: {
        country: "USA",
        state: "CA",
        city: "Los Angeles",
        street: "Main St",
        buildingNumber: "2",
        postCode: "90001",
      },
    });
    const good = await createTestBusinessGood({
      businessId: business._id,
      subcategoryId: new Types.ObjectId(),
      name: "Still Active",
    });

    expect(await clearDeletedById(BusinessGood, String(good._id))).toBe(false);
  });
});
