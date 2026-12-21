/**
 * Request-bill act: an on-duty employee moves an employee-opened staff tab
 * from Occupied to Bill and, on the first bill request (or a legacy Bill row
 * with no number), assigns the next lifelong per-Business bill number and
 * returns the original required-content customer bill. A repeat request keeps
 * the same number and returns the current live content marked as a reprint.
 * A Closed or non-staff tab is refused. The client never sets the instance
 * status, bill number, or snapshot fields; this act is the only path into Bill.
 */
import type { ClientSession, Types } from "mongoose";
import type { ICustomerBill } from "restaurant-pos-packages/interfaces/ICustomerBill";
import SalesInstance from "../models/salesInstance.ts";
import { withSoftDeleteFilter } from "../models/softDelete.ts";
import { allocateDocumentNumber } from "../documents/documentSequence.ts";
import { buildCustomerBill } from "../documents/buildCustomerBill.ts";
import { isOnDutyEmployee, lockStaffTab } from "./lockStaffTab.ts";

export interface RequestBillParams {
  salesInstanceId: Types.ObjectId;
  actorUserId: Types.ObjectId;
  session: ClientSession;
  now?: Date;
}

export type RequestBillResult =
  | {
      ok: true;
      salesInstanceId: Types.ObjectId;
      salesInstanceStatus: "Bill";
      bill: ICustomerBill;
    }
  | {
      ok: false;
      reason:
        | "not_found"
        | "not_on_duty"
        | "closed"
        | "not_staff_tab"
        | "invalid_status";
    };

export default async function requestBill(
  params: RequestBillParams,
): Promise<RequestBillResult> {
  const { session, salesInstanceId, actorUserId } = params;
  const now = params.now ?? new Date();

  const instance = await lockStaffTab({ salesInstanceId, session, now });

  if (!instance) return { ok: false, reason: "not_found" };

  const onDuty = await isOnDutyEmployee({
    userId: actorUserId,
    businessId: instance.businessId,
    now,
    session,
  });
  if (!onDuty) return { ok: false, reason: "not_on_duty" };

  if (instance.salesInstanceStatus === "Closed") {
    return { ok: false, reason: "closed" };
  }
  if (instance.openedAsRole !== "employee") {
    return { ok: false, reason: "not_staff_tab" };
  }
  if (
    instance.salesInstanceStatus !== "Bill" &&
    instance.salesInstanceStatus !== "Occupied"
  ) {
    return { ok: false, reason: "invalid_status" };
  }

  const assigningBill = instance.billNumber == null;
  const stampingRequestTime = assigningBill || instance.billRequestedAt == null;
  let billNumber = instance.billNumber;
  let billRequestedAt = instance.billRequestedAt;
  if (billNumber == null) {
    billNumber = await allocateDocumentNumber({
      businessId: instance.businessId,
      kind: "bill",
      session,
    });
  }
  billRequestedAt ??= now;

  if (instance.salesInstanceStatus === "Occupied") {
    const moved = await SalesInstance.updateOne(
      withSoftDeleteFilter({
        _id: instance._id,
        salesInstanceStatus: "Occupied",
      }),
      {
        $set: {
          salesInstanceStatus: "Bill",
          ...(stampingRequestTime
            ? {
                ...(assigningBill ? { billNumber } : {}),
                billRequestedAt,
              }
            : {}),
        },
      },
      { session },
    );
    if (moved.modifiedCount !== 1) {
      throw new Error("Failed to move sales instance to Bill!");
    }
  } else if (stampingRequestTime) {
    // Pre-existing Bill row without a number or request timestamp: stamp the
    // server-owned identity in place so later reprints keep a stable issue time.
    const numbered = await SalesInstance.updateOne(
      withSoftDeleteFilter({
        _id: instance._id,
        ...(assigningBill ? { billNumber: null } : {}),
      }),
      {
        $set: {
          ...(assigningBill ? { billNumber } : {}),
          billRequestedAt,
        },
      },
      { session },
    );
    if (numbered.modifiedCount !== 1) {
      throw new Error(
        assigningBill
          ? "Failed to assign bill number!"
          : "Failed to stamp bill request time!",
      );
    }
  }

  const bill = await buildCustomerBill({
    salesInstance: {
      _id: instance._id,
      businessId: instance.businessId,
      salesPointId: instance.salesPointId,
      billNumber,
      billRequestedAt,
    },
    copyKind: assigningBill ? "original" : "reprint",
    session,
  });

  return {
    ok: true,
    salesInstanceId: instance._id,
    salesInstanceStatus: "Bill",
    bill,
  };
}
