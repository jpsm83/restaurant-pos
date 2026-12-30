import { describe, expect, it } from "vitest";
import { Types } from "mongoose";

import { isPublicRoute } from "../../src/auth/authorization.ts";
import AttemptIdempotency from "../../src/models/attemptIdempotency.ts";
import { getRouteInventory } from "../../src/routes/routeInventory.ts";
import { getTestApp } from "../setup.ts";

type AttemptClass = "keyed" | "natural" | "auth/session";

/**
 * Mirrors ADR-0020 §9 for the mutating routes registered today. A new mutating
 * route must add its catalogue class here (and the ADR) in the same change.
 */
const CATALOGUE: Record<AttemptClass, readonly string[]> = {
  keyed: [
    "POST /api/v1/batches",
    "POST /api/v1/batches/:batchId/advance",
    "POST /api/v1/orders",
    "PATCH /api/v1/orders/:orderId/manual-discount",
    "PATCH /api/v1/orders/:orderId/void",
    "PATCH /api/v1/orders/:orderId/invitation",
    "DELETE /api/v1/orders/:orderId",
    "POST /api/v1/payments",
    "POST /api/v1/salesInstances",
    "POST /api/v1/salesInstances/selfOrderingLocation/:selfOrderingLocationId/openTable",
    "POST /api/v1/salesInstances/delivery",
    "POST /api/v1/salesInstances/selfOrderingLocation/:selfOrderingLocationId",
    "PATCH /api/v1/salesInstances/:salesInstanceId/transferSalesPoint",
    "POST /api/v1/salesInstances/:salesInstanceId/requestBill",
    "POST /api/v1/salesInstances/:salesInstanceId/forward",
    "POST /api/v1/salesInstances/:salesInstanceId/closeZeroOwedBill",
    "POST /api/v1/salesInstances/:salesInstanceId/transferOrders",
    "POST /api/v1/salesInstances/:salesInstanceId/handover/request",
    "POST /api/v1/salesInstances/:salesInstanceId/handover/accept",
    "POST /api/v1/salesInstances/:salesInstanceId/handover/decline",
    "POST /api/v1/salesInstances/:salesInstanceId/handover/cancel",
    "POST /api/v1/business",
    "PATCH /api/v1/business/:businessId",
    "POST /api/v1/business/:businessId/request-email-verification",
    "POST /api/v1/employees",
    "DELETE /api/v1/employees/:employeeId",
    "POST /api/v1/business/:businessId/goods",
    "DELETE /api/v1/business/:businessId/goods/:businessGoodId",
    "POST /api/v1/business/:businessId/goods/:businessGoodId/reactivate",
    "POST /api/v1/business/:businessId/choice-groups",
    "DELETE /api/v1/business/:businessId/choice-groups/:choiceGroupId",
    "POST /api/v1/business/:businessId/subcategories",
    "DELETE /api/v1/business/:businessId/subcategories/:subcategoryId",
    "POST /api/v1/business/:businessId/sales-points",
    "DELETE /api/v1/business/:businessId/sales-points/:salesPointId",
    "POST /api/v1/business/:businessId/sales-points/:salesPointId/reissue-qr",
    "POST /api/v1/business/:businessId/sales-points/:salesPointId/reactivate",
    "POST /api/v1/ratings",
    "POST /api/v1/reservations",
    "PATCH /api/v1/reservations/:reservationId",
    "DELETE /api/v1/dailySalesReports/:dailySalesReportId",
    "PATCH /api/v1/dailySalesReports/:dailySalesReportId/close",
    "PATCH /api/v1/dailySalesReports/:dailySalesReportId/reconcile",
    "PATCH /api/v1/inventories/:inventoryId/close",
    "PATCH /api/v1/inventories/:inventoryId/supplierGood/:supplierGoodId/updateCount",
    "DELETE /api/v1/users/:userId/image",
    "POST /api/v1/auth/signup",
    "POST /api/v1/auth/confirm-email",
    "POST /api/v1/auth/reset-password",
    "POST /api/v1/auth/confirm-email-change",
    "POST /api/v1/auth/request-email-change",
    "POST /api/v1/auth/change-password",
  ],
  natural: [
    "PATCH /api/v1/notifications/inbox/read-all",
    "PATCH /api/v1/notifications/inbox/:notificationId/read",
    "DELETE /api/v1/notifications/inbox/:notificationId",
    "POST /api/v1/business/:businessId/goods/:businessGoodId/mark-unavailable",
    "POST /api/v1/business/:businessId/goods/:businessGoodId/clear-unavailable",
    "PATCH /api/v1/orders/:orderId",
    "PATCH /api/v1/salesInstances/:salesInstanceId",
    "PUT /api/v1/salesInstances/:salesInstanceId/customerReceiptEmail",
    "PATCH /api/v1/business/:businessId/goods/:businessGoodId",
    "PATCH /api/v1/business/:businessId/choice-groups/:choiceGroupId",
    "PATCH /api/v1/business/:businessId/subcategories/:subcategoryId",
    "PATCH /api/v1/business/:businessId/sales-points/:salesPointId",
    "PATCH /api/v1/employees/:employeeId",
    "PATCH /api/v1/owners/companies/:companyId",
    "PATCH /api/v1/users/:userId",
    "PATCH /api/v1/dailySalesReports/:dailySalesReportId/calculateBusinessReport",
    "PATCH /api/v1/dailySalesReports/:dailySalesReportId/calculateUsersReport",
    "POST /api/v1/auth/logout",
    "POST /api/v1/auth/set-mode",
  ],
  "auth/session": [
    "POST /api/v1/auth/login",
    "POST /api/v1/auth/google",
    "POST /api/v1/auth/refresh",
    "POST /api/v1/auth/live-ticket",
    "POST /api/v1/auth/request-email-confirmation",
    "POST /api/v1/auth/resend-email-confirmation",
    "POST /api/v1/auth/request-password-reset",
  ],
};

