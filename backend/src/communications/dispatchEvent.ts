import { Types } from "mongoose";
import type {
  NotificationContent,
  NotificationTemplateKey,
} from "restaurant-pos-packages/interfaces/INotification";
import User from "../models/user.ts";
import Business from "../models/business.ts";
import emailChannel from "./channels/emailChannel.ts";
import inAppChannel from "./channels/inAppChannel.ts";
import buildOrderReceiptTemplate from "./templates/orderReceiptTemplate.ts";
import buildReservationTemplate from "./templates/reservationTemplate.ts";
import {
  buildBusinessProfileUpdatedEmailBody,
  partitionBusinessProfileChangedFields,
} from "./templates/businessProfileUpdatedTemplate.ts";
import { resolveManagersByPolicy } from "./recipientResolvers/managerRecipientPolicy.ts";
import type {
  CommunicationsChannel,
  CommunicationsChannelResult,
  CommunicationsDispatchOptions,
  CommunicationsDispatchResult,
  CommunicationsEventName,
  CommunicationsEventPayload,
  CommunicationsEventPayloadMap,
  NotificationType,
} from "./types.ts";
import {
  recordChannelResult,
  recordDispatchAttempt,
  recordDispatchResult,
} from "./observability/metrics.ts";

const VENUE_INITIATED_EMAIL_EVENTS = new Set<CommunicationsEventName>([
  "ORDER_CONFIRMED",
  "CUSTOMER_DOCUMENT_COPY",
  "RESERVATION_PENDING",
  "RESERVATION_DECIDED",
  "BUSINESS_PROFILE_UPDATED",
]);

const readVenueTradeName = async (
  businessId?: Types.ObjectId,
): Promise<string | undefined> => {
  if (!businessId) return undefined;
  const business = (await Business.findById(businessId)
    .select("tradeName")
    .lean()) as { tradeName?: string } | null;
  const tradeName = business?.tradeName?.trim();
  return tradeName || undefined;
};

const LOG_PREFIX = "[communications][dispatchEvent]";
const DISPATCH_SCOPE = "communications.dispatch";
const DEFAULT_IDEMPOTENCY_WINDOW_MS = 5 * 60 * 1000;
const recentDispatches = new Map<string, number>();

