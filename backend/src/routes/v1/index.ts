import type { FastifyPluginAsync } from "fastify";
import { authRoutes } from "./auth.ts";
import { businessRoutes } from "./business.ts";
import { subcategoriesRoutes } from "./subcategories.ts";
import { ownersRoutes } from "./owners.ts";
import { goodsRoutes } from "./goods.ts";
import { choiceGroupsRoutes } from "./choiceGroups.ts";
import { ordersRoutes } from "./orders.ts";
import { paymentsRoutes } from "./payments.ts";
import { batchesRoutes } from "./batches.ts";
import { salesInstancesRoutes } from "./salesInstances.ts";
import { salesPointsRoutes } from "./salesPoints.ts";
import { suppliersRoutes } from "./suppliers.ts";
import { supplierGoodsRoutes } from "./supplierGoods.ts";
import { inventoriesRoutes } from "./inventories.ts";
import { purchasesRoutes } from "./purchases.ts";
import { employeesRoutes } from "./employees.ts";
import { schedulesRoutes } from "./schedules.ts";
import { usersRoutes } from "./users.ts";
import { promotionsRoutes } from "./promotions.ts";
import { dailySalesReportsRoutes } from "./dailySalesReports.ts";
import { reservationsRoutes } from "./reservations.ts";
import { ratingsRoutes } from "./ratings.ts";
import { notificationsRoutes } from "./notifications.ts";
import { notificationsLiveRoutes } from "./notificationsLive.ts";
import { printersRoutes } from "./printers.ts";
import { weeklyBusinessReportRoutes } from "./weeklyBusinessReport.ts";
import { monthlyBusinessReportRoutes } from "./monthlyBusinessReport.ts";
import type { GoogleVerifier } from "../../auth/google.ts";
import type { LiveTicketStore } from "../../auth/liveTicketStore.ts";
import { createAuthorizationGate } from "../../auth/authorization.ts";
import { registerAttemptIdempotency } from "../../idempotency/attemptRail.ts";

export interface V1RoutesOptions {
  googleVerifier?: GoogleVerifier | null;
  liveTicketStore: LiveTicketStore;
}

export const registerV1Routes: FastifyPluginAsync<V1RoutesOptions> = async (
  app,
  options,
) => {
  // Deny by default: every route below requires a live User session unless it
  // is in the one public allowlist. Business-layer guards remain the second
  // check on tenant routes.
  app.addHook("preValidation", createAuthorizationGate(app));

  // Shared attempt-idempotency rail (ADR-0020). Every mutating route opts in
  // with its catalogue class; auth/session and read routes stay untouched.
  registerAttemptIdempotency(app);

  // Auth routes (public entry/recovery routes are in the allowlist)
  await app.register(authRoutes, {
    prefix: "/auth",
    googleVerifier: options.googleVerifier ?? null,
    liveTicketStore: options.liveTicketStore,
  });

  await app.register(businessRoutes, { prefix: "/business" });
  await app.register(subcategoriesRoutes, { prefix: "/business" });
  await app.register(goodsRoutes, { prefix: "/business" });
  await app.register(choiceGroupsRoutes, { prefix: "/business" });
  await app.register(salesPointsRoutes, { prefix: "/business" });
  await app.register(ownersRoutes, { prefix: "/owners" });
  await app.register(ordersRoutes, { prefix: "/orders" });
  await app.register(paymentsRoutes, { prefix: "/payments" });
  await app.register(batchesRoutes, { prefix: "/batches" });
  await app.register(salesInstancesRoutes, { prefix: "/salesInstances" });
  await app.register(suppliersRoutes, { prefix: "/suppliers" });
  await app.register(supplierGoodsRoutes, { prefix: "/supplierGoods" });
  await app.register(inventoriesRoutes, { prefix: "/inventories" });
  await app.register(purchasesRoutes, { prefix: "/purchases" });
  await app.register(employeesRoutes, { prefix: "/employees" });
  await app.register(schedulesRoutes, { prefix: "/schedules" });
  await app.register(usersRoutes, { prefix: "/users" });
  await app.register(promotionsRoutes, { prefix: "/promotions" });
  await app.register(dailySalesReportsRoutes, { prefix: "/dailySalesReports" });
  await app.register(reservationsRoutes, { prefix: "/reservations" });
  await app.register(ratingsRoutes, { prefix: "/ratings" });
  await app.register(notificationsRoutes, { prefix: "/notifications" });
  await app.register(notificationsLiveRoutes, {
    prefix: "/notifications",
    liveTicketStore: options.liveTicketStore,
  });
  await app.register(printersRoutes, { prefix: "/printers" });
  await app.register(weeklyBusinessReportRoutes, {
    prefix: "/weeklyBusinessReport",
  });
  await app.register(monthlyBusinessReportRoutes, {
    prefix: "/monthlyBusinessReport",
  });
};
