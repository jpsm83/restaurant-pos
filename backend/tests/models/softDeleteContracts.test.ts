import { beforeAll, describe, expect, it } from "vitest";
import { Types } from "mongoose";

import Business from "../../src/models/business.ts";
import BusinessGood from "../../src/models/businessGood.ts";
import Company from "../../src/models/company.ts";
import DailySalesReport from "../../src/models/dailySalesReport.ts";
import Employee from "../../src/models/employee.ts";
import MonthlyBusinessReport from "../../src/models/monthlyBusinessReport.ts";
import Owner from "../../src/models/owner.ts";
import Printer from "../../src/models/printer.ts";
import Promotion from "../../src/models/promotion.ts";
import Supplier from "../../src/models/supplier.ts";
import SalesInstance from "../../src/models/salesInstance.ts";
import SalesPoint from "../../src/models/salesPoint.ts";
import User from "../../src/models/user.ts";
import WeeklyBusinessReport from "../../src/models/weeklyBusinessReport.ts";
import { softDeleteBackfillModels } from "../../src/models/softDeleteBackfillModels.ts";

type IndexSpec = Record<string, unknown>;

function sameKey(
  a: Record<string, number> | undefined,
  b: Record<string, number>,
): boolean {
  if (!a) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return bKeys.every((k) => a[k] === b[k]);
}

function findIndex(
  indexes: IndexSpec[],
  key: Record<string, number>,
): IndexSpec | undefined {
  return indexes.find((ix) => sameKey(ix.key as Record<string, number> | undefined, key));
}

async function listIndexes(model: {
  syncIndexes: () => Promise<unknown>;
  collection: { listIndexes: () => { toArray: () => Promise<IndexSpec[]> } };
}) {
  await model.syncIndexes();
  return model.collection.listIndexes().toArray();
}

