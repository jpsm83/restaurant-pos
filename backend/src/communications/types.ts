import { Types } from "mongoose";
import type { ClientSession } from "mongoose";
import type { NotificationContent } from "restaurant-pos-packages/interfaces/INotification";

export type CommunicationsChannel = "email" | "inApp" | "liveInApp";

export type NotificationType =
  | "Info"
  | "Warning"
  | "Emergency"
  | "Message"
  | "Promotion"
  | "Birthday"
  | "Event";

export type OrderConfirmationFlow = "delivery" | "selfOrder";

export type CommunicationsEventName =
  | "ORDER_CONFIRMED"
  | "CUSTOMER_DOCUMENT_COPY"
  | "RESERVATION_PENDING"
  | "RESERVATION_DECIDED"
  | "LOW_STOCK_ALERT"
  | "MONTHLY_REPORT_READY"
  | "WEEKLY_REPORT_READY"
  | "BUSINESS_PROFILE_UPDATED"
  | "TAB_HANDOVER_REQUESTED"
  | "TAB_HANDOVER_DECIDED"
  | "ORDERS_TAKEN_FROM_TAB";

export interface OrderConfirmedEventPayload {
  businessId: Types.ObjectId;
  userId: Types.ObjectId;
  dailyReferenceNumber: string | number;
  totalNetPaidAmount: number;
  orderCount: number;
  orderCode?: string;
  flow?: OrderConfirmationFlow;
  clientName?: string;
  deliveryAddress?: {
    street?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  };
}

