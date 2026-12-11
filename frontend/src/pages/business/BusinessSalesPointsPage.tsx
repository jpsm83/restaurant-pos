/**
 * Venue Sales points page (`/business/:businessId/sales-points`).
 *
 * Manager+ authoring: list active served points, create one in a single save,
 * edit an existing point in place, reissue its QR identity, soft-delete a point
 * (freeing its name and retiring its QR), and reactivate a deleted point. A
 * "show deleted" toggle includes retired rows on the authoring read.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { MapPin, ShieldAlert } from "lucide-react";
import {
  servedSalesPointTypeEnums,
  type CreateSalesPointBody,
} from "restaurant-pos-packages/schemas/salesPoints";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import {
  useCreateSalesPointMutation,
  useDeleteSalesPointMutation,
  useReactivateSalesPointMutation,
  useReissueSalesPointQrMutation,
  useSalesPointsQuery,
  useUpdateSalesPointMutation,
  type SalesPointView,
} from "@/services/salesPoints/salesPointsService";
import { ServiceRequestError } from "@/services/serviceErrors";

function isForbiddenFailure(failure: ServiceRequestError | null): boolean {
  return failure?.status === 403 || failure?.code.endsWith(".forbidden") === true;
}

type ServedSalesPointType = CreateSalesPointBody["salesPointType"];

export default function BusinessSalesPointsPage() {
  const { t } = useTranslation("business");
  const { businessId } = useParams<{ businessId: string }>();
  const resolveError = useErrorMessage();
  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const access = accessQuery.data;
  const canManage =
    canManageVenue(access) || canAdministerVenue(access);
  const [showDeleted, setShowDeleted] = useState(false);
  const pointsQuery = useSalesPointsQuery(businessId, {
    enabled: canManage,
    includeDeleted: showDeleted,
  });
  const createMutation = useCreateSalesPointMutation(businessId || "pending");

  const [salesPointName, setSalesPointName] = useState("");
  const [salesPointType, setSalesPointType] =
    useState<CreateSalesPointBody["salesPointType"]>("table");
  const [selfOrdering, setSelfOrdering] = useState(false);
  const [created, setCreated] = useState<SalesPointView | null>(null);

  const accessFailure =
    accessQuery.error instanceof ServiceRequestError
      ? accessQuery.error
      : null;
  const listFailure =
    pointsQuery.error instanceof ServiceRequestError
      ? pointsQuery.error
      : null;
  const createFailure =
    createMutation.error instanceof ServiceRequestError
      ? createMutation.error
      : null;

  if (accessQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("salesPoints.states.loading")}</span>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-24 w-full max-w-4xl" />
        <Skeleton className="h-40 w-full max-w-4xl" />
      </main>
    );
  }

  if (isForbiddenFailure(accessFailure) || (access && !canManage)) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">
          {t("salesPoints.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="size-4" aria-hidden />
              {t("salesPoints.states.accessDeniedTitle")}
            </CardTitle>
            <CardDescription>
              {t("salesPoints.states.accessDeniedDescription")}
            </CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  if (accessQuery.isError || !access || !businessId) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">
          {t("salesPoints.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="text-base">
              {t("salesPoints.states.errorTitle")}
            </CardTitle>
            <CardDescription>
              {t("salesPoints.states.errorDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Alert>
              {resolveError(
                accessFailure ?? { code: "businessAccess.transport" },
              )}
            </Alert>
            <Button
              type="button"
              variant="outline"
              onClick={() => void accessQuery.refetch()}
            >
              {t("salesPoints.states.retry")}
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  const points = pointsQuery.data ?? [];

  return (
    <main className="min-h-0 flex-1 space-y-4 p-6">
      <div className="space-y-1">
        <h1 className="flex items-center gap-2 text-xl font-semibold text-foreground">
          <MapPin className="size-5" aria-hidden />
          {t("salesPoints.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("salesPoints.description")}
        </p>
      </div>

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">
            {t("salesPoints.form.title")}
          </CardTitle>
          <CardDescription>{t("salesPoints.form.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              setCreated(null);
              createMutation.mutate(
                {
                  salesPointName,
                  salesPointType,
                  selfOrdering,
                },
                {
                  onSuccess: (point) => {
                    setCreated(point);
                    setSalesPointName("");
                    setSalesPointType("table");
                    setSelfOrdering(false);
                  },
                },
              );
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="sales-point-name">
                  {t("salesPoints.form.name")}
                </Label>
                <Input
                  id="sales-point-name"
                  value={salesPointName}
                  onChange={(event) => setSalesPointName(event.target.value)}
                  required
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="sales-point-type">
                  {t("salesPoints.form.type")}
                </Label>
                <Select
                  value={salesPointType}
                  onValueChange={(value) =>
                    setSalesPointType(
                      value as CreateSalesPointBody["salesPointType"],
                    )
                  }
                >
                  <SelectTrigger id="sales-point-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {servedSalesPointTypeEnums.map((type) => (
                      <SelectItem key={type} value={type}>
                        {t(`salesPoints.types.${type}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selfOrdering}
                onCheckedChange={(checked) =>
                  setSelfOrdering(checked === true)
                }
              />
              {t("salesPoints.form.selfOrdering")}
            </label>
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending
                ? t("salesPoints.form.submitting")
                : t("salesPoints.form.submit")}
            </Button>
          </form>

          {createFailure ? (
            <Alert tone="error">{resolveError(createFailure)}</Alert>
          ) : null}
          {created ? (
            <Alert tone="success">
              {t("salesPoints.messages.created", {
                name: created.salesPointName,
                qrCode: created.qrCode,
              })}
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">
            {t("salesPoints.list.title")}
          </CardTitle>
          <CardDescription>{t("salesPoints.list.description")}</CardDescription>
          <label className="mt-2 flex items-center gap-2 text-sm">
            <Checkbox
              checked={showDeleted}
              onCheckedChange={(checked) => setShowDeleted(checked === true)}
            />
            {t("salesPoints.list.showDeleted")}
          </label>
        </CardHeader>
        <CardContent className="space-y-3">
          {pointsQuery.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : listFailure ? (
            <div className="space-y-3">
              <Alert tone="error">{resolveError(listFailure)}</Alert>
              <Button
                type="button"
                variant="outline"
                onClick={() => void pointsQuery.refetch()}
              >
                {t("salesPoints.states.retry")}
              </Button>
            </div>
          ) : points.length === 0 ? (
            <div className="space-y-1">
              <p className="text-sm font-medium">
                {t("salesPoints.states.emptyTitle")}
              </p>
              <p className="text-sm text-muted-foreground">
                {t("salesPoints.states.emptyDescription")}
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {points.map((point) => (
                <SalesPointRow
                  key={point.id}
                  businessId={businessId}
                  point={point}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

function SalesPointRow({
  businessId,
  point,
}: {
  businessId: string;
  point: SalesPointView;
}) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const updateMutation = useUpdateSalesPointMutation(businessId);
  const reissueMutation = useReissueSalesPointQrMutation(businessId);
  const deleteMutation = useDeleteSalesPointMutation(businessId);
  const reactivateMutation = useReactivateSalesPointMutation(businessId);

  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(point.salesPointName);
  const [type, setType] = useState<ServedSalesPointType>(
    point.salesPointType as ServedSalesPointType,
  );
  const [selfOrdering, setSelfOrdering] = useState(point.selfOrdering);
  const [updatedName, setUpdatedName] = useState<string | null>(null);
  const [reissued, setReissued] = useState<string | null>(null);

  const updateFailure =
    updateMutation.error instanceof ServiceRequestError
      ? updateMutation.error
      : null;
  const reissueFailure =
    reissueMutation.error instanceof ServiceRequestError
      ? reissueMutation.error
      : null;
  const deleteFailure =
    deleteMutation.error instanceof ServiceRequestError
      ? deleteMutation.error
      : null;
  const reactivateFailure =
    reactivateMutation.error instanceof ServiceRequestError
      ? reactivateMutation.error
      : null;

  function startEdit() {
    setUpdatedName(null);
    setReissued(null);
    setName(point.salesPointName);
    setType(point.salesPointType as ServedSalesPointType);
    setSelfOrdering(point.selfOrdering);
    setEditing(true);
  }

  if (point.deleted) {
    return (
      <li className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
        <div className="space-y-2">
          <div className="font-medium text-foreground">
            {point.salesPointName}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {t("salesPoints.list.deletedBadge")}
            </span>
          </div>
          <div>
            {t(`salesPoints.types.${point.salesPointType}`, {
              defaultValue: point.salesPointType,
            })}
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={reactivateMutation.isPending}
            onClick={() => reactivateMutation.mutate(point.id)}
          >
            {reactivateMutation.isPending
              ? t("salesPoints.list.reactivating")
              : t("salesPoints.list.reactivate")}
          </Button>
          {reactivateFailure ? (
            <Alert tone="error">{resolveError(reactivateFailure)}</Alert>
          ) : null}
        </div>
      </li>
    );
  }

  return (
    <li className="rounded-md border border-border p-3 text-sm">
      {editing ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            updateMutation.mutate(
              {
                salesPointId: point.id,
                input: {
                  salesPointName: name,
                  salesPointType: type,
                  selfOrdering,
                },
              },
              {
                onSuccess: (next) => {
                  setEditing(false);
                  setUpdatedName(next.salesPointName);
                  setName(next.salesPointName);
                },
              },
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor={`edit-name-${point.id}`}>
                {t("salesPoints.form.name")}
              </Label>
              <Input
                id={`edit-name-${point.id}`}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`edit-type-${point.id}`}>
                {t("salesPoints.form.type")}
              </Label>
              <Select
                value={type}
                onValueChange={(value) =>
                  setType(value as ServedSalesPointType)
                }
              >
                <SelectTrigger id={`edit-type-${point.id}`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {servedSalesPointTypeEnums.map((option) => (
                    <SelectItem key={option} value={option}>
                      {t(`salesPoints.types.${option}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={selfOrdering}
              onCheckedChange={(checked) => setSelfOrdering(checked === true)}
            />
            {t("salesPoints.form.selfOrdering")}
          </label>
          <div className="flex gap-2">
            <Button type="submit" disabled={updateMutation.isPending}>
              {updateMutation.isPending
                ? t("salesPoints.edit.saving")
                : t("salesPoints.edit.save")}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setEditing(false)}
            >
              {t("salesPoints.edit.cancel")}
            </Button>
          </div>
          {updateFailure ? (
            <Alert tone="error">{resolveError(updateFailure)}</Alert>
          ) : null}
        </form>
      ) : (
        <div className="space-y-2">
          <div className="font-medium">{point.salesPointName}</div>
          <div className="text-muted-foreground">
            {t(`salesPoints.types.${point.salesPointType}`, {
              defaultValue: point.salesPointType,
            })}
          </div>
          <div className="text-muted-foreground">
            {point.selfOrdering
              ? t("salesPoints.list.selfOrderingOn")
              : t("salesPoints.list.selfOrderingOff")}
          </div>
          <div className="mt-1 break-all font-mono text-xs">
            {t("salesPoints.list.qrCode", { qrCode: point.qrCode })}
          </div>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={startEdit}>
              {t("salesPoints.list.edit")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={reissueMutation.isPending}
              onClick={() => {
                setUpdatedName(null);
                setReissued(null);
                reissueMutation.mutate(point.id, {
                  onSuccess: (next) => setReissued(next.qrCode),
                });
              }}
            >
              {reissueMutation.isPending
                ? t("salesPoints.list.reissuing")
                : t("salesPoints.list.reissue")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={deleteMutation.isPending}
              onClick={() => {
                setUpdatedName(null);
                setReissued(null);
                deleteMutation.mutate(point.id);
              }}
            >
              {deleteMutation.isPending
                ? t("salesPoints.list.deleting")
                : t("salesPoints.list.delete")}
            </Button>
          </div>
          {updatedName ? (
            <Alert tone="success">
              {t("salesPoints.messages.updated", {
                name: updatedName,
              })}
            </Alert>
          ) : null}
          {reissued ? (
            <Alert tone="success">
              {t("salesPoints.messages.reissued", {
                name: point.salesPointName,
                qrCode: reissued,
              })}
            </Alert>
          ) : null}
          {reissueFailure ? (
            <Alert tone="error">{resolveError(reissueFailure)}</Alert>
          ) : null}
          {deleteFailure ? (
            <Alert tone="error">{resolveError(deleteFailure)}</Alert>
          ) : null}
        </div>
      )}
    </li>
  );
}