describe("Soft-delete contracts", () => {
  const activeOnly = { deleted: false };

  const partialUniqueIndexes: Array<{
    label: string;
    model: Parameters<typeof listIndexes>[0];
    key: Record<string, number>;
    partial: Record<string, unknown>;
  }> = [
    { label: "User email", model: User, key: { "personalDetails.email": 1 }, partial: activeOnly },
    { label: "Owner user", model: Owner, key: { userId: 1 }, partial: activeOnly },
    { label: "Company legalName", model: Company, key: { country: 1, legalName: 1 }, partial: { deleted: false, legalName: { $type: "string" } } },
    { label: "Company taxNumber", model: Company, key: { country: 1, taxNumber: 1 }, partial: { deleted: false, taxNumber: { $type: "string" } } },
    { label: "Business taxNumber", model: Business, key: { taxNumber: 1 }, partial: { deleted: false, taxNumber: { $type: "string" } } },
    { label: "Employee taxNumber", model: Employee, key: { businessId: 1, taxNumber: 1 }, partial: { deleted: false, taxNumber: { $type: "string" } } },
    { label: "Employee user link", model: Employee, key: { businessId: 1, userId: 1 }, partial: activeOnly },
    { label: "Supplier legalName", model: Supplier, key: { businessId: 1, legalName: 1 }, partial: activeOnly },
    { label: "Supplier email", model: Supplier, key: { businessId: 1, email: 1 }, partial: activeOnly },
    { label: "Supplier taxNumber", model: Supplier, key: { businessId: 1, taxNumber: 1 }, partial: activeOnly },
    { label: "Printer alias", model: Printer, key: { businessId: 1, printerAlias: 1 }, partial: activeOnly },
    { label: "Printer ip", model: Printer, key: { businessId: 1, ipAddress: 1 }, partial: activeOnly },
    { label: "Promotion name", model: Promotion, key: { businessId: 1, promotionName: 1 }, partial: activeOnly },
    { label: "Business good name", model: BusinessGood, key: { businessId: 1, name: 1 }, partial: activeOnly },
    { label: "Sales point name", model: SalesPoint, key: { businessId: 1, salesPointName: 1 }, partial: activeOnly },
    { label: "Daily report reference", model: DailySalesReport, key: { businessId: 1, dailyReferenceNumber: 1 }, partial: activeOnly },
    { label: "Daily report work day", model: DailySalesReport, key: { businessId: 1, workDay: 1 }, partial: { deleted: false, workDay: { $type: "string" } } },
    { label: "Weekly report", model: WeeklyBusinessReport, key: { businessId: 1, weekReference: 1 }, partial: activeOnly },
    { label: "Monthly report", model: MonthlyBusinessReport, key: { businessId: 1, monthReference: 1 }, partial: activeOnly },
  ];

  beforeAll(async () => {
    await Promise.all(
      [...new Set(partialUniqueIndexes.map((entry) => entry.model))].map((model) =>
        model.syncIndexes(),
      ),
    );
  });

  it("enforces an active-only partial unique index for every affected key", async () => {
    for (const entry of partialUniqueIndexes) {
      const indexes = await listIndexes(entry.model);
      const match = findIndex(indexes, entry.key);
      expect(match?.unique, entry.label).toBe(true);
      expect(match?.partialFilterExpression, entry.label).toEqual(entry.partial);
    }
  });

  it("hides soft-deleted Owners and Companies from ordinary reads", async () => {
    const activeUserId = new Types.ObjectId();
    const deletedUserId = new Types.ObjectId();
    const activeOwner = await Owner.create({
      userId: activeUserId,
      country: "Spain",
    });
    const deletedOwner = await Owner.create({
      userId: deletedUserId,
      country: "Spain",
      deleted: true,
      deletedAt: new Date(),
    });
    await Company.create({
      ownerId: activeOwner._id,
      country: "Spain",
      legalName: "Active Taxpayer SL",
    });
    await Company.create({
      ownerId: deletedOwner._id,
      country: "Spain",
      legalName: "Deleted Taxpayer SL",
      deleted: true,
      deletedAt: new Date(),
    });

    const owners = await Owner.find({
      userId: { $in: [activeUserId, deletedUserId] },
    });
    expect(owners.map((owner) => owner._id.toString())).toEqual([
      activeOwner._id.toString(),
    ]);
    const companies = await Company.find({ country: "Spain" });
    expect(companies.map((company) => company.legalName)).toEqual([
      "Active Taxpayer SL",
    ]);

    const allOwners = await Owner.find({
      userId: { $in: [activeUserId, deletedUserId] },
    }).setOptions({ includeDeleted: true });
    expect(allOwners).toHaveLength(2);
    const allCompanies = await Company.find({ country: "Spain" }).setOptions({
      includeDeleted: true,
    });
    expect(allCompanies).toHaveLength(2);
  });

  it("lets a soft-deleted Owner release its User for a replacement Owner", async () => {
    const userId = new Types.ObjectId();
    const deletedOwner = await Owner.create({
      userId,
      country: "Spain",
      deleted: true,
      deletedAt: new Date(),
    });

    const replacement = await Owner.create({ userId, country: "Spain" });

    expect(replacement._id.toString()).not.toBe(deletedOwner._id.toString());
    const active = await Owner.findOne({ userId });
    expect(active?._id.toString()).toBe(replacement._id.toString());
  });

  it("keeps the sales-instance payment id unique across active and deleted rows", async () => {
    const indexes = await listIndexes(SalesInstance);
    const paymentIndexes = indexes.filter((ix) =>
      sameKey(ix.key as Record<string, number> | undefined, { paymentId: 1 }),
    );
    expect(paymentIndexes.some((ix) => ix.unique === true)).toBe(true);
    for (const ix of paymentIndexes) {
      expect(ix.partialFilterExpression).toBeUndefined();
    }
  });

  it("keeps backfill coverage aligned with the full soft-delete model set", () => {
    const labels = softDeleteBackfillModels.map(({ label }) => label).sort();
    expect(labels).toEqual([
      "Batch",
      "Business",
      "BusinessGood",
      "ChoiceGroup",
      "Company",
      "DailySalesReport",
      "Employee",
      "Inventory",
      "MonthlyBusinessReport",
      "Notification",
      "Order",
      "Owner",
      "Payment",
      "Printer",
      "Promotion",
      "Purchase",
      "Rating",
      "Reservation",
      "SalesInstance",
      "SalesPoint",
      "Schedule",
      "Subcategory",
      "Supplier",
      "SupplierGood",
      "User",
      "WeeklyBusinessReport",
    ]);
  });
});
