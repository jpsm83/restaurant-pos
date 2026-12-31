import { ClientSession } from "mongoose";
import SalesInstance from "../models/salesInstance.ts";
import { isTransientMongoClusterError } from "../mongo/transientClusterError.ts";
import type { StoredSalesInstance } from "./salesInstanceRecord.ts";

const createSalesInstance = async (
  newSalesInstanceObj: StoredSalesInstance,
  session: ClientSession
): Promise<StoredSalesInstance | string> => {
  try {
    const requiredKeys = [
      "dailyReferenceNumber",
      "salesPointId",
      "guests",
      "salesInstanceStatus",
      "businessId",
    ];

    for (const key of requiredKeys) {
      if (
        !(key in (newSalesInstanceObj as unknown as Record<string, unknown>))
      ) {
        return `${key} is missing!`;
      }
    }

    const newSalesInstance = await SalesInstance.create([newSalesInstanceObj], {
      session,
    });

    if (!newSalesInstance?.length) return "Create sales instance failed!";

    return newSalesInstance[0];
  } catch (error) {
    if (isTransientMongoClusterError(error)) {
      throw error;
    }
    return "Create sales instance failed! " + error;
  }
};

export default createSalesInstance;