/**
 * SalesInstances Routes — POS/employee CRUD plus the delivery and
 * self-ordering flows.
 *
 * Every route declares its body/params as a strict zod DTO from
 * `packages/schemas/salesInstances.ts`; validation and sanitization happen at
 * the boundary and every error is raised as an `AppError` so the global handler
 * emits RFC 9457 `application/problem+json`. Cross-field and business rules —
 * `ordersArrValidation`, `validatePaymentMethodArray`, the paid>=total check,
 * ownership/role guards and the attempt-identity guards — stay in the route as
 * named post-parse checks.
 */
import type { FastifyPluginAsync } from "fastify";
import mongoose, { Types } from "mongoose";
import type { ClientSession } from "mongoose";
import type {
  IDailySalesReport,
} from "restaurant-pos-packages/interfaces/IDailySalesReport";
import type { ISalesInstance } from "restaurant-pos-packages/interfaces/ISalesInstance";
import type { IOrder } from "restaurant-pos-packages/interfaces/IOrder";
import type { IAddress } from "restaurant-pos-packages/interfaces/IAddress";
import type { IBusiness } from "restaurant-pos-packages/interfaces/IBusiness";

import {
  badRequest,
  conflict,
  forbidden,
  internal,
  notFound,
  unauthorized,
  type AppError,
} from "../../errors/appError.ts";
import {
  presentSittingsForCaller,
  sessionUserId,
} from "../../orders/presentBillingReason.ts";
import {
  attachSittingBill,
  batchReferenceForOrders,
} from "../../orders/sittingBill.ts";
import {
  captureCustomerReceiptEmailBodySchema,
  customerDocumentVersionParamsSchema,
  forwardCustomerDocumentBodySchema,
  type CaptureCustomerReceiptEmailBody,
  type CustomerDocumentVersionParams,
  type ForwardCustomerDocumentBody,
} from "restaurant-pos-packages/schemas/customerDocuments";
import {
  closeZeroOwedBillBodySchema,
  createDeliveryOrderBodySchema,
  createSalesInstanceBodySchema,
  createSelfOrderBodySchema,
  openSelfOrderingTableBodySchema,
  patchStaffTabBodySchema,
  requestBillBodySchema,
  salesInstancesIncludeDeletedQuerySchema,
  salesInstanceIdParamsSchema,
  salesInstancesByBusinessParamsSchema,
  salesInstancesByUserParamsSchema,
  selfOrderingLocationIdParamsSchema,
  tabHandoverParamsSchema,
  transferOrdersBodySchema,
  transferSalesPointBodySchema,
  type CloseZeroOwedBillBody,
  type CreateDeliveryOrderBody,
  type CreateSalesInstanceBody,
  type CreateSelfOrderBody,
  type OpenSelfOrderingTableBody,
  type PatchStaffTabBody,
  type RequestBillBody,
  type SalesInstanceIdParams,
  type SalesInstancesIncludeDeletedQuery,
  type SalesInstancesByBusinessParams,
  type SalesInstancesByUserParams,
  type SelfOrderingLocationIdParams,
  type TabHandoverParams,
  type TransferOrdersBody,
  type TransferSalesPointBody,
} from "restaurant-pos-packages/schemas/salesInstances";
import SalesInstance from "../../models/salesInstance.ts";
import SalesPoint from "../../models/salesPoint.ts";
import TabHandoverRequest from "../../models/tabHandoverRequest.ts";
import User from "../../models/user.ts";
import Order from "../../models/order.ts";
import Employee from "../../models/employee.ts";
import DailySalesReport from "../../models/dailySalesReport.ts";
import Reservation from "../../models/reservation.ts";
import Business from "../../models/business.ts";
import createDailySalesReport from "../../dailySalesReports/createDailySalesReport.ts";
import createSalesInstance from "../../salesInstances/createSalesInstance.ts";
import { paymentAttemptIdentity } from "../../salesInstances/paymentAttemptIdentity.ts";
import requestBill, {
  type RequestBillResult,
} from "../../salesInstances/requestBill.ts";
import captureCustomerReceiptEmail, {
  type CaptureCustomerReceiptEmailResult,
} from "../../salesInstances/captureCustomerReceiptEmail.ts";
import {
  readCustomerBill,
  type ReadCustomerBillFailureReason,
} from "../../documents/readCustomerBill.ts";
import {
  readCustomerReceipt,
  type ReadCustomerReceiptFailureReason,
} from "../../documents/readCustomerReceipt.ts";
import {
  readCustomerDocumentVersion,
  type ReadCustomerDocumentVersionFailureReason,
} from "../../documents/readCustomerDocumentVersion.ts";
import {
  forwardCustomerDocument,
  type ForwardCustomerDocumentFailureReason,
} from "../../documents/forwardCustomerDocument.ts";
import closeZeroOwedBill, {
  type CloseZeroOwedBillResult,
} from "../../payments/closeZeroOwedBill.ts";
import transferOrdersBetweenSalesInstances, {
  type TransferOrdersBetweenSalesInstancesResult,
} from "../../orders/transferOrdersBetweenSalesInstances.ts";
import { runTxnWithTransientRetry } from "../../mongo/runTxnWithTransientRetry.ts";
import dispatchEvent from "../../communications/dispatchEvent.ts";
import {
  runEmployeeSalesInstanceTxn,
  type EmployeeSalesTxnResult,
} from "../../salesInstances/runEmployeeSalesInstanceTxn.ts";
import { isTransientMongoClusterError } from "../../mongo/transientClusterError.ts";
import { isDuplicateKeyError } from "../../mongo/duplicateKey.ts";
import {
  pointBusyForCustomerSelfOrder,
  pointBusyForEmployee,
} from "../../salesInstances/salesInstanceConflicts.ts";
import closeOrders from "../../orders/closeOrders.ts";
import validatePaymentMethodArray from "../../orders/validatePaymentMethodArray.ts";
import ordersArrValidation from "../../orders/ordersArrValidation.ts";
import createOrders from "../../orders/createOrders.ts";
import toPreparedOrders from "../../orders/toPreparedOrders.ts";
import orderPriceMatches from "../../orders/orderPriceMatches.ts";
import { recomputeOrderCosts } from "../../orders/recomputeOrderCost.ts";
import applyPromotionsToOrders from "../../promotions/applyPromotions.ts";
import checkLowStockAndNotify from "../../inventories/checkLowStockAndNotify.ts";
import sendOrderConfirmation from "../../orderConfirmation/sendOrderConfirmation.ts";
import { createAuthHook } from "../../auth/middleware.ts";
import {
  acceptedAttemptKey,
  commitAttemptTransaction,
  completeAttemptInTransaction,
  KEYED_ATTEMPT,
  NATURAL_ATTEMPT,
} from "../../idempotency/attemptRail.ts";
import { meetsBusinessLayer } from "../../access/requireBusinessLayer.ts";
import { resolveEffectiveAccess } from "../../access/resolveEffectiveAccess.ts";
import getEffectiveUserRoleAtTime from "../../auth/getEffectiveUserRoleAtTime.ts";
import { withSoftDeleteFilter } from "../../models/softDelete.ts";
import {
  isBusinessOpenNow,
  isDeliveryOpenNow,
} from "../../business/isBusinessOpenNow.ts";
import { servedSalesPointTypeEnums } from "restaurant-pos-packages/schemas/salesPoints";
import * as enums from "restaurant-pos-packages/enums";

const { managementRolesEnums } = enums;

const servedPointTypes = new Set<string>(servedSalesPointTypeEnums);

function assertServedSalesPoint(salesPointType: string | undefined): void {
  if (!salesPointType || !servedPointTypes.has(salesPointType)) {
    throw badRequest("Only an active served sales point can take a staff tab.");
  }
}

/**
 * Turn the HTTP-shaped result of the employee open-table transaction into a
 * typed `AppError` so the global handler emits problem details.
 */
function employeeTxnError(
  body: Record<string, unknown>,
  status: number,
): AppError {
  const detail =
    typeof body.message === "string" ? body.message : "Request failed";
  return status === 409 ? conflict(detail) : badRequest(detail);
}

type OpenStaffTab = {
  _id: Types.ObjectId;
  businessId: Types.ObjectId;
  salesInstanceStatus: string;
  openedAsRole?: string;
  responsibleByUserId?: Types.ObjectId;
  salesPointId: Types.ObjectId;
};

async function loadOpenStaffTab(
  salesInstanceId: string,
  session?: ClientSession,
): Promise<OpenStaffTab> {
  let query = SalesInstance.findOne(
    withSoftDeleteFilter({ _id: salesInstanceId }),
  ).select(
    "businessId salesInstanceStatus openedAsRole responsibleByUserId salesPointId",
  );
  if (session) {
    query = query.session(session);
  }
  const instance = (await query.lean()) as unknown as OpenStaffTab | null;

  if (!instance) {
    throw notFound("SalesInstance not found!");
  }
  if (instance.salesInstanceStatus === "Closed") {
    throw conflict("SalesInstance is closed!");
  }
  if (instance.openedAsRole !== "employee") {
    throw conflict("Only an employee-opened staff tab can be handed over.");
  }
  return instance;
}

/** Refusal reasons both bill acts share, and their client-error mapping. */
type StaffTabActReason = "not_found" | "not_on_duty" | "closed" | "not_staff_tab";