export interface CustomerDocumentCopyEventPayload {
  businessId: Types.ObjectId;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface ReservationPendingEventPayload {
  businessId: Types.ObjectId;
  userId: Types.ObjectId;
  reservationId: Types.ObjectId;
  reservationStart: Date;
  guestCount: number;
  description?: string;
}

export interface ReservationDecidedEventPayload {
  businessId: Types.ObjectId;
  userId: Types.ObjectId;
  reservationId: Types.ObjectId;
  reservationStart: Date;
  guestCount: number;
  description?: string;
  status: "Confirmed" | "Cancelled";
}

export interface LowStockItemPayload {
  supplierGoodId: Types.ObjectId;
  name: string;
  currentCount: number;
  threshold: number;
}

export interface LowStockAlertEventPayload {
  businessId: Types.ObjectId;
  lowStockItems: LowStockItemPayload[];
}

export interface MonthlyReportReadyEventPayload {
  businessId: Types.ObjectId;
  monthLabel: string;
}

export interface WeeklyReportReadyEventPayload {
  businessId: Types.ObjectId;
  weekLabel: string;
}

export interface BusinessProfileUpdatedEventPayload {
  businessId: Types.ObjectId;
  actor: {
    userId?: Types.ObjectId;
    employeeId?: Types.ObjectId;
    email?: string;
    role?: string;
    source: "businessOwner" | "manager" | "system";
  };
  changedFields: string[];
  changedFieldCount: number;
  occurredAt: Date;
  context?: {
    correlationId?: string;
    operationId?: string;
    requestPath?: string;
    requestMethod?: string;
  };
}

export interface TabHandoverRequestedEventPayload {
  businessId: Types.ObjectId;
  /** The on-duty employee who requested the tab. */
  requesterUserId: Types.ObjectId;
  /** The tab's current responsible employee being asked. */
  responsibleByUserId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  salesPointName?: string;
  requesterName?: string;
}

export interface TabHandoverDecidedEventPayload {
  businessId: Types.ObjectId;
  /** The employee who requested the tab and receives the outcome. */
  requesterUserId: Types.ObjectId;
  responsibleByUserId: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  salesPointName?: string;
  outcome: "accepted" | "declined" | "cancelled";
}

export interface OrdersTakenFromTabEventPayload {
  businessId: Types.ObjectId;
  /** The source tab's responsible employee who receives the notice. */
  sourceResponsibleByUserId: Types.ObjectId;
  sourceSalesInstanceId: Types.ObjectId;
  sourceSalesPointName?: string;
  receiverName?: string;
}

export interface CommunicationsEventPayloadMap {
  ORDER_CONFIRMED: OrderConfirmedEventPayload;
  CUSTOMER_DOCUMENT_COPY: CustomerDocumentCopyEventPayload;
  RESERVATION_PENDING: ReservationPendingEventPayload;
  RESERVATION_DECIDED: ReservationDecidedEventPayload;
  LOW_STOCK_ALERT: LowStockAlertEventPayload;
  MONTHLY_REPORT_READY: MonthlyReportReadyEventPayload;
  WEEKLY_REPORT_READY: WeeklyReportReadyEventPayload;
  BUSINESS_PROFILE_UPDATED: BusinessProfileUpdatedEventPayload;
  TAB_HANDOVER_REQUESTED: TabHandoverRequestedEventPayload;
  TAB_HANDOVER_DECIDED: TabHandoverDecidedEventPayload;
  ORDERS_TAKEN_FROM_TAB: OrdersTakenFromTabEventPayload;
}

export type CommunicationsEventPayload<E extends CommunicationsEventName> =
  CommunicationsEventPayloadMap[E];

export interface CommunicationsRecipientTarget {
  customerUserIds?: Types.ObjectId[];
  employeeIds?: Types.ObjectId[];
  employeeUserIds?: Types.ObjectId[];
}

export interface CommunicationsDispatchOptions {
  fireAndForget?: boolean;
  correlationId?: string;
  preferredChannels?: CommunicationsChannel[];
  idempotencyKey?: string;
  idempotencyWindowMs?: number;
}

export interface CommunicationsChannelResult {
  channel: CommunicationsChannel;
  success: boolean;
  error?: string;
  sentCount?: number;
  deliveryMode?: "persisted" | "livePush";
}

export interface CommunicationsDispatchResult {
  eventName: CommunicationsEventName;
  success: boolean;
  channels: CommunicationsChannelResult[];
  correlationId?: string;
}

export interface EmailSendInput {
  to: string;
  subject: string;
  text?: string;
  html?: string;
  /** Sender display name. Blank or omitted uses the platform display name. */
  displayName?: string;
  eventName?: CommunicationsEventName;
  businessId?: Types.ObjectId;
  correlationId?: string;
}

export interface InAppSendInput {
  content: NotificationContent;
  notificationType?: NotificationType;
  businessId: Types.ObjectId;
  recipients: CommunicationsRecipientTarget;
  eventName?: CommunicationsEventName;
  correlationId?: string;
  fireAndForget?: boolean;
  session?: ClientSession;
}

export interface NotificationFanoutResult {
  notificationId: Types.ObjectId;
  recipientUserIds: Types.ObjectId[];
  recipientCount: number;
}

export interface NotificationCreateAndDeliverInput {
  content: NotificationContent;
  businessId: Types.ObjectId;
  recipients: CommunicationsRecipientTarget;
  notificationType?: NotificationType;
  senderId?: Types.ObjectId;
  eventName?: CommunicationsEventName;
  correlationId?: string;
  session?: ClientSession;
}

export interface NotificationCreateAndDeliverResult extends NotificationFanoutResult {
  eventName?: CommunicationsEventName;
  correlationId?: string;
  /**
   * True when the live event was emitted during this call. False when the push
   * is held for an open transaction and only emitted once that transaction
   * commits.
   */
  emittedLiveEvent: boolean;
}

export interface NotificationAddRecipientsInput {
  notificationId: Types.ObjectId;
  businessId: Types.ObjectId;
  recipientUserIds: Types.ObjectId[];
  notificationType?: NotificationType;
  eventName?: CommunicationsEventName;
  correlationId?: string;
  session?: ClientSession;
}

export interface NotificationAddRecipientsResult {
  notificationId: Types.ObjectId;
  /**
   * The resolved user ids that were newly stored on this call. People who
   * already held the inbox entry are excluded, so they are neither stored nor
   * pushed again.
   */
  newlyAddedUserIds: Types.ObjectId[];
  /**
   * True when the live event was emitted during this call. False when nobody
   * was newly added, or when the push is held for an open transaction and only
   * emitted once that transaction commits.
   */
  emittedLiveEvent: boolean;
}

export interface LiveInAppNotificationEvent {
  notificationId: Types.ObjectId;
  businessId: Types.ObjectId;
  content: NotificationContent;
  notificationType: NotificationType;
  recipientUserIds: Types.ObjectId[];
  eventName?: CommunicationsEventName;
  correlationId?: string;
}

export interface LiveInAppSendInput extends LiveInAppNotificationEvent {}

