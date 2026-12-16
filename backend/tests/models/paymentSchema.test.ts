import { describe, it, expect } from "vitest";
import { Types } from "mongoose";
import Payment from "../../src/models/payment.ts";

function paymentDoc(overrides: Record<string, unknown> = {}) {
  return new Payment({
    businessId: new Types.ObjectId(),
    salesInstanceId: new Types.ObjectId(),
    paymentMethodType: "Card",
    methodBranch: "Visa",
    amount: 20,
    takenByUserId: new Types.ObjectId(),
    takenAt: new Date(),
    ...overrides,
  });
}

describe("Payment schema", () => {
  it("defaults to an employee-taken settled payment", async () => {
    const doc = paymentDoc();
    await expect(doc.validate()).resolves.toBeUndefined();
    expect(doc.takenByCapacity).toBe("employee");
    expect(doc.status).toBe("settled");
  });

  it("can express a customer capacity for self-service payments", async () => {
    const doc = paymentDoc({ takenByCapacity: "customer" });
    await expect(doc.validate()).resolves.toBeUndefined();
  });

  it("rejects an unknown capacity, status, method type, or branch", async () => {
    await expect(
      paymentDoc({ takenByCapacity: "manager" }).validate(),
    ).rejects.toThrow();
    await expect(paymentDoc({ status: "pending" }).validate()).rejects.toThrow();
    await expect(
      paymentDoc({ paymentMethodType: "Crypto", methodBranch: "Bitcoin" }).validate(),
    ).rejects.toThrow();
    await expect(
      paymentDoc({
        paymentMethodType: "Card",
        methodBranch: "Not A Real Branch",
      }).validate(),
    ).rejects.toThrow();
  });
});