function staffTabActFailure(
  reason: StaffTabActReason,
  messages: { notOnDuty: string; notStaffTab: string },
): AppError {
  switch (reason) {
    case "not_found":
      return notFound("SalesInstance not found!");
    case "not_on_duty":
      return forbidden(messages.notOnDuty);
    case "closed":
      return conflict("SalesInstance is closed!");
    case "not_staff_tab":
      return conflict(messages.notStaffTab);
  }
}

/**
 * Turn a request-bill refusal into a client error: an off-duty actor is
 * forbidden, a missing tab is not found, and every state refusal conflicts.
 */
function requestBillFailure(
  result: Extract<RequestBillResult, { ok: false }>,
): AppError {
  if (result.reason === "invalid_status") {
    return conflict("Only an occupied staff tab can move to Bill.");
  }
  return staffTabActFailure(result.reason, {
    notOnDuty:
      "You must be an on-duty employee to request the bill on a staff tab.",
    notStaffTab: "Only an employee-opened staff tab can move to Bill.",
  });
}

/** Turn a customer-receipt-email capture refusal into a client error. */
function captureCustomerReceiptEmailFailure(
  result: Extract<CaptureCustomerReceiptEmailResult, { ok: false }>,
): AppError {
  switch (result.reason) {
    case "not_on_duty":
      return forbidden(
        "You must be an on-duty employee to capture a customer receipt email.",
      );
    case "closed":
      return conflict("SalesInstance is closed!");
    case "not_staff_tab":
      return conflict(
        "Only an employee-opened staff tab can capture a customer receipt email.",
      );
    case "no_bill":
      return conflict(
        "Request the bill before capturing a customer receipt email.",
      );
    case "not_found":
      return notFound("SalesInstance not found!");
  }
}

const READ_DOCUMENT_CONFLICT_DETAILS = {
  no_bill: "This tab has no bill yet; request the bill first.",
  no_receipt: "This tab has no receipt yet; settle the tab fully first.",
} as const;

/** Turn a document-read refusal into a client error. */
function readDocumentFailure(
  reason: ReadCustomerBillFailureReason | ReadCustomerReceiptFailureReason,
): AppError {
  if (reason === "not_found") return notFound("SalesInstance not found!");
  if (reason === "forbidden") return forbidden("Forbidden");
  return conflict(READ_DOCUMENT_CONFLICT_DETAILS[reason]);
}

/** Turn a document-version read refusal into a client error. */
function readDocumentVersionFailure(
  reason: ReadCustomerDocumentVersionFailureReason,
): AppError {
  if (reason === "not_found") return notFound("SalesInstance not found!");
  if (reason === "forbidden") return forbidden("Forbidden");
  return notFound("Customer document version not found!");
}

/** Turn a document-forward refusal into a client error. */
function forwardDocumentFailure(
  reason: ForwardCustomerDocumentFailureReason,
): AppError {
  switch (reason) {
    case "not_found":
      return notFound("SalesInstance not found!");
    case "forbidden":
      return forbidden(
        "Only a manager or above can forward an issued customer document.",
      );
    case "not_paid":
      return conflict(
        "Only an already-paid issued customer document can be forwarded.",
      );
    case "not_issued":
      return conflict("No active issued customer document exists to forward.");
    case "audit_failed":
      return internal("Failed to append the document forward audit entry.");
  }
}

/**
 * Turn a zero-owed close refusal into a client error: an off-duty or
 * non-responsible actor is forbidden, a missing tab is not found, and
 * every bill-state refusal conflicts.
 */
function closeZeroOwedBillFailure(
  result: Extract<CloseZeroOwedBillResult, { ok: false }>,
): AppError {
  switch (result.reason) {
    case "not_responsible":
      return forbidden(
        "Only the tab's responsible employee can close this tab.",
      );
    case "drafts_present":
      return conflict(
        "Send or remove the tab's draft orders before closing it.",
      );
    case "no_committed_orders":
      return conflict(
        "A bill with no committed orders cannot be closed with no payment.",
      );
    case "outstanding_not_zero":
      return conflict(
        "This bill still owes money and cannot be closed with no payment.",
      );
    default:
      return staffTabActFailure(result.reason, {
        notOnDuty: "You must be an on-duty employee to close a staff tab.",
        notStaffTab:
          "Only an employee-opened staff tab can be closed with no payment.",
      });
  }
}

/**
 * Turn a receiver-pull transfer refusal into a client error: actor refusals
 * (off-duty, not responsible, below manager for sent pulls) are forbidden, a
 * missing tab is not found, selection mistakes are bad requests, and every
 * tab-state refusal conflicts.
 */
function transferOrdersFailure(
  result: Extract<TransferOrdersBetweenSalesInstancesResult, { ok: false }>,
): AppError {
  switch (result.reason) {
    case "not_found":
      return notFound("SalesInstance not found!");
    case "not_on_duty":
      return forbidden(
        "You must be an on-duty employee to pull orders into your tab.",
      );
    case "not_responsible":
      return forbidden(
        "Only the destination tab's responsible employee can pull orders into it.",
      );
    case "receiver_not_manager":
      return forbidden(
        "Only a manager-and-above responsible employee can pull sent orders.",
      );
    case "same_tab":
      return badRequest("Orders cannot be pulled into the same tab.");
    case "invalid_selection":
      return badRequest(
        "The selected orders or batches are not on the source tab.",
      );
    case "cross_business":
      return conflict(
        "Orders can only be pulled between tabs of the same business.",
      );
    case "closed":
      return conflict("SalesInstance is closed!");
    case "not_staff_tab":
      return conflict(
        "Orders can only be pulled between employee-opened staff tabs.",
      );
    case "source_has_payments":
      return conflict(
        "Sent orders cannot be pulled once the source tab has recorded payments.",
      );
    case "paid_lines":
      return conflict("Paid orders never move between tabs.");
  }
}

/**
 * Run a bill act in a transaction, throwing its mapped client error on
 * refusal and returning the successful result.
 */
async function runBillAct<T extends { ok: boolean }>(params: {
  salesInstanceId: string;
  actorUserId: Types.ObjectId;
  act: (args: {
    salesInstanceId: Types.ObjectId;
    actorUserId: Types.ObjectId;
    session: ClientSession;
  }) => Promise<T>;
  failure: (result: Extract<T, { ok: false }>) => AppError;
  beforeCommit?: (
    session: ClientSession,
    result: Extract<T, { ok: true }>,
  ) => Promise<void>;
}): Promise<Extract<T, { ok: true }>> {
  const outcome = await runTxnWithTransientRetry(async (session) => {
    const result = await params.act({
      salesInstanceId: new Types.ObjectId(params.salesInstanceId),
      actorUserId: params.actorUserId,
      session,
    });
    if (!result.ok) {
      throw params.failure(result as Extract<T, { ok: false }>);
    }
    if (params.beforeCommit) {
      await params.beforeCommit(session, result as Extract<T, { ok: true }>);
    }
    return { type: "commit" as const, value: result };
  });
  return outcome.value as Extract<T, { ok: true }>;
}

async function readSalesPointName(
  salesPointId: Types.ObjectId,
): Promise<string | undefined> {
  const point = (await SalesPoint.findById(salesPointId)
    .select("salesPointName")
    .lean()) as { salesPointName?: string } | null;
  const name = point?.salesPointName?.trim();
  return name || undefined;
}

async function readUserDisplayName(
  userId: Types.ObjectId,
): Promise<string | undefined> {
  const user = (await User.findById(userId)
    .select("personalDetails.firstName personalDetails.lastName")
    .lean()) as {
    personalDetails?: { firstName?: string; lastName?: string };
  } | null;
  if (!user?.personalDetails) return undefined;
  const name = [user.personalDetails.firstName, user.personalDetails.lastName]
    .filter(Boolean)
    .join(" ")
    .trim();
  return name || undefined;
}

