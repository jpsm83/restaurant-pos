import { beforeAll, describe, expect, it } from "vitest";
import { Types } from "mongoose";

import Business from "../../src/models/business.ts";
import Company from "../../src/models/company.ts";
import Employee from "../../src/models/employee.ts";
import Owner from "../../src/models/owner.ts";
import User from "../../src/models/user.ts";
import ownerCompanyCreation, {
  type BusinessCreationInput,
  type OwnerCompanyCreationInput,
} from "../../src/owners/ownerCompanyCreation.ts";
import {
  fakeAddress,
  fakeCompany,
  fakeOwner,
} from "../helpers/fixtures.ts";

async function createUser(label: string) {
  return User.create({
    personalDetails: {
      username: `owner-${label}`,
      email: `owner-${label}@example.com`,
      password: "hashed-password",
      idType: "Passport",
      idNumber: `OWNER-${label}`,
      address: fakeAddress(),
      firstName: "Owner",
      lastName: label,
      nationality: "Spain",
      gender: "Other",
      birthDate: new Date("1990-01-01"),
      phoneNumber: "600000000",
    },
  });
}

function venue(
  country: string,
  businessId = new Types.ObjectId(),
): BusinessCreationInput {
  return {
    _id: businessId,
    tradeName: "Test Venue",
    currencyTrade: "EUR",
    country,
  };
}

