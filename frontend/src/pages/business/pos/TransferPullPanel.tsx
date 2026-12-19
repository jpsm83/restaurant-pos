/**
 * POS transfer pull panel: this tab's responsible employee pulls drafts,
 * whole sent batches, or the full contents of another open staff tab in
 * this business into their tab — receiver-initiated, with no source
 * approval step; the server notifies the source tab's responsible employee.
 *
 * Source tabs come from the POS points list (occupied served points, the
 * destination tab itself excluded — pulling between the puller's own tabs
 * uses this same panel). Sent pulls (batches and full contents) are offered
 * only to manager-and-above receivers, and not when the source tab already
 * has recorded payments; a batch holding a Paid line is never offered while
 * the server would refuse it. A successful pull invalidates both tabs'
 * workspace reads, so the moved lines land on this bill without a reload.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useAuth } from "@/auth/store/AuthContext";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { idFromRef } from "@/services/idRef";
import {
  useTabOrdersQuery,
  type PosOrderView,
} from "@/services/orders/ordersService";
import { usePosSalesPointsQuery } from "@/services/salesPoints/salesPointsService";
import {
  usePosTabQuery,
  useTransferOrdersMutation,
  type TransferOrdersResult,
} from "@/services/salesInstances/staffTabsService";
import { asServiceRequestError } from "@/services/serviceErrors";
import type {
  TransferOrdersBody,
  TransferOrdersMode,
} from "restaurant-pos-packages/schemas/salesInstances";

export interface TransferPullPanelProps {
  businessId: string;
  salesInstanceId: string;
  responsibleUserId?: string;
  money: (value: number) => string;
  lineSummary: (order: PosOrderView) => string;
}

/** One sent batch on the source tab, grouped from its orders. */
interface SourceBatchGroup {
  batchId: string;
  code?: string;
  orders: PosOrderView[];
  total: number;
  hasPaidLine: boolean;
}

function groupSourceBatches(
  orders: PosOrderView[],
  tabBatches: Array<{ identificationCode: string; orders: PosOrderView[] }> | undefined,
): SourceBatchGroup[] {
  const groups: SourceBatchGroup[] = [];
  for (const order of orders) {
    if (!order.batchId) continue;
    const batchId = idFromRef(order.batchId);
    if (!batchId) continue;
    let group = groups.find((candidate) => candidate.batchId === batchId);
    if (!group) {
      group = {
        batchId,
        code:
          typeof order.batchId === "object"
            ? order.batchId.identificationCode
            : undefined,
        orders: [],
        total: 0,
        hasPaidLine: false,
      };
      groups.push(group);
    }
    group.orders.push(order);
    group.total += order.orderNetPrice;
    if (order.billingStatus === "Paid") group.hasPaidLine = true;
  }
  // The tab read names each batch by identification code; borrow that label
  // for the group holding one of its orders.
  for (const group of groups) {
    if (group.code) continue;
    const batch = tabBatches?.find((candidate) =>
      candidate.orders.some((order) =>
        group.orders.some((grouped) => grouped._id === order._id),
      ),
    );
    if (batch) group.code = batch.identificationCode;
  }
  return groups;
}