export const salesInstancesRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: SalesInstancesIncludeDeletedQuery }>(
    "/",
    { schema: { querystring: salesInstancesIncludeDeletedQuerySchema } },
    async (req, reply) => {
      const { includeDeleted = false } = req.query;
      const salesInstances = await SalesInstance.find(
        withSoftDeleteFilter({}, includeDeleted),
      )
      .populate({
        path: "salesPointId",
        select: "salesPointName salesPointType selfOrdering",
        model: SalesPoint,
      })
      .populate({
        path: "openedByUserId",
        select: "personalDetails.firstName personalDetails.lastName",
        model: User,
      })
      .populate({
        path: "responsibleByUserId closedByUserId",
        select: "personalDetails.firstName personalDetails.lastName",
        model: User,
      })
        .lean();

      if (!salesInstances?.length) {
        throw notFound("No salesInstances found!");
      }
      return reply.code(200).send(
        await presentSittingsForCaller(
          await attachSittingBill(salesInstances, includeDeleted),
          sessionUserId(req.authSession),
        ),
      );
    },
  );

  app.post<{ Body: CreateSalesInstanceBody }>(
    "/",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: createSalesInstanceBodySchema },
      // Opening a staff tab is a keyed attempt: retries replay the sitting.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const openedByUserId = new Types.ObjectId(req.authSession.id);

      const { salesPointId, guests, businessId, clientName } = req.body;

      const effectiveRole = await getEffectiveUserRoleAtTime({
        userId: openedByUserId,
        businessId,
      });
      if (effectiveRole !== "employee") {
        throw forbidden(
          "You must be an on-duty employee to open a table from the POS.",
        );
      }

      const salesPoint = (await SalesPoint.findOne(
        withSoftDeleteFilter({
          _id: salesPointId,
          businessId: new Types.ObjectId(businessId),
        }),
      )
        .select("salesPointType")
        .lean()) as { salesPointType?: string } | null;
      if (!salesPoint) {
        throw notFound(
          "Sales point does not belong to this business (or does not exist)!",
        );
      }
      assertServedSalesPoint(salesPoint.salesPointType);

      const outcome = await runEmployeeSalesInstanceTxn(async (session) => {
        const dailySalesReport = (await DailySalesReport.findOne({
          isDailyReportOpen: true,
          businessId: new Types.ObjectId(businessId),
        })
          .select("dailyReferenceNumber")
          .session(session)
          .lean()) as unknown as IDailySalesReport | null;

        const dailyReferenceNumber = dailySalesReport
          ? (dailySalesReport as any).dailyReferenceNumber
          : await createDailySalesReport(businessId as any, session);

        if (typeof dailyReferenceNumber === "string") {
          if (isTransientMongoClusterError(dailyReferenceNumber)) {
            throw new Error(dailyReferenceNumber);
          }
          return {
            kind: "response" as const,
            status: 400,
            body: { message: dailyReferenceNumber },
          };
        }

        const existingOpen = await pointBusyForEmployee({
          salesPointId: salesPointId as unknown as Types.ObjectId,
          businessId: businessId as unknown as Types.ObjectId,
          session,
        });

        if (existingOpen) {
          return {
            kind: "response" as const,
            status: 409,
            body: {
              message: "SalesInstance already exists and it is not closed!",
            },
          };
        }

        // The server owns the opening status and responsibility: a staff tab
        // always opens Occupied with the opener as the responsible employee.
        const newSalesInstanceObj: ISalesInstance = {
          dailyReferenceNumber: dailyReferenceNumber as any,
          salesPointId: salesPointId as any,
          guests: guests as any,
          salesInstanceStatus: "Occupied",
          openedByUserId: openedByUserId as any,
          openedAsRole: "employee",
          responsibleByUserId: openedByUserId as any,
          businessId: businessId as any,
          clientName: clientName as any,
        } as ISalesInstance;

        const result = await createSalesInstance(newSalesInstanceObj, session);
        if (typeof result === "string") {
          if (isTransientMongoClusterError(result)) {
            throw new Error(result);
          }
          return {
            kind: "response" as const,
            status: 400,
            body: { message: result },
          };
        }

        await completeAttemptInTransaction(req, session, {
          statusCode: 201,
          body: { message: "SalesInstance created successfully!" },
        });
        return { kind: "committed" as const };
      });

      if (outcome.kind === "response") {
        throw employeeTxnError(outcome.body, outcome.status);
      }
      return reply
        .code(201)
        .send({ message: "SalesInstance created successfully!" });
    },
  );

  app.get<{
    Params: SalesInstanceIdParams;
    Querystring: SalesInstancesIncludeDeletedQuery;
  }>(
    "/:salesInstanceId",
    {
      schema: {
        params: salesInstanceIdParamsSchema,
        querystring: salesInstancesIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      const { salesInstanceId } = req.params;
      const { includeDeleted = false } = req.query;

      const salesInstance = await SalesInstance.findOne(
        withSoftDeleteFilter({ _id: salesInstanceId }, includeDeleted),
      )
        .populate({
          path: "salesPointId",
          select: "salesPointName salesPointType selfOrdering",
          model: SalesPoint,
        })
        .populate({
          path: "openedByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .populate({
          path: "responsibleByUserId closedByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .lean();

      if (!salesInstance) {
        throw notFound("SalesLocation not found!");
      }

      const [presented] = await presentSittingsForCaller(
        await attachSittingBill([salesInstance], includeDeleted),
        sessionUserId(req.authSession),
      );
      return reply.code(200).send(presented);
    },
  );

  app.patch<{ Params: SalesInstanceIdParams; Body: PatchStaffTabBody }>(
    "/:salesInstanceId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: patchStaffTabBodySchema,
      },
      // Guest-count and client-name edits are natural repeats.
      config: NATURAL_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const sessionUserId = new Types.ObjectId(req.authSession.id);

      const { salesInstanceId } = req.params;
      const { guests, clientName } = req.body;

      const salesInstance = (await SalesInstance.findOne(
        withSoftDeleteFilter({ _id: salesInstanceId }),
      )
        .select(
          "businessId salesInstanceStatus openedAsRole responsibleByUserId",
        )
        .lean()) as unknown as {
        businessId: Types.ObjectId;
        salesInstanceStatus: string;
        openedAsRole?: string;
        responsibleByUserId?: Types.ObjectId;
      } | null;

      if (!salesInstance) {
        throw notFound("SalesInstance not found!");
      }
      if (salesInstance.salesInstanceStatus === "Closed") {
        throw conflict("SalesInstance is closed!");
      }
      if (salesInstance.openedAsRole !== "employee") {
        throw conflict(
          "Only an employee-opened staff tab can be patched here.",
        );
      }

      // An on-duty responsible employee may patch. Admin and above may patch
      // for the venue even when they are not the responsible employee. An
      // off-duty responsible employee is refused.
      const onDuty =
        (await getEffectiveUserRoleAtTime({
          userId: sessionUserId,
          businessId: salesInstance.businessId,
        })) === "employee";
      const isResponsible =
        onDuty &&
        salesInstance.responsibleByUserId !== undefined &&
        String(salesInstance.responsibleByUserId) === String(sessionUserId);
      if (!isResponsible) {
        const access = await resolveEffectiveAccess({
          userId: req.authSession.id,
          businessId: String(salesInstance.businessId),
        });
        if (!meetsBusinessLayer(access, "admin")) {
          throw forbidden("Forbidden");
        }
      }

      const set: Record<string, unknown> = {};
      if (guests !== undefined) set.guests = guests;
      if (clientName !== undefined) set.clientName = clientName;

      if (Object.keys(set).length === 0) {
        const current = await SalesInstance.findOne(
          withSoftDeleteFilter({ _id: salesInstanceId }),
        )
          .select("guests clientName")
          .lean<{ guests: number; clientName?: string }>();
        if (!current) {
          throw notFound("SalesInstance not found!");
        }
        return reply.code(200).send({
          message: "SalesInstance updated successfully!",
          guests: current.guests,
          clientName: current.clientName ?? null,
        });
      }

      const updated = await SalesInstance.findOneAndUpdate(
        withSoftDeleteFilter({ _id: salesInstanceId }),
        { $set: set },
        { returnDocument: "after" },
      )
        .select("guests clientName")
        .lean<{ guests: number; clientName?: string }>();
      if (!updated) {
        throw notFound("SalesInstance not found!");
      }

      return reply.code(200).send({
        message: "SalesInstance updated successfully!",
        guests: updated.guests,
        clientName: updated.clientName ?? null,
      });
    },
  );

  app.patch<
    { Params: SalesInstanceIdParams; Body: TransferSalesPointBody }
  >(
    "/:salesInstanceId/transferSalesPoint",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: transferSalesPointBodySchema,
      },
      // Moving a tab between sales points is a keyed attempt.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      const { salesInstanceId } = req.params;

      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const sessionUserId = new Types.ObjectId(req.authSession.id);

      const { salesPointId } = req.body;

      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        const salesInstance = (await SalesInstance.findOne(
          withSoftDeleteFilter({ _id: salesInstanceId }),
        )
          .select(
            "businessId dailyReferenceNumber salesInstanceStatus salesPointId reservationId openedAsRole",
          )
          .session(session)
          .lean()) as unknown as {
          _id: Types.ObjectId;
          businessId: Types.ObjectId;
          dailyReferenceNumber: number;
          salesInstanceStatus: string;
          salesPointId: Types.ObjectId;
          openedAsRole: string;
          reservationId?: Types.ObjectId;
        } | null;

        if (!salesInstance) {
          throw notFound("SalesInstance not found!");
        }

        if (salesInstance.salesInstanceStatus === "Closed") {
          throw conflict("SalesInstance is closed!");
        }

        if (salesInstance.openedAsRole !== "employee") {
          throw conflict(
            "Operation not allowed: only employee-open SalesInstances can be transferred between sales points via this endpoint.",
          );
        }

        const employee = (await Employee.findOne({
          userId: sessionUserId,
          businessId: salesInstance.businessId,
        })
          .select("allEmployeeRoles")
          .session(session)
          .lean()) as unknown as { allEmployeeRoles?: string[] } | null;

        const isAllowed =
          (employee?.allEmployeeRoles || []).includes("Host") ||
          managementRolesEnums.some((role) =>
            employee?.allEmployeeRoles?.includes(role),
          );

        if (!isAllowed) {
          throw forbidden("Forbidden");
        }

        const sp = await SalesPoint.exists(
          withSoftDeleteFilter({
            _id: salesPointId,
            businessId: salesInstance.businessId,
          }),
        ).session(session);

        if (!sp) {
          throw notFound("SalesPoint not found for this business!");
        }

        const openConflict = await pointBusyForEmployee({
          salesPointId: new Types.ObjectId(salesPointId),
          businessId: salesInstance.businessId,
          session,
          excludeSalesInstanceId: new Types.ObjectId(salesInstanceId),
        });

        if (openConflict) {
          throw conflict(
            "Cannot move to this salesPoint because it already has an open SalesInstance!",
          );
        }

        const moved = await SalesInstance.updateOne(
          withSoftDeleteFilter({ _id: salesInstanceId }),
          { $set: { salesPointId } },
          { session },
        );

        if (moved.modifiedCount !== 1) {
          throw badRequest("SalesInstance not moved!");
        }

        const reservation = (await Reservation.findOne({
          $or: [
            { salesInstanceId: salesInstanceId },
            { _id: salesInstance.reservationId },
          ],
        })
          .select("_id status")
          .session(session)
          .lean()) as { _id: Types.ObjectId; status?: string } | null;

        if (reservation) {
          await Reservation.updateOne(
            { _id: reservation._id },
            { $set: { salesPointId } },
            { session },
          );
        }

        const responseBody = {
          message: "SalesInstance transferred successfully!",
        };
        await commitAttemptTransaction(req, session, {
          statusCode: 200,
          body: responseBody,
        });
        return reply.code(200).send(responseBody);
      } catch (error) {
        await session.abortTransaction().catch(() => undefined);
        throw error;
      } finally {
        session.endSession();
      }
    },
  );

  app.post<{ Params: SalesInstanceIdParams; Body: RequestBillBody }>(
    "/:salesInstanceId/requestBill",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: requestBillBodySchema,
      },
      // Requesting the bill is a keyed attempt.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const actorUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const toResponse = (
        requested: Extract<RequestBillResult, { ok: true }>,
      ) => ({
        message: "Bill requested.",
        salesInstanceId: requested.salesInstanceId.toString(),
        salesInstanceStatus: requested.salesInstanceStatus,
        bill: requested.bill,
      });

      const requested = await runBillAct({
        salesInstanceId,
        actorUserId,
        act: (args) => requestBill(args),
        failure: requestBillFailure,
        beforeCommit: (session, result) =>
          completeAttemptInTransaction(req, session, {
            statusCode: 200,
            body: toResponse(result),
          }),
      });

      return reply.code(200).send(toResponse(requested));
    },
  );

  app.put<{
    Params: SalesInstanceIdParams;
    Body: CaptureCustomerReceiptEmailBody;
  }>(
    "/:salesInstanceId/customerReceiptEmail",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: captureCustomerReceiptEmailBodySchema,
      },
      // Capturing or clearing the receipt email is a natural repeat.
      config: NATURAL_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const actorUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const toResponse = (
        saved: Extract<CaptureCustomerReceiptEmailResult, { ok: true }>,
      ) => ({
        message: "Customer receipt email saved.",
        salesInstanceId: saved.salesInstanceId.toString(),
        customerReceiptEmail: saved.customerReceiptEmail,
      });

      const saved = await runBillAct({
        salesInstanceId,
        actorUserId,
        act: (args) =>
          captureCustomerReceiptEmail({
            ...args,
            email: req.body.email,
          }),
        failure: captureCustomerReceiptEmailFailure,
        beforeCommit: (session, result) =>
          completeAttemptInTransaction(req, session, {
            statusCode: 200,
            body: toResponse(result),
          }),
      });

      return reply.code(200).send(toResponse(saved));
    },
  );

  app.get<{ Params: SalesInstanceIdParams }>(
    "/:salesInstanceId/bill",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
      },
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const { salesInstanceId } = req.params;

      const read = await readCustomerBill({
        salesInstanceId: new Types.ObjectId(salesInstanceId),
        actorUserId: req.authSession.id,
      });
      if (!read.ok) throw readDocumentFailure(read.reason);

      return reply.code(200).send(read.bill);
    },
  );

  app.get<{ Params: SalesInstanceIdParams }>(
    "/:salesInstanceId/receipt",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
      },
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const { salesInstanceId } = req.params;

      const read = await readCustomerReceipt({
        salesInstanceId: new Types.ObjectId(salesInstanceId),
        actorUserId: req.authSession.id,
      });
      if (!read.ok) throw readDocumentFailure(read.reason);

      return reply.code(200).send(read.receipt);
    },
  );

  app.get<{ Params: CustomerDocumentVersionParams }>(
    "/:salesInstanceId/documents/:kind/:number",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: customerDocumentVersionParamsSchema,
      },
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const read = await readCustomerDocumentVersion({
        salesInstanceId: new Types.ObjectId(req.params.salesInstanceId),
        actorUserId: req.authSession.id,
        kind: req.params.kind,
        number: req.params.number,
      });
      if (!read.ok) throw readDocumentVersionFailure(read.reason);

      return reply.code(200).send(read.version);
    },
  );

  app.post<{ Params: SalesInstanceIdParams; Body: ForwardCustomerDocumentBody }>(
    "/:salesInstanceId/forward",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: forwardCustomerDocumentBodySchema,
      },
      // Forwarding a document copy is a keyed attempt.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const result = await forwardCustomerDocument({
        salesInstanceId: new Types.ObjectId(req.params.salesInstanceId),
        actorUserId: new Types.ObjectId(req.authSession.id),
        kind: req.body.kind,
        email: req.body.email,
      });
      if (!result.ok) throw forwardDocumentFailure(result.reason);

      return reply.code(200).send({
        message: "Forwarded customer document copy sent.",
        salesInstanceId: result.salesInstanceId.toString(),
        kind: result.kind,
        number: result.number,
        recipient: result.recipient,
      });
    },
  );

  app.post<{ Params: SalesInstanceIdParams; Body: CloseZeroOwedBillBody }>(
    "/:salesInstanceId/closeZeroOwedBill",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: closeZeroOwedBillBodySchema,
      },
      // Closing a zero-owed bill is a keyed attempt.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const actorUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const toResponse = (
        closed: Extract<CloseZeroOwedBillResult, { ok: true }>,
      ) => ({
        message: "Bill closed.",
        salesInstanceId: closed.salesInstanceId.toString(),
        salesInstanceStatus: closed.salesInstanceStatus,
        totalNetOwed: closed.totalNetOwed,
        totalSettled: closed.totalSettled,
        outstandingBalance: closed.outstandingBalance,
        receipt: closed.receipt,
      });

      const closed = await runBillAct({
        salesInstanceId,
        actorUserId,
        act: (args) => closeZeroOwedBill(args),
        failure: closeZeroOwedBillFailure,
        beforeCommit: (session, result) =>
          completeAttemptInTransaction(req, session, {
            statusCode: 200,
            body: toResponse(result),
          }),
      });

      return reply.code(200).send(toResponse(closed));
    },
  );

  app.post<{ Params: SalesInstanceIdParams; Body: TransferOrdersBody }>(
    "/:salesInstanceId/transferOrders",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: salesInstanceIdParamsSchema,
        body: transferOrdersBodySchema,
      },
      // Pulling orders between tabs is a keyed attempt.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const actorUserId = new Types.ObjectId(req.authSession.id);
      const destinationSalesInstanceId = new Types.ObjectId(
        req.params.salesInstanceId,
      );
      const { sourceSalesInstanceId, mode, orderIds, batchIds } = req.body;

      const toResponse = (
        result: Extract<
          TransferOrdersBetweenSalesInstancesResult,
          { ok: true }
        >,
      ) => ({
        message: "Orders pulled into your tab.",
        sourceSalesInstanceId: result.sourceSalesInstanceId.toString(),
        destinationSalesInstanceId:
          result.destinationSalesInstanceId.toString(),
        movedOrderCount: result.movedOrderCount,
        movedBatchCount: result.movedBatchCount,
        skippedPaidDraftCount: result.skippedPaidDraftCount,
        skippedPaidBatchCount: result.skippedPaidBatchCount,
        sourceBalance: result.sourceBalance,
        destinationBalance: result.destinationBalance,
      });

      const pulled = (
        await runTxnWithTransientRetry(async (session) => {
          const result = await transferOrdersBetweenSalesInstances({
            destinationSalesInstanceId,
            sourceSalesInstanceId: new Types.ObjectId(sourceSalesInstanceId),
            actorUserId,
            mode,
            orderIds: orderIds?.map((id) => new Types.ObjectId(id)),
            batchIds: batchIds?.map((id) => new Types.ObjectId(id)),
            session,
          });
          if (!result.ok) {
            throw transferOrdersFailure(result);
          }
          await completeAttemptInTransaction(req, session, {
            statusCode: 200,
            body: toResponse(result),
          });
          return { type: "commit" as const, value: result };
        })
      ).value;

      // The source tab's responsible employee is told once per successful
      // pull, after the move commits; pulling between the actor's own tabs
      // raises no notification.
      if (
        pulled.sourceResponsibleByUserId &&
        String(pulled.sourceResponsibleByUserId) !== String(actorUserId)
      ) {
        const [sourceSalesPointName, receiverName] = await Promise.all([
          pulled.sourceSalesPointId
            ? readSalesPointName(pulled.sourceSalesPointId)
            : Promise.resolve(undefined),
          readUserDisplayName(actorUserId),
        ]);
        await dispatchEvent(
          "ORDERS_TAKEN_FROM_TAB",
          {
            businessId: pulled.businessId,
            sourceResponsibleByUserId: pulled.sourceResponsibleByUserId,
            sourceSalesInstanceId: pulled.sourceSalesInstanceId,
            sourceSalesPointName,
            receiverName,
          },
          { fireAndForget: true },
        );
      }

      return reply.code(200).send(toResponse(pulled));
    },
  );

  app.post<{ Params: TabHandoverParams }>(
    "/:salesInstanceId/handover/request",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: tabHandoverParamsSchema },
      // Handover acts are keyed attempts: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const requesterUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const instance = await loadOpenStaffTab(salesInstanceId);
      const businessId = instance.businessId;

      const requesterOnDuty =
        (await getEffectiveUserRoleAtTime({
          userId: requesterUserId,
          businessId,
        })) === "employee";
      if (!requesterOnDuty) {
        throw forbidden(
          "You must be an on-duty employee to request a tab handover.",
        );
      }

      if (
        !instance.responsibleByUserId ||
        String(instance.responsibleByUserId) === String(requesterUserId)
      ) {
        throw conflict(
          "You are already the responsible employee for this staff tab.",
        );
      }

      const responsibleOnDuty =
        (await getEffectiveUserRoleAtTime({
          userId: instance.responsibleByUserId,
          businessId,
        })) === "employee";
      if (!responsibleOnDuty) {
        throw conflict("The tab's responsible employee is not on duty.");
      }

      const existingPending = await TabHandoverRequest.findOne({
        salesInstanceId: instance._id,
        status: "pending",
      })
        .select("_id")
        .lean();
      if (existingPending) {
        throw conflict("A handover request is already pending for this staff tab.");
      }

      const salesPointName = await readSalesPointName(instance.salesPointId);
      const requesterName = await readUserDisplayName(requesterUserId);

      try {
        await TabHandoverRequest.create({
          salesInstanceId: instance._id,
          businessId,
          requesterUserId,
          responsibleByUserId: instance.responsibleByUserId,
          status: "pending",
        });
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          throw conflict(
            "A handover request is already pending for this staff tab.",
          );
        }
        throw error;
      }

      await dispatchEvent(
        "TAB_HANDOVER_REQUESTED",
        {
          businessId,
          requesterUserId,
          responsibleByUserId: instance.responsibleByUserId,
          salesInstanceId: instance._id,
          salesPointName,
          requesterName,
        },
        { fireAndForget: true },
      );

      return reply.code(201).send({ message: "Tab handover requested." });
    },
  );

  app.post<{ Params: TabHandoverParams }>(
    "/:salesInstanceId/handover/accept",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: tabHandoverParamsSchema },
      // Handover acts are keyed attempts: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const acceptorUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        const instance = await loadOpenStaffTab(salesInstanceId, session);

        const pending = await TabHandoverRequest.findOne({
          salesInstanceId: instance._id,
          status: "pending",
        })
          .session(session)
          .lean();
        if (!pending) {
          throw notFound("No pending handover request for this staff tab.");
        }

        // Stale-accept guard: the acceptor must still be the responsible
        // employee, and both parties must still be on duty.
        if (
          !instance.responsibleByUserId ||
          String(instance.responsibleByUserId) !== String(acceptorUserId)
        ) {
          throw conflict(
            "You are no longer the responsible employee for this staff tab.",
          );
        }

        const acceptorOnDuty =
          (await getEffectiveUserRoleAtTime({
            userId: acceptorUserId,
            businessId: instance.businessId,
            session,
          })) === "employee";
        if (!acceptorOnDuty) {
          throw forbidden(
            "You must be an on-duty employee to accept a tab handover.",
          );
        }

        const requesterOnDuty =
          (await getEffectiveUserRoleAtTime({
            userId: pending.requesterUserId,
            businessId: instance.businessId,
            session,
          })) === "employee";
        if (!requesterOnDuty) {
          throw conflict(
            "The requesting employee is no longer on duty for this handover.",
          );
        }

        await SalesInstance.updateOne(
          withSoftDeleteFilter({ _id: instance._id }),
          { $set: { responsibleByUserId: pending.requesterUserId } },
          { session },
        );
        await TabHandoverRequest.updateOne(
          { _id: pending._id },
          { $set: { status: "accepted" } },
          { session },
        );

        const businessId = instance.businessId;
        const requesterUserId = pending.requesterUserId;
        const responsibleByUserId = instance.responsibleByUserId;
        const salesPointName = await readSalesPointName(instance.salesPointId);

        const responseBody = { message: "Tab handover accepted." };
        await commitAttemptTransaction(req, session, {
          statusCode: 200,
          body: responseBody,
        });

        await dispatchEvent(
          "TAB_HANDOVER_DECIDED",
          {
            businessId,
            requesterUserId,
            responsibleByUserId,
            salesInstanceId: instance._id,
            salesPointName,
            outcome: "accepted",
          },
          { fireAndForget: true },
        );

        return reply.code(200).send(responseBody);
      } catch (error) {
        await session.abortTransaction().catch(() => undefined);
        throw error;
      } finally {
        session.endSession();
      }
    },
  );

  app.post<{ Params: TabHandoverParams }>(
    "/:salesInstanceId/handover/decline",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: tabHandoverParamsSchema },
      // Handover acts are keyed attempts: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const deciderUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const instance = await loadOpenStaffTab(salesInstanceId);

      const deciderOnDuty =
        (await getEffectiveUserRoleAtTime({
          userId: deciderUserId,
          businessId: instance.businessId,
        })) === "employee";
      if (!deciderOnDuty) {
        throw forbidden(
          "You must be an on-duty employee to decline a tab handover.",
        );
      }

      if (
        !instance.responsibleByUserId ||
        String(instance.responsibleByUserId) !== String(deciderUserId)
      ) {
        throw conflict(
          "You are no longer the responsible employee for this staff tab.",
        );
      }

      const pending = await TabHandoverRequest.findOne({
        salesInstanceId: instance._id,
        status: "pending",
      }).lean();
      if (!pending) {
        throw notFound("No pending handover request for this staff tab.");
      }

      await TabHandoverRequest.updateOne(
        { _id: pending._id },
        { $set: { status: "declined" } },
      );

      const salesPointName = await readSalesPointName(instance.salesPointId);

      await dispatchEvent(
        "TAB_HANDOVER_DECIDED",
        {
          businessId: instance.businessId,
          requesterUserId: pending.requesterUserId,
          responsibleByUserId: instance.responsibleByUserId,
          salesInstanceId: instance._id,
          salesPointName,
          outcome: "declined",
        },
        { fireAndForget: true },
      );

      return reply.code(200).send({ message: "Tab handover declined." });
    },
  );

  app.post<{ Params: TabHandoverParams }>(
    "/:salesInstanceId/handover/cancel",
    {
      preValidation: [createAuthHook(app)],
      schema: { params: tabHandoverParamsSchema },
      // Handover acts are keyed attempts: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const requesterUserId = new Types.ObjectId(req.authSession.id);
      const { salesInstanceId } = req.params;

      const instance = await loadOpenStaffTab(salesInstanceId);

      const pending = await TabHandoverRequest.findOne({
        salesInstanceId: instance._id,
        status: "pending",
      }).lean();
      if (!pending) {
        throw notFound("No pending handover request for this staff tab.");
      }

      if (String(pending.requesterUserId) !== String(requesterUserId)) {
        throw conflict(
          "Only the requester can cancel a pending handover request.",
        );
      }

      if (!instance.responsibleByUserId) {
        throw conflict("This staff tab has no responsible employee.");
      }

      const requesterOnDuty =
        (await getEffectiveUserRoleAtTime({
          userId: requesterUserId,
          businessId: instance.businessId,
        })) === "employee";
      if (!requesterOnDuty) {
        throw forbidden(
          "You must be an on-duty employee to cancel a tab handover.",
        );
      }

      await TabHandoverRequest.updateOne(
        { _id: pending._id },
        { $set: { status: "cancelled" } },
      );

      const salesPointName = await readSalesPointName(instance.salesPointId);

      await dispatchEvent(
        "TAB_HANDOVER_DECIDED",
        {
          businessId: instance.businessId,
          requesterUserId: pending.requesterUserId,
          responsibleByUserId: instance.responsibleByUserId,
          salesInstanceId: instance._id,
          salesPointName,
          outcome: "cancelled",
        },
        { fireAndForget: true },
      );

      return reply.code(200).send({ message: "Tab handover cancelled." });
    },
  );

  app.get<{
    Params: SalesInstancesByBusinessParams;
    Querystring: SalesInstancesIncludeDeletedQuery;
  }>(
    "/business/:businessId",
    {
      schema: {
        params: salesInstancesByBusinessParamsSchema,
        querystring: salesInstancesIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      const { businessId } = req.params;
      const { includeDeleted = false } = req.query;

      const salesInstances = await SalesInstance.find(
        withSoftDeleteFilter({ businessId }, includeDeleted),
      )
        .populate({
          path: "salesPointId",
          select: "salesPointName salesPointType selfOrdering",
          model: SalesPoint,
        })
        .populate({
          path: "openedByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .populate({
          path: "responsibleByUserId closedByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .lean();

      if (!salesInstances.length) {
        throw notFound("No salesInstances found!");
      }

      return reply.code(200).send(
        await presentSittingsForCaller(
          await attachSittingBill(salesInstances, includeDeleted),
          sessionUserId(req.authSession),
        ),
      );
    },
  );

  app.get<{
    Params: SalesInstancesByUserParams;
    Querystring: SalesInstancesIncludeDeletedQuery;
  }>(
    "/user/:userId",
    {
      schema: {
        params: salesInstancesByUserParamsSchema,
        querystring: salesInstancesIncludeDeletedQuerySchema,
      },
    },
    async (req, reply) => {
      const { userId } = req.params;
      const { includeDeleted = false } = req.query;

      const salesInstances = await SalesInstance.find(
        withSoftDeleteFilter(
          { $or: [{ openedByUserId: userId }, { responsibleByUserId: userId }] },
          includeDeleted,
        ),
      )
        .populate({
          path: "salesPointId",
          select: "salesPointName salesPointType selfOrdering",
          model: SalesPoint,
        })
        .populate({
          path: "openedByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .populate({
          path: "responsibleByUserId closedByUserId",
          select: "personalDetails.firstName personalDetails.lastName",
          model: User,
        })
        .lean();

      if (!salesInstances.length) {
        throw notFound("No salesInstances found!");
      }

      return reply.code(200).send(
        await presentSittingsForCaller(
          await attachSittingBill(salesInstances, includeDeleted),
          sessionUserId(req.authSession),
        ),
      );
    },
  );

  app.post<{
    Params: SelfOrderingLocationIdParams;
    Body: OpenSelfOrderingTableBody;
  }>(
    "/selfOrderingLocation/:selfOrderingLocationId/openTable",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: selfOrderingLocationIdParamsSchema,
        body: openSelfOrderingTableBodySchema,
      },
      // Opening a table from the point QR is a keyed attempt.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const openedByUserId = new Types.ObjectId(req.authSession.id);

      const { selfOrderingLocationId } = req.params;
      const { businessId, guests, clientName } = req.body;

      const salesPoint = (await SalesPoint.findOne(
        withSoftDeleteFilter({ _id: selfOrderingLocationId }),
      )
        .select("businessId salesPointType")
        .lean()) as {
        businessId: Types.ObjectId | { _id: Types.ObjectId };
        salesPointType?: string;
      } | null;

      if (!salesPoint) {
        throw notFound("Sales point not found");
      }

      const salesPointBusinessId =
        typeof salesPoint.businessId === "object" &&
        salesPoint.businessId !== null &&
        "_id" in salesPoint.businessId
          ? (salesPoint.businessId as { _id: Types.ObjectId })._id
          : (salesPoint.businessId as Types.ObjectId);

      if (salesPointBusinessId.toString() !== businessId.toString()) {
        throw badRequest("Sales point does not belong to this business");
      }
      assertServedSalesPoint(salesPoint.salesPointType);

      const effectiveRole = await getEffectiveUserRoleAtTime({
        userId: openedByUserId,
        businessId: new Types.ObjectId(businessId),
      });
      if (effectiveRole !== "employee") {
        throw forbidden("Employee must be on duty to open a table from QR");
      }

      type OpenTableTxnOutcome = Extract<
        EmployeeSalesTxnResult,
        { kind: "response" } | { kind: "created" }
      >;

      const openOutcome = (await runEmployeeSalesInstanceTxn(async (session) => {
        const dailySalesReport = (await DailySalesReport.findOne({
          isDailyReportOpen: true,
          businessId,
        })
          .select("dailyReferenceNumber")
          .session(session)
          .lean()) as unknown as
          | (Pick<IDailySalesReport, "dailyReferenceNumber"> & {
              _id: unknown;
            })
          | null;

        const dailyReferenceNumber = dailySalesReport
          ? dailySalesReport.dailyReferenceNumber
          : await createDailySalesReport(
              new Types.ObjectId(businessId),
              session,
            );

        if (typeof dailyReferenceNumber === "string") {
          if (isTransientMongoClusterError(dailyReferenceNumber)) {
            throw new Error(dailyReferenceNumber);
          }
          return {
            kind: "response" as const,
            status: 400,
            body: { message: dailyReferenceNumber },
          };
        }

        const existingOpen = await pointBusyForEmployee({
          salesPointId: new Types.ObjectId(selfOrderingLocationId),
          businessId: new Types.ObjectId(businessId),
          session,
        });

        if (existingOpen) {
          return {
            kind: "response" as const,
            status: 409,
            body: {
              message: "SalesInstance already exists and it is not closed!",
            },
          };
        }

        // Staff scanning the point's QR opens a staff tab: the server owns the
        // status and responsibility, matching the open-by-point-id path.
        const newSalesInstanceObj: ISalesInstance = {
          dailyReferenceNumber,
          salesPointId: new Types.ObjectId(selfOrderingLocationId),
          guests,
          salesInstanceStatus: "Occupied",
          openedByUserId,
          openedAsRole: "employee",
          responsibleByUserId: openedByUserId,
          businessId: new Types.ObjectId(businessId),
          clientName,
        } as ISalesInstance;

        const result = await createSalesInstance(newSalesInstanceObj, session);
        if (typeof result === "string") {
          if (isTransientMongoClusterError(result)) {
            throw new Error(result);
          }
          return {
            kind: "response" as const,
            status: 400,
            body: { message: result },
          };
        }

        await completeAttemptInTransaction(req, session, {
          statusCode: 201,
          body: result,
        });
        return { kind: "created" as const, doc: result };
      })) as OpenTableTxnOutcome;

      if (openOutcome.kind === "response") {
        throw employeeTxnError(openOutcome.body, openOutcome.status);
      }
      return reply.code(201).send(openOutcome.doc);
    },
  );

  app.post<{ Body: CreateDeliveryOrderBody }>(
    "/delivery",
    {
      preValidation: [createAuthHook(app)],
      schema: { body: createDeliveryOrderBodySchema },
      // Delivery pay is a keyed attempt: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const userId = new Types.ObjectId(req.authSession.id);
      const attemptKey = acceptedAttemptKey(req);
      const attemptIdentity = paymentAttemptIdentity({
        callerId: req.authSession.id,
        method: req.method,
        route:
          req.routeOptions.url ?? req.url.split("?")[0] ?? req.url,
        idempotencyKey: attemptKey,
      });

      const { businessId, ordersArr, paymentMethodArr, deliveryAddress } =
        req.body;

      // Idempotency: if this attempt was already accepted and processed, return the existing SalesInstance.
      const existingSalesInstanceForPayment = await SalesInstance.findOne(
        withSoftDeleteFilter(
          {
            paymentId: attemptIdentity,
            businessId,
            openedAsRole: "customer",
          },
          true,
        ),
      )
        .select("_id salesInstanceStatus")
        .lean();

      if (existingSalesInstanceForPayment?.salesInstanceStatus === "Closed") {
        const existingSalesInstanceDoc = await SalesInstance.findById(
          existingSalesInstanceForPayment._id,
        ).setOptions({ includeDeleted: true })
          .select("dailyReferenceNumber")
          .lean();

        const paidOrders = await Order.find({
          salesInstanceId: existingSalesInstanceForPayment._id,
          billingStatus: "Paid",
        })
          .select("orderNetPrice _id")
          .lean();

        const paidOrderIds = paidOrders.map((o: any) => o._id);
        const totalNetPaidAmount = paidOrders.reduce(
          (acc: number, o: any) => acc + (o.orderNetPrice ?? 0),
          0,
        );
        const receipt = await batchReferenceForOrders(paidOrderIds);

        sendOrderConfirmation(userId, new Types.ObjectId(businessId), {
          dailyReferenceNumber:
            existingSalesInstanceDoc?.dailyReferenceNumber ??
            (existingSalesInstanceForPayment as any).dailyReferenceNumber,
          totalNetPaidAmount,
          orderCount: paidOrders.length,
          orderCode: receipt?.identificationCode,
          flow: "delivery",
          idempotencyKey: attemptKey,
        }).catch(() => {});

        return reply.code(200).send({
          message: "Delivery order already processed for this payment.",
          salesInstanceId: existingSalesInstanceForPayment._id,
          ...receipt,
        });
      }

      if (existingSalesInstanceForPayment) {
        throw conflict(
          "Delivery payment acceptance is already in progress for this payment attempt.",
        );
      }

      const preparedOrders = toPreparedOrders(ordersArr);

      const ordersArrValidationResult = ordersArrValidation(preparedOrders);
      if (ordersArrValidationResult !== true) {
        throw badRequest(ordersArrValidationResult);
      }

      const validPaymentMethods = validatePaymentMethodArray(paymentMethodArr);
      if (validPaymentMethods !== true) {
        throw badRequest(validPaymentMethods);
      }

      const [businessDoc, user] = await Promise.all([
        Business.findOne(withSoftDeleteFilter({ _id: businessId })).lean<IBusiness>(),
        User.findById(userId)
          .select(
            "address personalDetails.firstName personalDetails.lastName username",
          )
          .lean(),
      ]);

      if (!businessDoc) {
        throw notFound("Business not found.");
      }

      if (!businessDoc.acceptsDelivery) {
        throw badRequest("This business does not accept delivery.");
      }

      if (!isDeliveryOpenNow(businessDoc)) {
        throw forbidden("Delivery is currently unavailable.");
      }

      if (!user) {
        throw notFound("User not found!");
      }

      const resolvedDeliveryAddress: IAddress | undefined =
        deliveryAddress ?? (user as { address?: IAddress }).address;

      const deliverySalesPoint = (await SalesPoint.findOne(
        withSoftDeleteFilter({
          businessId,
          salesPointType: "delivery",
        }),
      )
        .select("_id")
        .lean()) as { _id: Types.ObjectId } | null;

      if (!deliverySalesPoint?._id) {
        throw badRequest("Delivery sales point not configured for this business.");
      }

      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        const dailySalesReport = await DailySalesReport.findOne({
          isDailyReportOpen: true,
          businessId,
        })
          .select("dailyReferenceNumber")
          .session(session)
          .lean<IDailySalesReport>();

        const clientNameSource = user as {
          personalDetails?: { firstName?: string; lastName?: string };
          username?: string;
        };
        const clientName =
          clientNameSource.personalDetails?.firstName &&
          clientNameSource.personalDetails?.lastName
            ? `${clientNameSource.personalDetails.firstName} ${clientNameSource.personalDetails.lastName}`
            : (clientNameSource.username ?? undefined);

        // payment-first contract: do not persist SalesInstance/Order until payment is valid
        // (server calculates pricing, then validates payment totals before any writes).
        let dailyReferenceNumber = dailySalesReport?.dailyReferenceNumber;

        const ordersWithPromotions = await applyPromotionsToOrders({
          businessId: new Types.ObjectId(businessId),
          ordersArr: preparedOrders,
          flow: "delivery",
          session,
        });

        if (typeof ordersWithPromotions === "string") {
          throw badRequest(ordersWithPromotions);
        }

        const totalOrderNetPrice = (ordersWithPromotions as IOrder[]).reduce(
          (acc, o) => acc + (o.orderNetPrice ?? 0),
          0,
        );
        const totalPaid = paymentMethodArr.reduce(
          (acc, p) => acc + (p.methodSalesTotal || 0),
          0,
        );

        if (totalPaid < totalOrderNetPrice) {
          throw badRequest(
            "Total amount paid is lower than the total price of the orders!",
          );
        }

        // Only now we create daily reference/report persistence (if needed) and persist SalesInstance/Orders.
        if (dailyReferenceNumber === undefined) {
          const createdDailyReferenceNumber = await createDailySalesReport(
            new Types.ObjectId(businessId),
            session,
          );
          if (typeof createdDailyReferenceNumber === "string") {
            throw badRequest(createdDailyReferenceNumber);
          }
          dailyReferenceNumber = createdDailyReferenceNumber;
        }

        const newSalesInstanceObj: Partial<ISalesInstance> = {
          dailyReferenceNumber,
          salesPointId: deliverySalesPoint._id,
          guests: 1,
          salesInstanceStatus: "Occupied",
          openedByUserId: userId,
          openedAsRole: "customer",
          businessId: new Types.ObjectId(businessId),
          clientName,
          responsibleByUserId: userId,
          paymentId: attemptIdentity,
        };

        const salesInstance = (await createSalesInstance(
          newSalesInstanceObj as ISalesInstance,
          session,
        )) as ISalesInstance | string;

        if (typeof salesInstance === "string") {
          // Race handling: if the attempt-identity unique index rejected the insert, return the existing instance.
          await session.abortTransaction();
          const existing = await SalesInstance.findOne(
            withSoftDeleteFilter(
              {
                paymentId: attemptIdentity,
                businessId,
                openedAsRole: "customer",
              },
              true,
            ),
          )
            .select("_id salesInstanceStatus")
            .lean();

          if (existing) {
            const existingSalesInstanceDoc = await SalesInstance.findById(
              existing._id,
            )
              .setOptions({ includeDeleted: true })
              .select("dailyReferenceNumber")
              .lean();

            const paidOrders = await Order.find({
              salesInstanceId: existing._id,
              billingStatus: "Paid",
            })
              .select("orderNetPrice _id")
              .lean();

            const paidOrderIds = paidOrders.map((o: any) => o._id);
            const totalNetPaidAmount = paidOrders.reduce(
              (acc: number, o: any) => acc + (o.orderNetPrice ?? 0),
              0,
            );
            const receipt = await batchReferenceForOrders(paidOrderIds);

            sendOrderConfirmation(userId, new Types.ObjectId(businessId), {
              dailyReferenceNumber:
                existingSalesInstanceDoc?.dailyReferenceNumber ??
                (existing as any).dailyReferenceNumber,
              totalNetPaidAmount,
              orderCount: paidOrders.length,
              orderCode: receipt?.identificationCode,
              flow: "delivery",
              idempotencyKey: attemptKey,
            }).catch(() => {});

            return reply.code(200).send({
              message: "Delivery order already processed for this payment.",
              salesInstanceId: existing._id,
              ...receipt,
            });
          }

          throw badRequest(salesInstance);
        }

        const createdOrders = (await createOrders(
          String(dailyReferenceNumber),
          ordersWithPromotions as IOrder[],
          userId,
          "customer",
          (salesInstance as ISalesInstance)._id as Types.ObjectId,
          new Types.ObjectId(businessId),
          session,
        )) as IOrder[] | string;

        if (typeof createdOrders === "string") {
          throw badRequest(createdOrders);
        }

        const closeOrdersResult = await closeOrders(
          createdOrders.map((order) => order._id as Types.ObjectId),
          paymentMethodArr,
          salesInstance._id as Types.ObjectId,
          session,
        );

        if (typeof closeOrdersResult === "string") {
          throw badRequest(closeOrdersResult);
        }

        const createdOrderIds = createdOrders.map(
          (order) => order._id as Types.ObjectId,
        );
        const receipt = await batchReferenceForOrders(
          createdOrderIds,
          session,
        );

        const totalNetPaidAmount = createdOrders.reduce(
          (acc: number, order: { orderNetPrice: number }) =>
            acc + order.orderNetPrice,
          0,
        );
        const responseBody = {
          message: "Delivery order created successfully.",
          salesInstanceId: salesInstance._id,
          deliveryAddress: resolvedDeliveryAddress,
          ...receipt,
        };

        await completeAttemptInTransaction(req, session, {
          statusCode: 201,
          body: responseBody,
        });
        await session.commitTransaction();

        checkLowStockAndNotify(new Types.ObjectId(businessId)).catch(() => {});

        sendOrderConfirmation(userId, new Types.ObjectId(businessId), {
          dailyReferenceNumber,
          totalNetPaidAmount,
          orderCount: createdOrders.length,
          orderCode: receipt?.identificationCode,
          flow: "delivery",
          clientName,
          deliveryAddress: resolvedDeliveryAddress as any,
          idempotencyKey: attemptKey,
        }).catch(() => {});

        return reply.code(201).send(responseBody);
      } catch (error) {
        await session.abortTransaction().catch(() => undefined);
        throw error;
      } finally {
        session.endSession();
      }
    },
  );

  app.post<{
    Params: SelfOrderingLocationIdParams;
    Body: CreateSelfOrderBody;
  }>(
    "/selfOrderingLocation/:selfOrderingLocationId",
    {
      preValidation: [createAuthHook(app)],
      schema: {
        params: selfOrderingLocationIdParamsSchema,
        body: createSelfOrderBodySchema,
      },
      // Self-order pay is a keyed attempt: retries replay the first outcome.
      config: KEYED_ATTEMPT,
    },
    async (req, reply) => {
      if (!req.authSession || req.authSession.type !== "user") {
        throw unauthorized("Unauthorized");
      }
      const userId = new Types.ObjectId(req.authSession.id);
      const attemptKey = acceptedAttemptKey(req);
      const attemptIdentity = paymentAttemptIdentity({
        callerId: req.authSession.id,
        method: req.method,
        route:
          req.routeOptions.url ?? req.url.split("?")[0] ?? req.url,
        idempotencyKey: attemptKey,
      });

      const { selfOrderingLocationId } = req.params;
      const { businessId, ordersArr, paymentMethodArr } = req.body;

      // Idempotency: if this attempt was already accepted and processed, return the existing SalesInstance.
      const existingSalesInstanceForPayment = await SalesInstance.findOne(
        withSoftDeleteFilter(
          {
            paymentId: attemptIdentity,
            businessId,
            openedAsRole: "customer",
          },
          true,
        ),
      )
        .select("_id salesInstanceStatus")
        .lean();

      if (existingSalesInstanceForPayment?.salesInstanceStatus === "Closed") {
        const existingSalesInstanceDoc = await SalesInstance.findById(
          existingSalesInstanceForPayment._id,
        ).setOptions({ includeDeleted: true })
          .select("dailyReferenceNumber")
          .lean();

        const paidOrders = await Order.find({
          salesInstanceId: existingSalesInstanceForPayment._id,
          billingStatus: "Paid",
        })
          .select("orderNetPrice _id")
          .lean();

        const paidOrderIds = paidOrders.map((o: any) => o._id);
        const totalNetPaidAmount = paidOrders.reduce(
          (acc: number, o: any) => acc + (o.orderNetPrice ?? 0),
          0,
        );
        const receipt = await batchReferenceForOrders(paidOrderIds);

        sendOrderConfirmation(userId, new Types.ObjectId(businessId), {
          dailyReferenceNumber:
            existingSalesInstanceDoc?.dailyReferenceNumber ??
            (existingSalesInstanceForPayment as any).dailyReferenceNumber,
          totalNetPaidAmount,
          orderCount: paidOrders.length,
          orderCode: receipt?.identificationCode,
          flow: "selfOrder",
          idempotencyKey: attemptKey,
        }).catch(() => {});

        return reply.code(200).send({
          message: "Self-order already processed for this payment.",
          salesInstanceId: existingSalesInstanceForPayment._id,
          ...receipt,
        });
      }

      if (existingSalesInstanceForPayment) {
        throw conflict(
          "Self-order payment acceptance is already in progress for this payment attempt.",
        );
      }

      const preparedOrders = toPreparedOrders(ordersArr);

      const ordersArrValidationResult = ordersArrValidation(preparedOrders);
      if (ordersArrValidationResult !== true) {
        throw badRequest(ordersArrValidationResult);
      }

      const validPaymentMethods = validatePaymentMethodArray(paymentMethodArr);
      if (validPaymentMethods !== true) {
        throw badRequest(validPaymentMethods);
      }

      const salesPoint = (await SalesPoint.findOne(
        withSoftDeleteFilter({ _id: selfOrderingLocationId }),
      )
        .select("selfOrdering businessId")
        .lean()) as {
        selfOrdering: boolean;
        businessId: Types.ObjectId | { _id: Types.ObjectId };
      } | null;

      if (!salesPoint || salesPoint.selfOrdering !== true) {
        throw badRequest("Self-ordering is not available at this table.");
      }

      const salesPointBusinessId =
        typeof salesPoint.businessId === "object" &&
        salesPoint.businessId !== null &&
        "_id" in salesPoint.businessId
          ? (salesPoint.businessId as { _id: Types.ObjectId })._id
          : (salesPoint.businessId as Types.ObjectId);

      if (salesPointBusinessId.toString() !== businessId.toString()) {
        throw badRequest("Sales point does not belong to this business.");
      }

      const business = await Business.findOne(
        withSoftDeleteFilter({ _id: businessId }),
      ).lean<IBusiness>();
      if (!business) {
        throw notFound("Business not found.");
      }
      if (!isBusinessOpenNow(business)) {
        throw forbidden("Business is currently closed for service.");
      }

      const effectiveRole = await getEffectiveUserRoleAtTime({
        userId,
        businessId: new Types.ObjectId(businessId),
      });

      if (effectiveRole === "employee") {
        throw forbidden(
          "On-duty employees cannot start customer self-order via QR. Use the employee open/occupy flow instead.",
        );
      }

      const existingEmployeeOpenInstance =
        await pointBusyForCustomerSelfOrder({
          salesPointId: new Types.ObjectId(selfOrderingLocationId),
          businessId: new Types.ObjectId(businessId),
        });

      if (existingEmployeeOpenInstance) {
        throw conflict(
          "Table is being served by staff. Self-ordering is not available until the table is closed.",
        );
      }

      const userDoc = (await User.findById(userId)
        .select("personalDetails.firstName personalDetails.lastName username")
        .lean()) as {
        personalDetails?: { firstName?: string; lastName?: string };
        username?: string;
      } | null;

      if (!userDoc) {
        throw notFound("User not found!");
      }

      const clientName =
        userDoc.personalDetails?.firstName && userDoc.personalDetails?.lastName
          ? `${userDoc.personalDetails.firstName} ${userDoc.personalDetails.lastName}`
          : (userDoc.username ?? undefined);

      const session = await mongoose.startSession();
      session.startTransaction();

      try {
        const dailySalesReport = await DailySalesReport.findOne({
          isDailyReportOpen: true,
          businessId,
        })
          .select("dailyReferenceNumber")
          .session(session)
          .lean<IDailySalesReport>();

        // payment-first contract: do not persist DailySalesReport/SalesInstance/Order
        // until payment totals are validated.
        let dailyReferenceNumber = dailySalesReport
          ? dailySalesReport.dailyReferenceNumber
          : undefined;

        const pricedOrders = await applyPromotionsToOrders({
          businessId: new Types.ObjectId(businessId),
          ordersArr: preparedOrders,
          flow: "seated",
          session,
        });

        if (typeof pricedOrders === "string") {
          throw badRequest(pricedOrders);
        }

        const costs = await recomputeOrderCosts({
          lines: preparedOrders,
          session,
        });
        for (let i = 0; i < pricedOrders.length; i++) {
          pricedOrders[i].orderCostPrice = costs[i];
        }

        for (let i = 0; i < pricedOrders.length; i++) {
          if (!orderPriceMatches(preparedOrders[i], pricedOrders[i])) {
            throw badRequest(
              "Order price or promotion does not match server calculation",
            );
          }
        }

        // Task 10: do not persist Order docs until payment is valid.
        // Validate payment totals against the server-calculated total net price.
        const totalOrderNetPrice = (pricedOrders as IOrder[]).reduce(
          (acc, o) => acc + (o.orderNetPrice ?? 0),
          0,
        );
        const totalPaid = paymentMethodArr.reduce(
          (acc, p) => acc + (p.methodSalesTotal || 0),
          0,
        );
        if (totalPaid < totalOrderNetPrice) {
          throw badRequest(
            "Total amount paid is lower than the total price of the orders!",
          );
        }

        // payment-first contract: only persist DailySalesReport/SalesInstance/Orders after totals validation
        if (dailyReferenceNumber === undefined) {
          const createdDailyReferenceNumber = await createDailySalesReport(
            new Types.ObjectId(businessId),
            session,
          );
          if (typeof createdDailyReferenceNumber === "string") {
            throw badRequest(createdDailyReferenceNumber);
          }
          dailyReferenceNumber = createdDailyReferenceNumber;
        }

        const newSalesInstanceObj = {
          dailyReferenceNumber,
          salesPointId: new Types.ObjectId(selfOrderingLocationId),
          guests: 1,
          salesInstanceStatus: "Occupied",
          openedByUserId: userId,
          openedAsRole: "customer" as const,
          businessId: new Types.ObjectId(businessId),
          clientName,
          paymentId: attemptIdentity,
        };

        const salesInstanceResult = (await createSalesInstance(
          newSalesInstanceObj as ISalesInstance,
          session,
        )) as ISalesInstance | string;

        if (typeof salesInstanceResult === "string") {
          // Race handling: if the attempt-identity unique index rejected the insert, return the existing instance.
          await session.abortTransaction();
          const existing = await SalesInstance.findOne(
            withSoftDeleteFilter(
              {
                paymentId: attemptIdentity,
                businessId,
                openedAsRole: "customer",
              },
              true,
            ),
          )
            .select("_id salesInstanceStatus")
            .lean();

          if (existing) {
            const existingSalesInstanceDoc = await SalesInstance.findById(
              existing._id,
            )
              .setOptions({ includeDeleted: true })
              .select("dailyReferenceNumber")
              .lean();

            const paidOrders = await Order.find({
              salesInstanceId: existing._id,
              billingStatus: "Paid",
            })
              .select("orderNetPrice _id")
              .lean();

            const paidOrderIds = paidOrders.map((o: any) => o._id);
            const totalNetPaidAmount = paidOrders.reduce(
              (acc: number, o: any) => acc + (o.orderNetPrice ?? 0),
              0,
            );
            const receipt = await batchReferenceForOrders(paidOrderIds);

            sendOrderConfirmation(userId, new Types.ObjectId(businessId), {
              dailyReferenceNumber:
                existingSalesInstanceDoc?.dailyReferenceNumber ??
                (dailyReferenceNumber as any),
              totalNetPaidAmount,
              orderCount: paidOrders.length,
              orderCode: receipt?.identificationCode,
              flow: "selfOrder",
              idempotencyKey: attemptKey,
            }).catch(() => {});

            return reply.code(200).send({
              message: "Self-order already processed for this payment.",
              salesInstanceId: existing._id,
              ...receipt,
            });
          }

          throw badRequest(salesInstanceResult);
        }

        const salesInstance = salesInstanceResult;

        const createdOrders = await createOrders(
          String(dailyReferenceNumber),
          preparedOrders,
          userId,
          "customer",
          salesInstance._id as Types.ObjectId,
          new Types.ObjectId(businessId),
          session,
        );

        if (typeof createdOrders === "string") {
          throw badRequest(createdOrders);
        }

        const createdOrdersIds: Types.ObjectId[] = (
          createdOrders as IOrder[]
        ).map((order: { _id: Types.ObjectId }) => order._id);

        const closeOrdersResult = await closeOrders(
          createdOrdersIds,
          paymentMethodArr,
          salesInstance._id as Types.ObjectId,
          session,
        );

        if (closeOrdersResult !== true) {
          throw badRequest(closeOrdersResult);
        }

        const createdOrderIds = (createdOrders as IOrder[]).map(
          (order) => order._id as Types.ObjectId,
        );
        const receipt = await batchReferenceForOrders(
          createdOrderIds,
          session,
        );

        const totalNetPaidAmount = (createdOrders as IOrder[]).reduce(
          (acc: number, order: { orderNetPrice: number }) =>
            acc + order.orderNetPrice,
          0,
        );
        const responseBody = {
          message: "Customer self ordering created",
          ...receipt,
        };

        await completeAttemptInTransaction(req, session, {
          statusCode: 201,
          body: responseBody,
        });
        await session.commitTransaction();

        const businessIdObjectId = new Types.ObjectId(businessId);
        checkLowStockAndNotify(businessIdObjectId).catch(() => {});
        sendOrderConfirmation(userId, businessIdObjectId, {
          dailyReferenceNumber,
          totalNetPaidAmount,
          orderCount: (createdOrders as IOrder[]).length,
          orderCode: receipt?.identificationCode,
          flow: "selfOrder",
          clientName,
          idempotencyKey: attemptKey,
        }).catch(() => {});

        return reply.code(201).send(responseBody);
      } catch (error) {
        await session.abortTransaction().catch(() => undefined);
        throw error;
      } finally {
        session.endSession();
      }
    },
  );
};