const EXPECTED_CONFIG: Record<AttemptClass, "keyed" | "natural" | undefined> = {
  keyed: "keyed",
  natural: "natural",
  "auth/session": undefined,
};

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

describe("attempt idempotency route catalogue", () => {
  it("registers every ADR-0020 mutating route with its catalogue attempt class", async () => {
    const app = await getTestApp();
    const registered = new Map(
      getRouteInventory(app)
        .filter((route) => MUTATING_METHODS.has(route.method.toUpperCase()))
        .map((route) => [`${route.method} ${route.url}`, route.idempotency]),
    );

    const catalogued = new Map<string, AttemptClass>();
    for (const [classification, routes] of Object.entries(CATALOGUE) as Array<
      [AttemptClass, readonly string[]]
    >) {
      for (const route of routes) {
        expect(
          catalogued.has(route),
          `${route} appears in more than one ADR-0020 class`,
        ).toBe(false);
        catalogued.set(route, classification);
      }
    }

    for (const [route, classification] of catalogued) {
      expect(
        registered.has(route),
        `${route} (${classification}) is catalogued but not registered`,
      ).toBe(true);
      expect(
        registered.get(route),
        `${route} must be configured as ${classification}`,
      ).toBe(EXPECTED_CONFIG[classification]);
    }

    for (const route of registered.keys()) {
      expect(
        catalogued.has(route),
        `${route} is registered without an ADR-0020 catalogue entry`,
      ).toBe(true);
    }
  });

  it("stores no attempt when any authenticated keyed route refuses an anonymous 401", async () => {
    const app = await getTestApp();

    for (const route of CATALOGUE.keyed) {
      const [method, pattern] = route.split(" ");
      if (isPublicRoute(method, pattern)) continue;

      const key = `catalogue-401-${new Types.ObjectId().toString()}`;
      const response = await app.inject({
        method: method as "POST" | "PATCH" | "DELETE",
        url: pattern.replace(
          /:[A-Za-z0-9_]+/g,
          new Types.ObjectId().toString(),
        ),
        headers: { "Idempotency-Key": key },
      });

      expect(response.statusCode, route).toBe(401);
      await expect(
        AttemptIdempotency.countDocuments({ key }),
        route,
      ).resolves.toBe(0);
    }
  });
});
