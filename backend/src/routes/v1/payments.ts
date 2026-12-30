/**
 * Payments Routes — record a settlement payment against a staff tab's bill.
 *
 * The body is a strict zod DTO (`recordPaymentBodySchema`) limited to the
 * client-settable fields; the Business, the employee who took it, the capacity,
 * the settled status and the moment taken are server-owned and rejected if
 * supplied. Business rules — the on-duty employee guard, the staff-tab cash
 * rule, the method type/branch pairing, tip and over-tender resolution, the
 * outstanding balance and the close-when-covered transition — stay in the
 * domain as named checks. The route is keyed through the shared
 * attempt-idempotency rail (ADR-0020): a same-key retry replays the stored
 * outcome and a new Pay uses a new key.
 */
import type { FastifyPluginAsync } from "fastify";
import { Types } from "mongoose";
import {
  recordPaymentBodySchema,
  type RecordPaymentBody,
} from "restaurant-pos-packages/schemas/payment";

import { createAuthHook } from "../../auth/middleware.ts";
import {
  completeAttemptInTransaction,
  KEYED_ATTEMPT,
} from "../../idempotency/attemptRail.ts";
import { runTxnWithTransientRetry } from "../../mongo/runTxnWithTransientRetry.ts";
import recordPayment, {
  type RecordPaymentResult,
} from "../../payments/recordPayment.ts";
import {
  badRequest,
  conflict,
  domainForbidden,
  forbidden,
  notFound,
  unauthorized,
  type AppError,
} from "../../errors/appError.ts";

function paymentFailure(result: Extract<RecordPaymentResult, { ok: false }>): AppError {
  switch (result.reason) {
    case "not_found":
      return notFound("SalesInstance not found!");
    case "not_on_duty":
      return forbidden(
        "You must be an on-duty employee to record a payment on a staff tab.",
      );
    case "closed":
      return conflict("SalesInstance is closed!");
    case "cash_not_staff_tab":
      return badRequest("Cash can only be recorded on a staff tab.");
    case "not_staff_tab":
      return conflict(
        "Only an employee-opened staff tab can be settled with a recorded payment.",
      );
    case "not_responsible":
      return domainForbidden(
        "Only the tab's responsible employee can close this tab with a payment.",
      );
    case "drafts_present":
      return conflict(
        "Send or remove the tab's draft orders before closing it with a payment.",
      );
    case "invalid_method":
    case "invalid_tip":
    case "invalid_amount":
      return badRequest(result.detail);
  }
}

export const paymentsRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: RecordPaymentBody }>(
    "/",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: recordPaymentBodySchema },
      // Staff Pay is a keyed attempt: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const takenByUserId = new Types.ObjectId(req.authSession.id);
      const {
        salesInstanceId,
        paymentMethodType,
        methodBranch,
        amount,
        tipAmount,
        tipPercentage,
        tenderedAmount,
        surplusDisposition,
      } = req.body;

      const result = await runTxnWithTransientRetry(async (session) => {
        const recorded = await recordPayment({
          salesInstanceId: new Types.ObjectId(salesInstanceId),
          paymentMethodType,
          methodBranch,
          amount,
          tip: { tipAmount, tipPercentage, tenderedAmount, surplusDisposition },
          takenByUserId,
          session,
        });

        if (!recorded.ok) {
          throw paymentFailure(recorded);
        }

        const responseBody = {
          payment: recorded.payment,
          ...recorded.tender,
          totalNetOwed: recorded.totalNetOwed,
          totalSettled: recorded.totalSettled,
          outstandingBalance: recorded.outstandingBalance,
          salesInstanceClosed: recorded.salesInstanceClosed,
          ...(recorded.receipt ? { receipt: recorded.receipt } : {}),
        };
        await completeAttemptInTransaction(req, session, {
          statusCode: 201,
          body: responseBody,
        });
        return { type: "commit" as const, value: responseBody };
      });

      return reply.code(201).send(result.value);
    },
  );
};