describe("ownerCompanyCreation", () => {
  beforeAll(async () => {
    await Promise.all([Owner.syncIndexes(), Company.syncIndexes()]);
  });

  it("creates the Owner, Company, and Business in one call", async () => {
    const user = await createUser("creates-all");

    const result = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });

    expect(result.owner.userId.toString()).toBe(user._id.toString());
    expect(result.owner.country).toBe("Spain");
    expect(result.owner.subscription).toBe("Free");
    expect(result.company.ownerId.toString()).toBe(result.owner._id.toString());
    expect(result.company.country).toBe("Spain");
    expect(result.business.companyId?.toString()).toBe(
      result.company._id.toString(),
    );

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(Company.countDocuments({ ownerId: result.owner._id })).resolves.toBe(1);
    await expect(Business.countDocuments({ _id: result.business._id })).resolves.toBe(1);
    await expect(Employee.countDocuments({ userId: user._id })).resolves.toBe(0);
    await expect(
      Employee.countDocuments({ businessId: result.business._id }),
    ).resolves.toBe(0);
  });

  it("creates a draft Business with only the minimum onboarding set", async () => {
    const user = await createUser("draft-venue");
    const businessId = new Types.ObjectId();

    const result = await ownerCompanyCreation({
      userId: user._id,
      business: {
        _id: businessId,
        tradeName: "Draft Venue",
        currencyTrade: "USD",
        country: "USA",
      },
    });

    expect(result.business.tradeName).toBe("Draft Venue");
    expect(result.business.currencyTrade).toBe("USD");
    expect(result.business.address?.country).toBe("USA");
    expect(result.business.legalName).toBeUndefined();
    expect(result.business.taxNumber).toBeUndefined();
    expect(result.business.email).toBeUndefined();
    expect(result.business.phoneNumber).toBeUndefined();
    expect(result.company.legalName).toBeUndefined();
    expect(result.company.taxNumber).toBeUndefined();
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(Company.countDocuments({ ownerId: result.owner._id })).resolves.toBe(1);
  });

  it("ignores fields outside the draft onboarding allowlist", async () => {
    const user = await createUser("allowlist");
    const businessId = new Types.ObjectId();

    const result = await ownerCompanyCreation({
      userId: user._id,
      business: {
        _id: businessId,
        tradeName: "Allowlisted Venue",
        currencyTrade: "USD",
        country: "USA",
        legalName: "Legacy Legal Name",
        taxNumber: "LEGACY-TAX",
        timezone: "America/New_York",
        averageRating: 5,
        ratingCount: 10,
        email: "legacy@example.com",
        phoneNumber: "600000000",
        contactVerificationToken: "legacy-token",
        contactVerificationTokenExpires: new Date("2030-01-01"),
        contactVerificationRequestedAt: new Date("2029-01-01"),
        address: {
          country: "Canada",
          city: "Toronto",
        },
      } as BusinessCreationInput,
    });

    expect(result.business.tradeName).toBe("Allowlisted Venue");
    expect(result.business.currencyTrade).toBe("USD");
    expect(result.business.address?.country).toBe("USA");
    expect(result.business.address?.city).toBeUndefined();

    const stored = await Business.findById(businessId).lean();
    expect(stored).toMatchObject({
      tradeName: "Allowlisted Venue",
      currencyTrade: "USD",
      address: { country: "USA" },
    });
    for (const field of [
      "legalName",
      "taxNumber",
      "timezone",
      "averageRating",
      "ratingCount",
      "email",
      "phoneNumber",
      "contactVerificationToken",
      "contactVerificationTokenExpires",
      "contactVerificationRequestedAt",
    ]) {
      expect(
        (stored as Record<string, unknown> | null)?.[field],
        field,
      ).toBeUndefined();
    }
  });

  it.each([
    ["unsupported", "BTC"],
    ["empty", ""],
    ["whitespace", "   "],
    ["padded", " USD "],
  ])(
    "refuses the %s currency before writing anything",
    async (label, currencyTrade) => {
      const user = await createUser(`bad-currency-${label}`);

      await expect(
        ownerCompanyCreation({
          userId: user._id,
          business: {
            ...venue("Spain"),
            currencyTrade,
          },
        }),
      ).rejects.toMatchObject({ code: "currency-unsupported" });

      await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(0);
      await expect(Company.countDocuments()).resolves.toBe(0);
      await expect(Business.countDocuments()).resolves.toBe(0);
    },
  );

  it("is idempotent for the first venue when called again with the same Business id", async () => {
    const user = await createUser("idempotent");
    const businessId = new Types.ObjectId();

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });
    const second = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });

    expect(second.owner._id.toString()).toBe(first.owner._id.toString());
    expect(second.company._id.toString()).toBe(first.company._id.toString());
    expect(second.business._id.toString()).toBe(first.business._id.toString());
    expect(second.business.tradeName).toBe("Test Venue");
    expect(second.business.currencyTrade).toBe("EUR");
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(Company.countDocuments({ ownerId: first.owner._id })).resolves.toBe(1);
    await expect(Business.countDocuments({ _id: businessId })).resolves.toBe(1);
  });

  it("rejects a changed trade name on a replay as a payload mismatch and changes nothing", async () => {
    const user = await createUser("idempotent-changed-trade-name");
    const businessId = new Types.ObjectId();

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: { ...venue("Spain", businessId), tradeName: "Renamed Venue" },
      }),
    ).rejects.toMatchObject({ code: "payload-mismatch" });

    const stored = await Business.findById(businessId).lean();
    expect(stored?.tradeName).toBe("Test Venue");
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(1);
    await expect(Business.countDocuments({})).resolves.toBe(1);
  });

  it("rejects a changed supported currency on a replay as a payload mismatch", async () => {
    const user = await createUser("idempotent-changed-currency");
    const businessId = new Types.ObjectId();

    await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: { ...venue("Spain", businessId), currencyTrade: "USD" },
      }),
    ).rejects.toMatchObject({ code: "payload-mismatch" });

    const stored = await Business.findById(businessId).lean();
    expect(stored?.currencyTrade).toBe("EUR");
  });

  it("rejects a changed country on a replay as a payload mismatch", async () => {
    const user = await createUser("idempotent-changed-country");
    const businessId = new Types.ObjectId();

    await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("France", businessId),
      }),
    ).rejects.toMatchObject({ code: "payload-mismatch" });

    const stored = await Business.findById(businessId).lean();
    expect(stored?.address?.country).toBe("Spain");
  });

  it("rejects a different Company id on a replay as a business-other-company conflict", async () => {
    const user = await createUser("idempotent-changed-company");
    const businessId = new Types.ObjectId();

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });
    const otherCompany = await Company.create({
      ownerId: first.owner._id,
      country: "Spain",
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain", businessId),
        companyId: otherCompany._id,
      }),
    ).rejects.toMatchObject({ code: "business-other-company" });

    const stored = await Business.findById(businessId).lean();
    expect(stored?.companyId?.toString()).toBe(first.company._id.toString());
  });

  it("rejects changed Company identity fields on a replay as a payload mismatch", async () => {
    const user = await createUser("idempotent-changed-company-fields");
    const businessId = new Types.ObjectId();

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
      company: { legalName: "Taxpayer SL", taxNumber: "ES-123" },
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain", businessId),
        company: { legalName: "Other SL", taxNumber: "ES-123" },
      }),
    ).rejects.toMatchObject({ code: "payload-mismatch" });

    const storedCompany = await Company.findById(first.company._id).lean();
    expect(storedCompany?.legalName).toBe("Taxpayer SL");
    const storedBusiness = await Business.findById(businessId).lean();
    expect(storedBusiness?.companyId?.toString()).toBe(
      first.company._id.toString(),
    );
  });

  it("rejects a replay that omits Company identity fields as a payload mismatch", async () => {
    const user = await createUser("idempotent-omitted-company-fields");
    const businessId = new Types.ObjectId();

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
      company: { legalName: "Taxpayer SL", taxNumber: "ES-123" },
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain", businessId),
      }),
    ).rejects.toMatchObject({ code: "payload-mismatch" });

    const storedCompany = await Company.findById(first.company._id).lean();
    expect(storedCompany?.legalName).toBe("Taxpayer SL");
    expect(storedCompany?.taxNumber).toBe("ES-123");
  });

  it("refuses an unsupported currency on a replay without changing the existing venue", async () => {
    const user = await createUser("idempotent-bad-currency");
    const businessId = new Types.ObjectId();

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain", businessId),
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: {
          ...venue("Spain", businessId),
          currencyTrade: "BTC",
        },
      }),
    ).rejects.toMatchObject({ code: "currency-unsupported" });

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(1);
    const stored = await Business.findById(businessId).lean();
    expect(stored?.currencyTrade).toBe("EUR");
  });

  it("rejects both Company choices before writing anything", async () => {
    const user = await createUser("both-company-choices");

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain"),
        companyId: new Types.ObjectId(),
        company: { legalName: "Taxpayer SL", taxNumber: "ES-123" },
      } as unknown as OwnerCompanyCreationInput),
    ).rejects.toMatchObject({ code: "company-choice-conflict" });

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(0);
    await expect(Company.countDocuments()).resolves.toBe(0);
    await expect(Business.countDocuments()).resolves.toBe(0);
  });

  it("rejects a later venue with no Company choice and persists nothing", async () => {
    const user = await createUser("no-company-choice");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain"),
      }),
    ).rejects.toMatchObject({ code: "company-choice-required" });

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(1);
    await expect(Business.countDocuments({})).resolves.toBe(1);
  });

  it("forms a new Company for a later venue when an empty Company payload is supplied", async () => {
    const user = await createUser("explicit-empty-company");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });
    const second = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: {},
    });

    expect(second.owner._id.toString()).toBe(first.owner._id.toString());
    expect(second.company._id.toString()).not.toBe(first.company._id.toString());
    expect(second.company.legalName).toBeUndefined();
    expect(second.company.taxNumber).toBeUndefined();
    expect(second.business.companyId?.toString()).toBe(
      second.company._id.toString(),
    );
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(2);
  });

  it("forms a new Company for a later venue with a legal name and tax number", async () => {
    const user = await createUser("later-new-company");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });
    const second = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: { legalName: "Other SL", taxNumber: "ES-456" },
    });

    expect(second.company._id.toString()).not.toBe(first.company._id.toString());
    expect(second.company.legalName).toBe("Other SL");
    expect(second.company.taxNumber).toBe("ES-456");
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(2);
  });

  it("forms a new Company for a later venue with blank legal name and tax number", async () => {
    const user = await createUser("blank-company-identity");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });
    const second = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: { legalName: "   ", taxNumber: "" },
    });

    expect(second.company._id.toString()).not.toBe(first.company._id.toString());
    expect(second.company.legalName).toBeUndefined();
    expect(second.company.taxNumber).toBeUndefined();
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(2);
  });

  it("allows omitting the Company choice for an Owner that has no Company", async () => {
    const user = await createUser("empty-owner");
    await Owner.create({ userId: user._id, country: "Spain" });

    const result = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });

    expect(result.company.country).toBe("Spain");
    await expect(
      Company.countDocuments({ ownerId: result.owner._id }),
    ).resolves.toBe(1);
    await expect(Business.countDocuments({})).resolves.toBe(1);
  });

  it("accepts an existing Company owned by the same Owner", async () => {
    const user = await createUser("join-company");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: { legalName: "Taxpayer SL", taxNumber: "ES-123" },
    });
    const second = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      companyId: first.company._id,
    });

    expect(second.owner._id.toString()).toBe(first.owner._id.toString());
    expect(second.company._id.toString()).toBe(first.company._id.toString());
    expect(second.company.legalName).toBe("Taxpayer SL");
    expect(second.business.companyId?.toString()).toBe(
      first.company._id.toString(),
    );
    await expect(Company.countDocuments({ ownerId: first.owner._id })).resolves.toBe(1);
  });

  it("lets one Owner add venues to either of two Companies in the portfolio country", async () => {
    const user = await createUser("multi-company-portfolio");

    const companyA = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: { legalName: "Company A SL", taxNumber: "ES-A" },
    });
    const companyB = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: { legalName: "Company B SL", taxNumber: "ES-B" },
    });
    const joinedA = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      companyId: companyA.company._id,
    });
    const joinedB = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      companyId: companyB.company._id,
    });

    expect(joinedA.owner._id.toString()).toBe(companyA.owner._id.toString());
    expect(joinedB.owner._id.toString()).toBe(companyA.owner._id.toString());
    expect(companyA.business.companyId?.toString()).toBe(
      companyA.company._id.toString(),
    );
    expect(companyB.business.companyId?.toString()).toBe(
      companyB.company._id.toString(),
    );
    expect(joinedA.company._id.toString()).toBe(
      companyA.company._id.toString(),
    );
    expect(joinedA.company.legalName).toBe("Company A SL");
    expect(joinedA.company.taxNumber).toBe("ES-A");
    expect(joinedA.business.companyId?.toString()).toBe(
      companyA.company._id.toString(),
    );
    expect(joinedB.company._id.toString()).toBe(
      companyB.company._id.toString(),
    );
    expect(joinedB.company.legalName).toBe("Company B SL");
    expect(joinedB.company.taxNumber).toBe("ES-B");
    expect(joinedB.business.companyId?.toString()).toBe(
      companyB.company._id.toString(),
    );

    const businessIds = [
      companyA.business._id,
      companyB.business._id,
      joinedA.business._id,
      joinedB.business._id,
    ];
    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: companyA.owner._id }),
    ).resolves.toBe(2);
    await expect(
      Business.countDocuments({ _id: { $in: businessIds } }),
    ).resolves.toBe(4);
    await expect(Employee.countDocuments({ userId: user._id })).resolves.toBe(0);
    await expect(
      Employee.countDocuments({ businessId: { $in: businessIds } }),
    ).resolves.toBe(0);

    const owner = await Owner.findById(companyA.owner._id).lean();
    const companies = await Company.find({
      ownerId: companyA.owner._id,
    }).lean();
    const businesses = await Business.find({
      companyId: { $in: [companyA.company._id, companyB.company._id] },
    }).lean();
    expect(owner?.country).toBe("Spain");
    expect(companies.every((company) => company.country === "Spain")).toBe(true);
    expect(businesses).toHaveLength(4);
    expect(
      businesses.every((business) => business.address?.country === "Spain"),
    ).toBe(true);
  });

  it("refuses to adopt an existing Business that has no owning Company", async () => {
    const user = await createUser("orphan-business");
    const businessId = new Types.ObjectId();
    await Business.collection.insertOne({
      _id: businessId,
      tradeName: "Legacy Orphan",
      legalName: "Legacy Orphan LLC",
      email: "legacy-orphan@example.com",
      phoneNumber: "600000000",
      taxNumber: `TAX-ORPHAN-${businessId}`,
      currencyTrade: "EUR",
      address: fakeAddress(),
      deleted: false,
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain", businessId),
      }),
    ).rejects.toThrow(/without an owning Company/i);

    const stored = await Business.findById(businessId).lean();
    expect(stored?.companyId).toBeUndefined();
  });

  it("rolls the Owner and Company back when the Business cannot be created", async () => {
    const user = await createUser("rollback");
    const { tradeName: _tradeName, ...incompleteBusiness } = venue("Spain");

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: incompleteBusiness as BusinessCreationInput,
      }),
    ).rejects.toThrow();

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(0);
    await expect(Company.countDocuments({ country: "Spain" })).resolves.toBe(0);
    await expect(
      Business.countDocuments({ _id: incompleteBusiness._id }),
    ).resolves.toBe(0);
  });

  it("rejects a venue in a different country and rolls the Business back", async () => {
    const user = await createUser("country-mismatch");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("France"),
      }),
    ).rejects.toThrow(/portfolio country/i);

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(1);
    await expect(
      Business.countDocuments({ "address.country": "France" }),
    ).resolves.toBe(0);
  });

  it("accepts a later venue whose country differs only by case and reuses the Owner spelling", async () => {
    const user = await createUser("country-case-insensitive");
    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });

    const second = await ownerCompanyCreation({
      userId: user._id,
      business: {
        _id: new Types.ObjectId(),
        tradeName: "Second Venue",
        currencyTrade: "EUR",
        country: "  spain ",
      },
      company: {},
    });

    expect(second.owner.country).toBe("Spain");
    expect(second.company.country).toBe("Spain");
    expect(second.business.address?.country).toBe("Spain");
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(2);
  });

  it("rejects a Company whose country differs from the Owner portfolio", async () => {
    const user = await createUser("company-country");
    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });
    const foreignCompany = await Company.create({
      ownerId: first.owner._id,
      country: "Portugal",
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain"),
        companyId: foreignCompany._id,
      }),
    ).rejects.toThrow(/Company country/i);
  });

  it("rejects an unknown Company id as not found and persists nothing", async () => {
    const user = await createUser("unknown-company");

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain"),
        companyId: new Types.ObjectId(),
      }),
    ).rejects.toMatchObject({ code: "company-not-found" });

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(0);
    await expect(Company.countDocuments()).resolves.toBe(0);
    await expect(Business.countDocuments()).resolves.toBe(0);
  });

  it("rejects a duplicate Company identity and persists nothing new", async () => {
    const user = await createUser("duplicate-company-identity");

    const first = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
      company: { legalName: "Taxpayer SL", taxNumber: "ES-123" },
    });

    await expect(
      ownerCompanyCreation({
        userId: user._id,
        business: venue("Spain"),
        company: { legalName: "Taxpayer SL", taxNumber: "ES-999" },
      }),
    ).rejects.toMatchObject({ code: "company-duplicate" });

    await expect(Owner.countDocuments({ userId: user._id })).resolves.toBe(1);
    await expect(
      Company.countDocuments({ ownerId: first.owner._id }),
    ).resolves.toBe(1);
    await expect(Business.countDocuments({})).resolves.toBe(1);
  });

  it("rejects a Company that belongs to another Owner", async () => {
    const firstUser = await createUser("first-owner");
    const secondUser = await createUser("second-owner");

    await ownerCompanyCreation({
      userId: firstUser._id,
      business: venue("Spain"),
    });
    const second = await ownerCompanyCreation({
      userId: secondUser._id,
      business: venue("Spain"),
    });

    await expect(
      ownerCompanyCreation({
        userId: firstUser._id,
        business: venue("Spain"),
        companyId: second.company._id,
      }),
    ).rejects.toThrow(/does not belong/i);

    await expect(
      Business.countDocuments({ companyId: second.company._id }),
    ).resolves.toBe(1);
  });

  it("allows an incomplete draft Company", async () => {
    const user = await createUser("draft-company");

    const result = await ownerCompanyCreation({
      userId: user._id,
      business: venue("Spain"),
    });

    expect(result.company.legalName).toBeUndefined();
    expect(result.company.taxNumber).toBeUndefined();
  });

  it("keeps legal name and tax number unique among active Companies in the same country only when present", async () => {
    const owner = await Owner.create(
      fakeOwner(new Types.ObjectId().toString(), { country: "Spain" }),
    );
    const otherCountryOwner = await Owner.create(
      fakeOwner(new Types.ObjectId().toString(), { country: "Portugal" }),
    );

    await Company.create(
      fakeCompany(owner._id.toString(), {
        country: "Spain",
        legalName: "Taxpayer SL",
        taxNumber: "ES-123",
      }),
    );

    await expect(
      Company.create(
        fakeCompany(owner._id.toString(), {
          country: "Spain",
          legalName: "Taxpayer SL",
          taxNumber: "ES-999",
        }),
      ),
    ).rejects.toThrow();
    await expect(
      Company.create(
        fakeCompany(owner._id.toString(), {
          country: "Spain",
          legalName: "Another SL",
          taxNumber: "ES-123",
        }),
      ),
    ).rejects.toThrow();

    await expect(
      Company.create(
        fakeCompany(otherCountryOwner._id.toString(), {
          country: "Portugal",
          legalName: "Taxpayer SL",
          taxNumber: "ES-123",
        }),
      ),
    ).resolves.toBeDefined();

    await expect(
      Company.create({ ownerId: owner._id, country: "Spain" }),
    ).resolves.toBeDefined();
    await expect(
      Company.create({ ownerId: owner._id, country: "Spain" }),
    ).resolves.toBeDefined();
  });

  it("lets a soft-deleted Company release its legal name and tax number", async () => {
    const owner = await Owner.create(
      fakeOwner(new Types.ObjectId().toString(), { country: "Spain" }),
    );

    const deletedCompany = await Company.create({
      ...fakeCompany(owner._id.toString(), {
        country: "Spain",
        legalName: "Taxpayer SL",
        taxNumber: "ES-123",
      }),
      deleted: true,
      deletedAt: new Date(),
    });

    await expect(
      Company.create(
        fakeCompany(owner._id.toString(), {
          country: "Spain",
          legalName: "Taxpayer SL",
          taxNumber: "ES-123",
        }),
      ),
    ).resolves.toBeDefined();
    await expect(
      Company.findById(deletedCompany._id),
    ).resolves.toBeNull();
  });
});
