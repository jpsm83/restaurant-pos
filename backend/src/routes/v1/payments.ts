/**
 * Payments Routes — record a settlement payment against a staff tab's bill.
 *
 * The body is a strict zod DTO (`recordPaymentBodySchema`) limited to the
 * client-settable fields; the Business, the employee who took it, the capacity,
 * the settled status and the moment taken are server-owned and rejected if
 * supplied. Business rules — the on-duty employee guard, the staff-tab cash
 * rule, the method type/branch pairing, the outstanding balance and the
 * close-when-covered transition — stay in the domain and route as named checks.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import {
  recordPaymentBodySchema,
  type RecordPaymentBody,
} from "restaurant-pos-packages/schemas/payment";

import { createAuthHook } from "../../auth/middleware.ts";
import getEffectiveUserRoleAtTime from "../../auth/getEffectiveUserRoleAtTime.ts";
import { runTxnWithTransientRetry } from "../../mongo/runTxnWithTransientRetry.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import SalesInstance from "../../models/salesInstance.ts";
import recordPayment, {
  type RecordPaymentResult,
} from "../../payments/recordPayment.ts";
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized,
  type AppError,
} from "../../errors/appError.ts";

function paymentFailure(result: Extract<RecordPaymentResult, { ok: false }>): AppError {
  switch (result.reason) {
    case "not_found":
      return notFound("SalesInstance not found!");
    case "closed":
      return conflict("SalesInstance is closed!");
    case "cash_not_staff_tab":
      return badRequest("Cash can only be recorded on a staff tab.");
    case "not_staff_tab":
      return conflict(
        "Only an employee-opened staff tab can be settled with a recorded payment.",
      );
    case "invalid_method":
      return badRequest(result.detail ?? "Invalid payment method!");
    case "close_failed":
      return conflict("Failed to close sales instance!");
  }
}

export const paymentsRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: RecordPaymentBody }>(
    "/",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: recordPaymentBodySchema },
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const takenByUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId, paymentMethodType, methodBranch, amount } =
        req.body;

      const scoped = (await SalesInstance.findOne(
        withSoftDeleteFilter({ _id: salesInstanceId }),
      )
        .select("businessId")
        .lean()) as { businessId: Types.ObjectId } | null;
      if (!scoped) {
        throw notFound("SalesInstance not found!");
      }

      const onDuty =
        (await getEffectiveUserRoleAtTime({
          userId: takenByUserId,
          businessId: scoped.businessId,
        })) === "employee";
      if (!onDuty) {
        throw forbidden(
          "You must be an on-duty employee to record a payment on a staff tab.",
        );
      }

      const result = await runTxnWithTransientRetry(async (session) => {
        const recorded = await recordPayment({
          salesInstanceId: new Types.ObjectId(salesInstanceId),
          paymentMethodType,
          methodBranch,
          amount,
          takenByUserId,
          session,
        });

        if (!recorded.ok) {
          throw paymentFailure(recorded);
        }

        return { type: "commit" as const, value: recorded };
      });

      return reply.code(201).send({
        payment: result.value.payment,
        totalNetOwed: result.value.totalNetOwed,
        totalSettled: result.value.totalSettled,
        outstandingBalance: result.value.outstandingBalance,
        salesInstanceClosed: result.value.salesInstanceClosed,
      });
    },
  );
};