const createCorrelationId = (): string =>
  `comm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const getIdempotencyWindowMs = (windowOverride?: number): number => {
  if (typeof windowOverride === "number" && Number.isFinite(windowOverride)) {
    return Math.max(1_000, Math.floor(windowOverride));
  }
  const raw = Number(
    process.env.COMMUNICATIONS_IDEMPOTENCY_WINDOW_MS ?? DEFAULT_IDEMPOTENCY_WINDOW_MS
  );
  if (!Number.isFinite(raw)) return DEFAULT_IDEMPOTENCY_WINDOW_MS;
  return Math.max(1_000, Math.floor(raw));
};

const cleanupExpiredIdempotencyEntries = (now: number, windowMs: number): void => {
  recentDispatches.forEach((timestamp, key) => {
    if (now - timestamp > windowMs) {
      recentDispatches.delete(key);
    }
  });
};

const isChannelEnabled = (channel: CommunicationsChannel): boolean => {
  if (channel === "email") {
    return process.env.COMMUNICATIONS_EMAIL_ENABLED !== "false";
  }
  if (channel === "inApp") {
    return process.env.COMMUNICATIONS_INAPP_ENABLED !== "false";
  }
  return process.env.COMMUNICATIONS_INAPP_LIVE_ENABLED !== "false";
};

const getUserEmail = async (userId: Types.ObjectId): Promise<string | null> => {
  const user = (await User.findById(userId)
    .select("personalDetails.email")
    .lean()) as { personalDetails?: { email?: string } } | null;

  return user?.personalDetails?.email?.trim() || null;
};

const getUserEmails = async (userIds: Types.ObjectId[]): Promise<string[]> => {
  if (userIds.length === 0) return [];
  const rows = (await User.find({
    _id: { $in: userIds },
  })
    .select("personalDetails.email")
    .lean()) as Array<{ personalDetails?: { email?: string } }>;
  const emails = rows
    .map((entry) => entry?.personalDetails?.email?.trim())
    .filter((e): e is string => typeof e === "string" && e.length > 0);
  return [...new Set(emails)];
};

const shouldUseChannel = (
  channel: CommunicationsChannel,
  options?: CommunicationsDispatchOptions
): boolean => {
  if (!isChannelEnabled(channel)) return false;
  if (!options?.preferredChannels?.length) return true;
  return options.preferredChannels.includes(channel);
};

const logChannelResult = (input: {
  eventName: CommunicationsEventName;
  correlationId: string;
  businessId?: Types.ObjectId;
  result: CommunicationsChannelResult;
}): void => {
  console.info({
    scope: DISPATCH_SCOPE,
    stage: "channel_result",
    eventName: input.eventName,
    correlationId: input.correlationId,
    channel: input.result.channel,
    success: input.result.success,
    sentCount: input.result.sentCount ?? 0,
    error: input.result.error,
    businessId: input.businessId?.toString(),
  });
};

interface DispatchContext {
  eventName: CommunicationsEventName;
  correlationId: string;
  fireAndForget: boolean;
  businessId?: Types.ObjectId;
  safeInAppSend: (input: {
    content: NotificationContent;
    notificationType?: NotificationType;
    businessId: Types.ObjectId;
    recipients: {
      customerUserIds?: Types.ObjectId[];
      employeeIds?: Types.ObjectId[];
      employeeUserIds?: Types.ObjectId[];
    };
  }) => Promise<void>;
  safeEmailSend: (input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    businessId: Types.ObjectId;
  }) => Promise<void>;
  safeEmailSendToEach: (input: {
    recipients: string[];
    subject: string;
    text: string;
    businessId: Types.ObjectId;
  }) => Promise<void>;
}

type EventHandler<E extends CommunicationsEventName> = (
  payload: CommunicationsEventPayloadMap[E],
  ctx: DispatchContext
) => Promise<void>;

const handleOrderConfirmed: EventHandler<"ORDER_CONFIRMED"> = async (p, ctx) => {
  const message = buildOrderReceiptTemplate(p);
  const email = await getUserEmail(p.userId);

  if (email) {
    await ctx.safeEmailSend({
      to: email,
      subject: `Order confirmation - Ref ${p.orderCode ?? String(p.dailyReferenceNumber)}`,
      text: message,
      businessId: p.businessId,
    });
  }

  await ctx.safeInAppSend({
    content: buildOrderConfirmedContent(p),
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { customerUserIds: [p.userId] },
  });
};

const handleCustomerDocumentCopy: EventHandler<"CUSTOMER_DOCUMENT_COPY"> = async (
  p,
  ctx,
) => {
  await ctx.safeEmailSend({
    to: p.to,
    subject: p.subject,
    text: p.text,
    html: p.html,
    businessId: p.businessId,
  });
};

const buildOrderConfirmedContent = (
  p: CommunicationsEventPayloadMap["ORDER_CONFIRMED"],
): NotificationContent => ({
  kind: "template",
  key: "notifications.templates.orderConfirmed",
  params: {
    reference: p.orderCode ?? String(p.dailyReferenceNumber),
    orderCount: p.orderCount,
    totalAmount: p.totalNetPaidAmount,
    ...(p.flow ? { flow: p.flow } : {}),
    ...(p.clientName ? { clientName: p.clientName } : {}),
    ...(p.deliveryAddress ? { deliveryAddress: p.deliveryAddress } : {}),
  },
});

const handleReservationPending: EventHandler<"RESERVATION_PENDING"> = async (
  p,
  ctx
) => {
  const baseMessage = buildReservationTemplate({
    reservationId: p.reservationId,
    status: "Pending",
    reservationStart: p.reservationStart,
    guestCount: p.guestCount,
    description: p.description,
  });
  const email = await getUserEmail(p.userId);

  if (email) {
    await ctx.safeEmailSend({
      to: email,
      subject: `Reservation request received - Ref ${p.reservationId.toString()}`,
      text: baseMessage,
      businessId: p.businessId,
    });
  }

  await ctx.safeInAppSend({
    content: buildReservationContent(
      p,
      "notifications.templates.reservationPending",
    ),
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { customerUserIds: [p.userId] },
  });

  const managers = await resolveManagersByPolicy({
    businessId: p.businessId,
    eventName: ctx.eventName,
  });

  if (managers.employeeIds.length > 0) {
    await ctx.safeInAppSend({
      content: buildReservationContent(
        p,
        "notifications.templates.reservationPendingManager",
      ),
      notificationType: "Info",
      businessId: p.businessId,
      recipients: { employeeIds: managers.employeeIds },
    });
  }
};

const buildReservationContent = (
  p: {
    reservationId: Types.ObjectId;
    reservationStart: Date;
    guestCount: number;
    description?: string;
  },
  key: Extract<
    NotificationTemplateKey,
    `notifications.templates.reservation${string}`
  >,
): NotificationContent => ({
  kind: "template",
  key,
  params: {
    reference: p.reservationId.toString(),
    guestCount: p.guestCount,
    reservationStart: p.reservationStart.toISOString(),
    ...(p.description ? { description: p.description } : {}),
  },
});

const handleReservationDecided: EventHandler<"RESERVATION_DECIDED"> = async (
  p,
  ctx
) => {
  const message = buildReservationTemplate({
    reservationId: p.reservationId,
    status: p.status,
    reservationStart: p.reservationStart,
    guestCount: p.guestCount,
    description: p.description,
  });
  const email = await getUserEmail(p.userId);

  if (email) {
    await ctx.safeEmailSend({
      to: email,
      subject: `Reservation ${p.status.toLowerCase()} - Ref ${p.reservationId.toString()}`,
      text: message,
      businessId: p.businessId,
    });
  }

  await ctx.safeInAppSend({
    content: buildReservationContent(
      p,
      p.status === "Confirmed"
        ? "notifications.templates.reservationConfirmed"
        : "notifications.templates.reservationCancelled",
    ),
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { customerUserIds: [p.userId] },
  });
};

const handleLowStockAlert: EventHandler<"LOW_STOCK_ALERT"> = async (p, ctx) => {
  const managers = await resolveManagersByPolicy({
    businessId: p.businessId,
    eventName: ctx.eventName,
  });

  if (managers.employeeIds.length > 0) {
    await ctx.safeInAppSend({
      content: {
        kind: "template",
        key: "notifications.templates.lowStock",
        params: {
          items: p.lowStockItems.map((item) => ({
            name: item.name,
            currentCount: item.currentCount,
            threshold: item.threshold,
          })),
        },
      },
      notificationType: "Warning",
      businessId: p.businessId,
      recipients: { employeeIds: managers.employeeIds },
    });
  }
};

const handleMonthlyReportReady: EventHandler<"MONTHLY_REPORT_READY"> = async (
  p,
  ctx
) => {
  const managers = await resolveManagersByPolicy({
    businessId: p.businessId,
    eventName: ctx.eventName,
  });

  if (managers.employeeIds.length > 0) {
    await ctx.safeInAppSend({
      content: {
        kind: "template",
        key: "notifications.templates.monthlyReportReady",
        params: { monthLabel: p.monthLabel },
      },
      notificationType: "Info",
      businessId: p.businessId,
      recipients: { employeeIds: managers.employeeIds },
    });
  }
};

const handleWeeklyReportReady: EventHandler<"WEEKLY_REPORT_READY"> = async (
  p,
  ctx
) => {
  const managers = await resolveManagersByPolicy({
    businessId: p.businessId,
    eventName: ctx.eventName,
  });

  if (managers.employeeIds.length > 0) {
    await ctx.safeInAppSend({
      content: {
        kind: "template",
        key: "notifications.templates.weeklyReportReady",
        params: { weekLabel: p.weekLabel },
      },
      notificationType: "Info",
      businessId: p.businessId,
      recipients: { employeeIds: managers.employeeIds },
    });
  }
};

const handleBusinessProfileUpdated: EventHandler<"BUSINESS_PROFILE_UPDATED"> = async (
  p,
  ctx
) => {
  const managers = await resolveManagersByPolicy({
    businessId: p.businessId,
    eventName: ctx.eventName,
  });
  if (managers.employeeIds.length === 0) return;

  const { safeLabels, sensitiveFieldCount } =
    partitionBusinessProfileChangedFields(p.changedFields);
  await ctx.safeInAppSend({
    content: {
      kind: "template",
      key: "notifications.templates.businessProfileUpdated",
      params: {
        actor: {
          source: p.actor.source,
          ...(p.actor.role ? { role: p.actor.role } : {}),
          ...(p.actor.email ? { email: p.actor.email } : {}),
        },
        fields: safeLabels,
        sensitiveFieldCount,
      },
    },
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { employeeIds: managers.employeeIds },
  });

  const managerEmails = await getUserEmails(managers.userIds);
  if (managerEmails.length === 0) return;

  const text = buildBusinessProfileUpdatedEmailBody(p);
  await ctx.safeEmailSendToEach({
    recipients: managerEmails,
    subject: "Business profile updated",
    text,
    businessId: p.businessId,
  });
};

const buildTabHandoverRequestedContent = (
  p: CommunicationsEventPayloadMap["TAB_HANDOVER_REQUESTED"],
): NotificationContent => ({
  kind: "template",
  key: "notifications.templates.tabHandoverRequested",
  params: {
    requesterName: p.requesterName ?? "",
    tabLabel: p.salesPointName ?? "",
    salesInstanceId: p.salesInstanceId.toString(),
  },
});

const buildTabHandoverDecidedContent = (
  p: CommunicationsEventPayloadMap["TAB_HANDOVER_DECIDED"],
): NotificationContent => ({
  kind: "template",
  key: "notifications.templates.tabHandoverDecided",
  params: {
    tabLabel: p.salesPointName ?? "",
    outcome: p.outcome,
    salesInstanceId: p.salesInstanceId.toString(),
  },
});

const handleTabHandoverRequested: EventHandler<"TAB_HANDOVER_REQUESTED"> = async (
  p,
  ctx
) => {
  await ctx.safeInAppSend({
    content: buildTabHandoverRequestedContent(p),
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { employeeUserIds: [p.responsibleByUserId] },
  });
};

const handleTabHandoverDecided: EventHandler<"TAB_HANDOVER_DECIDED"> = async (
  p,
  ctx
) => {
  await ctx.safeInAppSend({
    content: buildTabHandoverDecidedContent(p),
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { employeeUserIds: [p.requesterUserId] },
  });
};

const buildOrdersTakenFromTabContent = (
  p: CommunicationsEventPayloadMap["ORDERS_TAKEN_FROM_TAB"],
): NotificationContent => ({
  kind: "template",
  key: "notifications.templates.ordersTakenFromTab",
  params: {
    receiverName: p.receiverName ?? "",
    tabLabel: p.sourceSalesPointName ?? "",
    salesInstanceId: p.sourceSalesInstanceId.toString(),
  },
});

const handleOrdersTakenFromTab: EventHandler<"ORDERS_TAKEN_FROM_TAB"> = async (
  p,
  ctx
) => {
  await ctx.safeInAppSend({
    content: buildOrdersTakenFromTabContent(p),
    notificationType: "Info",
    businessId: p.businessId,
    recipients: { employeeUserIds: [p.sourceResponsibleByUserId] },
  });
};

const eventHandlers: {
  [K in CommunicationsEventName]: EventHandler<K>;
} = {
  ORDER_CONFIRMED: handleOrderConfirmed,
  CUSTOMER_DOCUMENT_COPY: handleCustomerDocumentCopy,
  RESERVATION_PENDING: handleReservationPending,
  RESERVATION_DECIDED: handleReservationDecided,
  LOW_STOCK_ALERT: handleLowStockAlert,
  MONTHLY_REPORT_READY: handleMonthlyReportReady,
  WEEKLY_REPORT_READY: handleWeeklyReportReady,
  BUSINESS_PROFILE_UPDATED: handleBusinessProfileUpdated,
  TAB_HANDOVER_REQUESTED: handleTabHandoverRequested,
  TAB_HANDOVER_DECIDED: handleTabHandoverDecided,
  ORDERS_TAKEN_FROM_TAB: handleOrdersTakenFromTab,
};

export const dispatchEvent = async <E extends CommunicationsEventName>(
  eventName: E,
  payload: CommunicationsEventPayload<E>,
  options?: CommunicationsDispatchOptions
): Promise<CommunicationsDispatchResult> => {
  const correlationId = options?.correlationId ?? createCorrelationId();
  const fireAndForget = options?.fireAndForget ?? true;
  const channelResults: CommunicationsChannelResult[] = [];
  const businessId = (payload as { businessId?: Types.ObjectId })?.businessId;
  const idempotencyWindowMs = getIdempotencyWindowMs(options?.idempotencyWindowMs);
  const rawIdempotencyKey = options?.idempotencyKey?.trim();
  const idempotencyKey =
    rawIdempotencyKey && rawIdempotencyKey.length > 0
      ? `${eventName}::${businessId?.toString() ?? "N/A"}::${rawIdempotencyKey}`
      : null;
  const canUseInAppChannel = shouldUseChannel("inApp", options);
  const canUseEmailChannel = shouldUseChannel("email", options);

  recordDispatchAttempt(eventName);
  console.info({
    scope: DISPATCH_SCOPE,
    stage: "attempt",
    eventName,
    correlationId,
    fireAndForget,
    businessId: businessId?.toString(),
    idempotencyKey: idempotencyKey ?? undefined,
  });

  if (idempotencyKey) {
    const now = Date.now();
    // Keep the in-memory idempotency map bounded by dropping stale keys first.
    cleanupExpiredIdempotencyEntries(now, idempotencyWindowMs);
    const lastRunAt = recentDispatches.get(idempotencyKey);
    if (lastRunAt && now - lastRunAt < idempotencyWindowMs) {
      console.info({
        scope: DISPATCH_SCOPE,
        stage: "idempotency_skipped",
        eventName,
        correlationId,
        idempotencyKey,
        idempotencyWindowMs,
        businessId: businessId?.toString(),
      });
      return {
        eventName,
        success: true,
        channels: [],
        correlationId,
      };
    }
    recentDispatches.set(idempotencyKey, now);
  }

  const safeInAppSend = async (input: {
    content: NotificationContent;
    notificationType?: NotificationType;
    businessId: Types.ObjectId;
    recipients: {
      customerUserIds?: Types.ObjectId[];
      employeeIds?: Types.ObjectId[];
      employeeUserIds?: Types.ObjectId[];
    };
  }) => {
    if (!canUseInAppChannel) return;
    const result = await inAppChannel.send({
      ...input,
      eventName,
      correlationId,
      fireAndForget,
    });
    publishChannelResult(result);
  };

  let venueTradeName: string | undefined;
  let venueTradeNameLoaded = false;
  const venueSenderName = async (): Promise<string | undefined> => {
    if (!VENUE_INITIATED_EMAIL_EVENTS.has(eventName)) return undefined;
    if (!venueTradeNameLoaded) {
      venueTradeNameLoaded = true;
      venueTradeName = await readVenueTradeName(businessId);
    }
    return venueTradeName;
  };

  const deliverEmail = async (input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    businessId: Types.ObjectId;
  }): Promise<CommunicationsChannelResult | null> => {
    if (!canUseEmailChannel) return null;
    const displayName = await venueSenderName();
    return emailChannel.send({
      to: input.to,
      subject: input.subject,
      text: input.text,
      ...(input.html ? { html: input.html } : {}),
      businessId: input.businessId,
      eventName,
      correlationId,
      ...(displayName ? { displayName } : {}),
    });
  };

  const publishChannelResult = (result: CommunicationsChannelResult) => {
    channelResults.push(result);
    recordChannelResult(eventName, result.channel, result.success);
    logChannelResult({ eventName, correlationId, businessId, result });
  };

  const safeEmailSend = async (input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    businessId: Types.ObjectId;
  }) => {
    const result = await deliverEmail(input);
    if (result) publishChannelResult(result);
  };

  const safeEmailSendToEach = async (input: {
    recipients: string[];
    subject: string;
    text: string;
    businessId: Types.ObjectId;
  }) => {
    const sends: CommunicationsChannelResult[] = [];
    for (const to of input.recipients) {
      const result = await deliverEmail({
        to,
        subject: input.subject,
        text: input.text,
        businessId: input.businessId,
      });
      if (result) sends.push(result);
    }
    if (sends.length === 0) return;

    const sentCount = sends.filter((result) => result.success).length;
    const failure = sends.find((result) => !result.success);
    publishChannelResult({
      channel: "email",
      success: sentCount === sends.length,
      sentCount,
      ...(failure ? { error: failure.error ?? "Email send failed" } : {}),
    });
  };

  const handler = eventHandlers[eventName];
  if (!handler) {
    throw new Error(`${LOG_PREFIX} Unsupported event handler for ${eventName}`);
  }
  await handler(payload as CommunicationsEventPayloadMap[E], {
    eventName,
    correlationId,
    fireAndForget,
    businessId,
    safeInAppSend,
    safeEmailSend,
    safeEmailSendToEach,
  });

  const success = channelResults.length === 0 || channelResults.every((r) => r.success);
  recordDispatchResult(eventName, success);

  const result: CommunicationsDispatchResult = {
    eventName,
    success,
    channels: channelResults,
    correlationId,
  };

  console.info({
    scope: DISPATCH_SCOPE,
    stage: "result",
    eventName,
    correlationId,
    success,
    channelCount: channelResults.length,
    businessId: businessId?.toString(),
  });

  if (!success && !fireAndForget) {
    const failures = channelResults
      .filter((entry) => !entry.success)
      .map((entry) => `${entry.channel}: ${entry.error ?? "unknown error"}`)
      .join(" | ");
    console.warn({
      scope: DISPATCH_SCOPE,
      stage: "failure_replay_policy",
      eventName,
      correlationId,
      persistFailedDispatch: false,
      replayQueueStatus: "not_enabled_initial_version",
      businessId: businessId?.toString(),
    });
    throw new Error(`${LOG_PREFIX} Dispatch failed for ${eventName}: ${failures}`);
  }

  return result;
};

export default dispatchEvent;

