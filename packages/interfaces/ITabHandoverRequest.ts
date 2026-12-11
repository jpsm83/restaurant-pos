import type { Types } from "mongoose";

import type { TabHandoverRequestStatus } from "restaurant-pos-packages/enums";

/**
 * A staff-tab responsibility handover request.
 *
 * Receiver-initiated: an on-duty employee requests the tab from its current
 * responsible employee. The owner accepts or declines in their own signed-in
 * session; the requester may cancel while pending. At most one pending request
 * exists per open staff tab.
 */
export interface ITabHandoverRequest {
  _id?: Types.ObjectId;
  salesInstanceId: Types.ObjectId;
  businessId: Types.ObjectId;
  /** The on-duty employee who asked for the tab. */
  requesterUserId: Types.ObjectId;
  /** The tab's current responsible employee at request time. */
  responsibleByUserId: Types.ObjectId;
  status: TabHandoverRequestStatus;
  deleted?: boolean;
  deletedAt?: Date;
  deletedBy?: Types.ObjectId;
}
