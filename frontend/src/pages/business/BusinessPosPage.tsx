/**
 * Service → POS (`/business/:businessId/pos`).
 *
 * On-duty staff see the venue's active served points as a list or grid, with
 * derived available/occupied and the Self-ordering flag, open a staff tab
 * with a guest count and an optional client name, and enter an occupied
 * tab's workspace (`pos/:salesInstanceId`).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import { LayoutGrid, List, ShieldAlert } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/auth/store/AuthContext";
import { useErrorMessage } from "@/i18n/errorCopy";
import type { PosSalesPointView } from "@/services/salesPoints/salesPointsService";
import { usePosSalesPointsQuery } from "@/services/salesPoints/salesPointsService";
import { useOpenStaffTabMutation } from "@/services/salesInstances/staffTabsService";
import { useHandoverMutation } from "@/services/salesInstances/handoverService";
import { canonicalBusinessPosTabPath } from "@/routes/canonicalPaths";
import { ServiceRequestError } from "@/services/serviceErrors";

function isForbiddenFailure(failure: ServiceRequestError | null): boolean {
  return failure?.status === 403 || failure?.code.endsWith(".forbidden") === true;
}

export default function BusinessPosPage() {
  const { t } = useTranslation("business");
  const { businessId } = useParams<{ businessId: string }>();
  const resolveError = useErrorMessage();
  const { state } = useAuth();
  const currentUserId =
    state.status === "authenticated" ? state.user?.id : undefined;
  const pointsQuery = usePosSalesPointsQuery(businessId);
  const [layout, setLayout] = useState<"list" | "grid">("grid");

  const listFailure =
    pointsQuery.error instanceof ServiceRequestError ? pointsQuery.error : null;

  if (pointsQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("pos.states.loading")}</span>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-40 w-full max-w-4xl" />
      </main>
    );
  }

  if (isForbiddenFailure(listFailure)) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">{t("pos.title")}</h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="size-4" aria-hidden />
              {t("pos.states.accessDeniedTitle")}
            </CardTitle>
            <CardDescription>
              {t("pos.states.accessDeniedDescription")}
            </CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  if (pointsQuery.isError || !businessId) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">{t("pos.title")}</h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="text-base">{t("pos.states.errorTitle")}</CardTitle>
            <CardDescription>{t("pos.states.errorDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Alert>{resolveError(listFailure ?? { code: "salesPointsPosFetch.transport" })}</Alert>
            <Button type="button" variant="outline" onClick={() => void pointsQuery.refetch()}>
              {t("pos.states.retry")}
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  const points = pointsQuery.data ?? [];

  return (
    <main className="min-h-0 flex-1 space-y-4 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-foreground">{t("pos.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("pos.description")}</p>
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            variant={layout === "list" ? "default" : "outline"}
            aria-pressed={layout === "list"}
            onClick={() => setLayout("list")}
          >
            <List className="size-4" aria-hidden />
            {t("pos.list")}
          </Button>
          <Button
            type="button"
            variant={layout === "grid" ? "default" : "outline"}
            aria-pressed={layout === "grid"}
            onClick={() => setLayout("grid")}
          >
            <LayoutGrid className="size-4" aria-hidden />
            {t("pos.grid")}
          </Button>
        </div>
      </div>

      {points.length === 0 ? (
        <div className="space-y-1">
          <p className="text-sm font-medium">{t("pos.states.emptyTitle")}</p>
          <p className="text-sm text-muted-foreground">
            {t("pos.states.emptyDescription")}
          </p>
        </div>
      ) : (
        <ul
          className={
            layout === "grid"
              ? "grid gap-3 sm:grid-cols-2"
              : "flex flex-col gap-3"
          }
        >
          {points.map((point) => (
            <PosPointCard
              key={point.id}
              businessId={businessId}
              point={point}
              currentUserId={currentUserId}
            />
          ))}
        </ul>
      )}
    </main>
  );
}

function PosPointCard({
  businessId,
  point,
  currentUserId,
}: {
  businessId: string;
  point: PosSalesPointView;
  currentUserId?: string;
}) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const openMutation = useOpenStaffTabMutation(businessId);
  const handoverMutation = useHandoverMutation(businessId);
  const [guests, setGuests] = useState("2");
  const [clientName, setClientName] = useState("");
  const [opened, setOpened] = useState(false);
  const [handoverRequested, setHandoverRequested] = useState(false);

  const failure =
    openMutation.error instanceof ServiceRequestError ? openMutation.error : null;
  const handoverFailure =
    handoverMutation.error instanceof ServiceRequestError
      ? handoverMutation.error
      : null;

  const openTab = point.openTab;
  const isOwnTab =
    openTab !== undefined &&
    currentUserId !== undefined &&
    openTab.responsibleByUserId === currentUserId;

  return (
    <li className="rounded-md border border-border p-3 text-sm">
      <div className="font-medium">{point.salesPointName}</div>
      <div className="text-muted-foreground">
        {t(`salesPoints.types.${point.salesPointType}`, {
          defaultValue: point.salesPointType,
        })}
      </div>
      <div>{point.available ? t("pos.available") : t("pos.occupied")}</div>
      <div className="text-muted-foreground">
        {point.selfOrdering ? t("pos.selfOrderingOn") : t("pos.selfOrderingOff")}
      </div>
      {point.available ? (
        <form
          className="mt-3 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            setOpened(false);
            openMutation.mutate(
              {
                salesPointId: point.id,
                guests: Number(guests),
                clientName: clientName.trim() || undefined,
              },
              { onSuccess: () => setOpened(true) },
            );
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`guests-${point.id}`}>{t("pos.guests")}</Label>
            <Input
              id={`guests-${point.id}`}
              type="number"
              min={1}
              step={1}
              required
              value={guests}
              onChange={(event) => setGuests(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`client-${point.id}`}>{t("pos.clientName")}</Label>
            <Input
              id={`client-${point.id}`}
              value={clientName}
              onChange={(event) => setClientName(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={openMutation.isPending}>
            {openMutation.isPending ? t("pos.opening") : t("pos.open")}
          </Button>
          {failure ? <Alert tone="error">{resolveError(failure)}</Alert> : null}
          {opened ? (
            <Alert tone="success">
              {t("pos.opened", { name: point.salesPointName })}
            </Alert>
          ) : null}
        </form>
      ) : null}
      {!point.available && openTab ? (
        <div className="mt-3 space-y-2">
          {openTab.responsibleEmployeeName ? (
            <div className="text-muted-foreground">
              {t("pos.responsible", { name: openTab.responsibleEmployeeName })}
            </div>
          ) : null}
          <Button type="button" asChild>
            <Link
              to={canonicalBusinessPosTabPath(
                businessId,
                openTab.salesInstanceId,
              )}
            >
              {t("pos.openWorkspace")}
            </Link>
          </Button>
          {!isOwnTab ? (
            <>
              <Button
                type="button"
                disabled={handoverMutation.isPending}
                onClick={() => {
                  setHandoverRequested(false);
                  handoverMutation.mutate(
                    {
                      salesInstanceId: openTab.salesInstanceId,
                      action: "request",
                    },
                    { onSuccess: () => setHandoverRequested(true) },
                  );
                }}
              >
                {handoverMutation.isPending
                  ? t("pos.requestingHandover")
                  : t("pos.requestHandover")}
              </Button>
              {handoverFailure ? (
                <Alert tone="error">{resolveError(handoverFailure)}</Alert>
              ) : null}
              {handoverRequested ? (
                <Alert tone="success">{t("pos.handoverRequested")}</Alert>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