export default function TransferPullPanel({
  businessId,
  salesInstanceId,
  responsibleUserId,
  money,
  lineSummary,
}: TransferPullPanelProps) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const { state } = useAuth();
  const currentUserId =
    state.status === "authenticated" ? state.user?.id : undefined;
  const isResponsible =
    currentUserId !== undefined &&
    responsibleUserId !== undefined &&
    responsibleUserId !== "" &&
    currentUserId === responsibleUserId;

  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const canPullSent =
    canManageVenue(accessQuery.data) || canAdministerVenue(accessQuery.data);

  const [open, setOpen] = useState(false);
  const [sourceSalesInstanceId, setSourceSalesInstanceId] = useState("");
  const [mode, setMode] = useState<TransferOrdersMode>("drafts");
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [selectedBatchIds, setSelectedBatchIds] = useState<string[]>([]);
  const [pulled, setPulled] = useState<TransferOrdersResult | null>(null);

  const pointsQuery = usePosSalesPointsQuery(businessId, {
    enabled: open && isResponsible,
  });
  const sourceTabQuery = usePosTabQuery(sourceSalesInstanceId || undefined, {
    enabled: open && Boolean(sourceSalesInstanceId),
  });
  const sourceOrdersQuery = useTabOrdersQuery(
    sourceSalesInstanceId || undefined,
    { enabled: open && Boolean(sourceSalesInstanceId) },
  );
  const transferMutation = useTransferOrdersMutation(
    businessId,
    salesInstanceId,
  );
  const transferFailure = asServiceRequestError(transferMutation.error);

  if (!isResponsible) return null;

  const sourceTabs = (pointsQuery.data ?? []).flatMap((point) => {
    const openTab = point.openTab;
    if (!openTab || openTab.salesInstanceId === salesInstanceId) return [];
    return [
      {
        salesInstanceId: openTab.salesInstanceId,
        label: openTab.responsibleEmployeeName
          ? t("pos.workspace.transfer.sourceTabOptionWithResponsible", {
              point: point.salesPointName,
              name: openTab.responsibleEmployeeName,
            })
          : point.salesPointName,
      },
    ];
  });

  const sourceTab = sourceTabQuery.data;
  const sourceOrders = sourceOrdersQuery.data ?? [];
  const sourceHasPayments = (sourceTab?.payments?.length ?? 0) > 0;
  // Drafts are pullable by any responsible employee; the sent modes need a
  // manager-and-above receiver and a source tab without recorded payments.
  const effectiveMode: TransferOrdersMode =
    canPullSent && !sourceHasPayments ? mode : "drafts";
  const sourceDrafts = sourceOrders.filter(
    (order) =>
      (order.orderStatus ?? "Draft") === "Draft" && !order.batchId,
  );
  const sourceBatches = groupSourceBatches(sourceOrders, sourceTab?.batches);

  const sourceLoading =
    pointsQuery.isLoading ||
    (Boolean(sourceSalesInstanceId) &&
      (sourceTabQuery.isLoading || sourceOrdersQuery.isLoading));
  const sourceFailure =
    asServiceRequestError(pointsQuery.error) ??
    asServiceRequestError(sourceTabQuery.error) ??
    asServiceRequestError(sourceOrdersQuery.error);

  const chooseSource = (nextSourceSalesInstanceId: string) => {
    setSourceSalesInstanceId(nextSourceSalesInstanceId);
    setMode("drafts");
    setSelectedOrderIds([]);
    setSelectedBatchIds([]);
    setPulled(null);
  };

  const toggleSelected = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    id: string,
    selected: boolean,
  ) =>
    setter((current) =>
      selected
        ? [...current, id]
        : current.filter((candidate) => candidate !== id),
    );

  const submitDisabled =
    !sourceSalesInstanceId ||
    sourceLoading ||
    sourceFailure !== null ||
    transferMutation.isPending ||
    (effectiveMode === "drafts" && selectedOrderIds.length === 0) ||
    (effectiveMode === "batches" && selectedBatchIds.length === 0);

  const submitPull = () => {
    if (!sourceSalesInstanceId) return;
    const body: TransferOrdersBody =
      effectiveMode === "drafts"
        ? {
            sourceSalesInstanceId,
            mode: "drafts",
            orderIds: selectedOrderIds,
          }
        : effectiveMode === "batches"
          ? {
              sourceSalesInstanceId,
              mode: "batches",
              batchIds: selectedBatchIds,
            }
          : { sourceSalesInstanceId, mode: "fullContents" };
    transferMutation.mutate(body, {
      onSuccess: (result) => {
        setPulled(result);
        setSelectedOrderIds([]);
        setSelectedBatchIds([]);
      },
    });
  };

  const modeRadio = (
    value: TransferOrdersMode,
    labelKey: string,
    disabled = false,
  ) => (
    <label className="flex items-center gap-1 text-sm" key={value}>
      <input
        type="radio"
        name="pos-transfer-mode"
        value={value}
        checked={effectiveMode === value}
        disabled={disabled}
        onChange={() => setMode(value)}
      />
      {t(labelKey)}
    </label>
  );

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="text-base">
              {t("pos.workspace.transfer.title")}
            </CardTitle>
            <CardDescription>
              {t("pos.workspace.transfer.description")}
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            aria-expanded={open}
            onClick={() => setOpen((current) => !current)}
          >
            {open
              ? t("pos.workspace.transfer.closePanel")
              : t("pos.workspace.transfer.openPanel")}
          </Button>
        </div>
      </CardHeader>
      {open ? (
        <CardContent className="space-y-3">
          {pointsQuery.isLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : sourceTabs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("pos.workspace.transfer.noSourceTabs")}
            </p>
          ) : (
            <div className="space-y-1">
              <Label htmlFor="pos-transfer-source">
                {t("pos.workspace.transfer.sourceTab")}
              </Label>
              <select
                id="pos-transfer-source"
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={sourceSalesInstanceId}
                onChange={(event) => chooseSource(event.target.value)}
              >
                <option value="">
                  {t("pos.workspace.transfer.selectSourceTab")}
                </option>
                {sourceTabs.map((tab) => (
                  <option key={tab.salesInstanceId} value={tab.salesInstanceId}>
                    {tab.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {sourceFailure ? (
            <Alert tone="error">{resolveError(sourceFailure)}</Alert>
          ) : null}

          {sourceSalesInstanceId && sourceLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : null}

          {sourceSalesInstanceId && !sourceLoading && !sourceFailure ? (
            <>
              {sourceHasPayments ? (
                <Alert>{t("pos.workspace.transfer.sourceHasPayments")}</Alert>
              ) : null}
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">
                  {t("pos.workspace.transfer.mode")}
                </legend>
                <div className="flex flex-wrap gap-3">
                  {modeRadio("drafts", "pos.workspace.transfer.modeDrafts")}
                  {canPullSent ? (
                    <>
                      {modeRadio(
                        "batches",
                        "pos.workspace.transfer.modeBatches",
                        sourceHasPayments,
                      )}
                      {modeRadio(
                        "fullContents",
                        "pos.workspace.transfer.modeFullContents",
                        sourceHasPayments,
                      )}
                    </>
                  ) : null}
                </div>
              </fieldset>
              {!canPullSent ? (
                <p className="text-sm text-muted-foreground">
                  {t("pos.workspace.transfer.sentPullsManagerOnly")}
                </p>
              ) : null}

              {effectiveMode === "drafts" ? (
                sourceDrafts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t("pos.workspace.transfer.noSourceDrafts")}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {sourceDrafts.map((order) => (
                      <li
                        key={order._id}
                        className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3 text-sm"
                      >
                        <Checkbox
                          aria-label={t(
                            "pos.workspace.transfer.selectDraftToPull",
                            { name: lineSummary(order) },
                          )}
                          disabled={order.billingStatus === "Paid"}
                          checked={selectedOrderIds.includes(order._id)}
                          onCheckedChange={(checked) =>
                            toggleSelected(
                              setSelectedOrderIds,
                              order._id,
                              checked === true,
                            )
                          }
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="font-medium">
                            {lineSummary(order)}
                          </div>
                          {order.billingStatus === "Paid" ? (
                            <div className="text-muted-foreground">
                              {t("pos.workspace.billingStatus.Paid")}
                            </div>
                          ) : null}
                        </div>
                        <div className="font-medium">
                          {money(order.orderNetPrice)}
                        </div>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}

              {effectiveMode === "batches" ? (
                sourceBatches.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t("pos.workspace.transfer.noSourceBatches")}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {sourceBatches.map((batch) => (
                      <li
                        key={batch.batchId}
                        className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3 text-sm"
                      >
                        <Checkbox
                          aria-label={t(
                            "pos.workspace.transfer.selectBatchToPull",
                            {
                              code:
                                batch.code ??
                                t("pos.workspace.transfer.sentBatch"),
                            },
                          )}
                          disabled={batch.hasPaidLine}
                          checked={selectedBatchIds.includes(batch.batchId)}
                          onCheckedChange={(checked) =>
                            toggleSelected(
                              setSelectedBatchIds,
                              batch.batchId,
                              checked === true,
                            )
                          }
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="font-medium">
                            {batch.code
                              ? t("pos.workspace.batchCode", {
                                  code: batch.code,
                                })
                              : t("pos.workspace.transfer.sentBatch")}
                          </div>
                          {batch.hasPaidLine ? (
                            <div className="text-muted-foreground">
                              {t("pos.workspace.transfer.batchHasPaidLine")}
                            </div>
                          ) : null}
                        </div>
                        <div className="font-medium">{money(batch.total)}</div>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}

              {effectiveMode === "fullContents" ? (
                <p className="text-sm text-muted-foreground">
                  {t("pos.workspace.transfer.fullContentsDescription")}
                </p>
              ) : null}
            </>
          ) : null}

          {pulled ? (
            <Alert tone="success">
              <div>
                {t("pos.workspace.transfer.pulledSummary", {
                  orders: pulled.movedOrderCount,
                  batches: pulled.movedBatchCount,
                })}
              </div>
              {pulled.skippedPaidDraftCount > 0 ||
              pulled.skippedPaidBatchCount > 0 ? (
                <div>
                  {t("pos.workspace.transfer.skippedPaid", {
                    drafts: pulled.skippedPaidDraftCount,
                    batches: pulled.skippedPaidBatchCount,
                  })}
                </div>
              ) : null}
            </Alert>
          ) : null}
          {transferFailure ? (
            <Alert tone="error">{resolveError(transferFailure)}</Alert>
          ) : null}

          <Button
            type="button"
            disabled={submitDisabled}
            onClick={submitPull}
          >
            {transferMutation.isPending
              ? t("pos.workspace.transfer.pulling")
              : t("pos.workspace.transfer.pullButton")}
          </Button>
        </CardContent>
      ) : null}
    </Card>
  );
}
