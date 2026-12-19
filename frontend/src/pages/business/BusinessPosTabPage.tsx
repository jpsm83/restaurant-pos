/**
 * Service → POS tab workspace (`/business/:businessId/pos/:salesInstanceId`).
 *
 * Staff enter from a point's occupied tab card to build draft orders on the
 * tab (on-menu simple goods, repeatable add-ons, required/optional choice
 * groups, kitchen comment), edit or remove drafts, and send a chosen set as
 * one ready-to-make batch. Draft totals use the shared promotion algorithm;
 * the server re-evaluates at send with its price-match refusal.
 *
 * Below the builder sits the bill: every sent batch with its lines
 * (Void/Invitation flagged uncharged, reasons never shown), recorded
 * payments, and the outstanding balance from the tab read. Managers and
 * above correct sent lines in place — void, invitation, percentage manual
 * discount (each with an operational reason) and cancellation — through
 * the existing orders routes; the server repeats every layer and
 * bill-edit-window check.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";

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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useErrorMessage } from "@/i18n/errorCopy";
import { useFormatting } from "@/hooks/useFormatting";
import { canonicalBusinessPosPath } from "@/routes/canonicalPaths";
import {
  useBusinessGoodsQuery,
  type ManagerBusinessGoodView,
} from "@/services/goods/goodsService";
import {
  useApplyManualDiscountMutation,
  useCancelSentOrderMutation,
  useCreateDraftOrderMutation,
  useEditDraftOrderMutation,
  useInviteSentOrderMutation,
  useRemoveDraftOrderMutation,
  useSendBatchMutation,
  useTabOrdersQuery,
  useVoidSentOrderMutation,
  type PosOrderGoodRef,
  type PosOrderView,
} from "@/services/orders/ordersService";
import {
  OPERATIONAL_REASON_ACTS,
  OPERATIONAL_REASON_CATALOGUES,
  type OperationalReasonAct,
} from "restaurant-pos-packages/operationalReasons";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { usePosTabQuery } from "@/services/salesInstances/staffTabsService";
import { useBusinessProfileQuery } from "@/services/business/businessProfileApi";
import { useBusinessPromotionsQuery } from "@/services/promotions/promotionsService";
import { idFromRef } from "@/services/idRef";
import { ServiceRequestError } from "@/services/serviceErrors";
import { priceDraftLine } from "./pos/draftPricing";

function failureOf(error: unknown): ServiceRequestError | null {
  return error instanceof ServiceRequestError ? error : null;
}

export default function BusinessPosTabPage() {
  const { t } = useTranslation("business");
  const formatters = useFormatting();
  const { businessId, salesInstanceId } = useParams<{
    businessId: string;
    salesInstanceId: string;
  }>();
  const resolveError = useErrorMessage();

  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const canCorrectSentLines =
    canManageVenue(accessQuery.data) || canAdministerVenue(accessQuery.data);
  const tabQuery = usePosTabQuery(salesInstanceId);
  const ordersQuery = useTabOrdersQuery(salesInstanceId);
  const goodsQuery = useBusinessGoodsQuery(businessId);
  const promotionsQuery = useBusinessPromotionsQuery(businessId);
  const businessQuery = useBusinessProfileQuery(businessId);

  const createMutation = useCreateDraftOrderMutation(salesInstanceId ?? "");
  const editMutation = useEditDraftOrderMutation(salesInstanceId ?? "");
  const removeMutation = useRemoveDraftOrderMutation(salesInstanceId ?? "");
  const sendMutation = useSendBatchMutation(salesInstanceId ?? "");
  const voidMutation = useVoidSentOrderMutation(salesInstanceId ?? "");
  const inviteMutation = useInviteSentOrderMutation(salesInstanceId ?? "");
  const cancelMutation = useCancelSentOrderMutation(salesInstanceId ?? "");
  const discountMutation = useApplyManualDiscountMutation(
    salesInstanceId ?? "",
  );

  const [selectedGoodId, setSelectedGoodId] = useState("");
  const [addOnIds, setAddOnIds] = useState<string[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [selectedDraftIds, setSelectedDraftIds] = useState<Set<string>>(
    new Set(),
  );
  const [sentBatch, setSentBatch] = useState<{
    code: string;
    total: number;
  } | null>(null);
  const [correction, setCorrection] = useState<{
    orderId: string;
    kind: "Void" | "Invitation" | "Discount";
  } | null>(null);
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionNote, setCorrectionNote] = useState("");
  const [discountPercentage, setDiscountPercentage] = useState("");

  const currency = businessQuery.data?.currencyTrade;
  const money = (value: number) => formatters.formatCurrency(value, currency);
  const timeZone =
    businessQuery.data && !businessQuery.data.timezoneIsDefault
      ? businessQuery.data.timezone
      : undefined;

  const tab = tabQuery.data;
  const isClosed = tab?.salesInstanceStatus === "Closed";
  const dailyReferenceNumber = tab?.dailyReferenceNumber;

  const allGoods = goodsQuery.data ?? [];
  const isOrderableGood = (good: ManagerBusinessGoodView) =>
    good.availability === "Available" && (good.onMenu ?? true) && good.simple;
  const mainGoods = allGoods.filter(
    (good) => !good.addOn && isOrderableGood(good),
  );
  const addOnGoods = allGoods.filter(
    (good) => good.addOn && isOrderableGood(good),
  );
  const goodById = new Map(allGoods.map((good) => [good.id, good]));

  const selectedGood = goodById.get(selectedGoodId);
  const selectedAddOnGoods = addOnIds
    .map((id) => goodById.get(id))
    .filter(
      (good): good is ManagerBusinessGoodView => good !== undefined,
    );
  const pricing = selectedGood
    ? priceDraftLine({
        mainGood: selectedGood,
        addOns: selectedAddOnGoods,
        promotions: promotionsQuery.data ?? [],
        timeZone,
      })
    : null;
  const missingRequired =
    selectedGood?.choiceGroups.filter(
      (group) => group.required && !choices[group.id],
    ) ?? [];

  const orders = ordersQuery.data ?? [];
  const drafts = orders.filter(
    (order) => (order.orderStatus ?? "Draft") === "Draft" && !order.batchId,
  );
  const batches = tab?.batches ?? [];

  const goodName = (ref: string | PosOrderGoodRef): string => {
    const id = idFromRef(ref);
    return (
      goodById.get(id)?.name ??
      (typeof ref === "object" ? ref.name : undefined) ??
      id
    );
  };

  const choiceSummary = (order: PosOrderView): string => {
    const main = goodById.get(idFromRef(order.businessGoodId));
    return (order.choiceSelections ?? [])
      .map((selection) => {
        const group = main?.choiceGroups.find(
          (candidate) => candidate.id === idFromRef(selection.choiceGroupId),
        );
        return `${group?.name ?? idFromRef(selection.choiceGroupId)}: ${selection.choiceLabel}`;
      })
      .join("; ");
  };

  const lineSummary = (order: PosOrderView): string => {
    const additions = (order.addOns ?? []).map(goodName).join(", ");
    return additions
      ? `${goodName(order.businessGoodId)} + ${additions}`
      : goodName(order.businessGoodId);
  };

  /**
   * A draft stays editable/sendable only while its main good and every
   * add-on are still orderable; a newly-86'd good blocks the line until
   * the draft is removed.
   */
  const draftOrderable = (order: PosOrderView): boolean => {
    const main = goodById.get(idFromRef(order.businessGoodId));
    if (!main || !isOrderableGood(main)) return false;
    return (order.addOns ?? []).every((addOn) => {
      const good = goodById.get(idFromRef(addOn));
      return good !== undefined && isOrderableGood(good);
    });
  };
  const goodsReady = !goodsQuery.isLoading && !goodsQuery.isError;

  const resetBuilder = () => {
    setSelectedGoodId("");
    setAddOnIds([]);
    setChoices({});
    setComment("");
    setEditingOrderId(null);
  };

  const startEditing = (order: PosOrderView) => {
    setEditingOrderId(order._id);
    setSelectedGoodId(idFromRef(order.businessGoodId));
    setAddOnIds((order.addOns ?? []).map(idFromRef).filter(Boolean));
    setChoices(
      Object.fromEntries(
        (order.choiceSelections ?? []).map((selection) => [
          idFromRef(selection.choiceGroupId),
          selection.choiceLabel,
        ]),
      ),
    );
    setComment(order.comments ?? "");
  };

  const setDraftSelected = (orderId: string, selected: boolean) => {
    setSelectedDraftIds((current) => {
      const next = new Set(current);
      if (selected) {
        next.add(orderId);
      } else {
        next.delete(orderId);
      }
      return next;
    });
  };

  /**
   * A sent line can be voided or invited while it is still chargeable
   * (Open, or Paid on a reopened day — the server refuses otherwise).
   * The server repeats the manager-layer check; the snapshot only gates
   * whether the controls are offered at all.
   */
  const canVoidOrInvite = (order: PosOrderView): boolean =>
    order.billingStatus === undefined ||
    order.billingStatus === "Open" ||
    order.billingStatus === "Paid";

  /** Only a still-open line can take a manual discount (server repeats this). */
  const canDiscount = (order: PosOrderView): boolean =>
    order.billingStatus === undefined || order.billingStatus === "Open";

  const correctionAct = (
    kind: "Void" | "Invitation" | "Discount",
  ): OperationalReasonAct =>
    kind === "Void"
      ? OPERATIONAL_REASON_ACTS.VOID
      : kind === "Invitation"
        ? OPERATIONAL_REASON_ACTS.INVITATION
        : OPERATIONAL_REASON_ACTS.MANUAL_DISCOUNT;

  const openCorrection = (
    orderId: string,
    kind: "Void" | "Invitation" | "Discount",
  ) => {
    voidMutation.reset();
    inviteMutation.reset();
    discountMutation.reset();
    setCorrection({ orderId, kind });
    setCorrectionReason("");
    setCorrectionNote("");
    setDiscountPercentage("");
  };

  const closeCorrection = () => {
    setCorrection(null);
    setCorrectionReason("");
    setCorrectionNote("");
    setDiscountPercentage("");
  };

  const discountPercentageValue = Number(discountPercentage);
  const discountPercentageValid =
    Number.isFinite(discountPercentageValue) &&
    discountPercentageValue > 0 &&
    discountPercentageValue <= 100;

  const submitCorrection = (event: React.FormEvent) => {
    event.preventDefault();
    if (!correction || !correctionReason) return;
    const reason = {
      reasonCode: correctionReason,
      ...(correctionReason === "other" && correctionNote.trim()
        ? { reasonNote: correctionNote.trim() }
        : {}),
    };
    if (correction.kind === "Discount") {
      if (!discountPercentageValid) return;
      discountMutation.mutate(
        {
          orderId: correction.orderId,
          body: { discountPercentage: discountPercentageValue, ...reason },
        },
        { onSuccess: closeCorrection },
      );
      return;
    }
    const mutation =
      correction.kind === "Void" ? voidMutation : inviteMutation;
    mutation.mutate(
      { orderId: correction.orderId, body: reason },
      { onSuccess: closeCorrection },
    );
  };

  const correctionFailure =
    failureOf(voidMutation.error) ??
    failureOf(inviteMutation.error) ??
    failureOf(discountMutation.error);

  const builderFailure =
    failureOf(editMutation.error) ?? failureOf(createMutation.error);
  const removeFailure = failureOf(removeMutation.error);
  const sendFailure = failureOf(sendMutation.error);

  const hasUnorderableSelection =
    !selectedGood ||
    !isOrderableGood(selectedGood) ||
    addOnIds.some((id) => {
      const good = goodById.get(id);
      return good === undefined || !isOrderableGood(good);
    });

  const submitDisabled =
    hasUnorderableSelection ||
    missingRequired.length > 0 ||
    dailyReferenceNumber === undefined ||
    goodsQuery.isLoading ||
    promotionsQuery.isLoading ||
    businessQuery.isLoading ||
    createMutation.isPending ||
    editMutation.isPending;

  const submitBuilder = (event: React.FormEvent) => {
    event.preventDefault();
    if (!selectedGood || !pricing || dailyReferenceNumber === undefined) return;

    const selectionList = selectedGood.choiceGroups
      .filter((group) => choices[group.id])
      .map((group) => ({
        choiceGroupId: group.id,
        choiceLabel: choices[group.id],
      }));
    const line = {
      businessGoodId: selectedGood.id,
      ...(addOnIds.length > 0 ? { addOns: [...addOnIds] } : {}),
      ...(selectionList.length > 0 ? { choiceSelections: selectionList } : {}),
      orderGrossPrice: pricing.orderGrossPrice,
      orderNetPrice: pricing.orderNetPrice,
      orderCostPrice: pricing.orderCostPrice,
      ...(pricing.promotionApplyed
        ? { promotionApplyed: pricing.promotionApplyed }
        : {}),
      ...(comment.trim() ? { comments: comment.trim() } : {}),
    };

    if (editingOrderId) {
      editMutation.mutate(
        { orderId: editingOrderId, body: line },
        { onSuccess: resetBuilder },
      );
    } else {
      createMutation.mutate(
        {
          ...line,
          salesInstanceId: salesInstanceId as string,
          businessId: businessId as string,
          dailyReferenceNumber,
        },
        { onSuccess: resetBuilder },
      );
    }
  };

  if (tabQuery.isLoading || ordersQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("pos.workspace.states.loading")}</span>
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-40 w-full max-w-4xl" />
      </main>
    );
  }

  const loadFailure = failureOf(tabQuery.error) ?? failureOf(ordersQuery.error);
  if (tabQuery.isError || ordersQuery.isError || !businessId || !salesInstanceId) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">
          {t("pos.workspace.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="text-base">
              {t("pos.workspace.states.errorTitle")}
            </CardTitle>
            <CardDescription>
              {t("pos.workspace.states.errorDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Alert>
              {resolveError(
                loadFailure ?? { code: "salesInstanceFetch.transport" },
              )}
            </Alert>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                void tabQuery.refetch();
                void ordersQuery.refetch();
              }}
            >
              {t("pos.workspace.states.retry")}
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  const pointName =
    tab?.salesPointId && typeof tab.salesPointId === "object"
      ? tab.salesPointId.salesPointName
      : undefined;

  const statusText = tab?.salesInstanceStatus
    ? t(`pos.workspace.status.${tab.salesInstanceStatus}`)
    : null;
  const tabMeta =
    statusText && tab?.guests !== undefined
      ? t("pos.workspace.statusWithGuests", {
          status: statusText,
          guests: tab.guests,
        })
      : statusText;

  return (
    <main className="min-h-0 flex-1 space-y-4 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-foreground">
            {pointName ?? t("pos.workspace.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            <span>{tabMeta}</span>
            {tab?.clientName ? (
              <>
                <span aria-hidden="true"> · </span>
                <span>{tab.clientName}</span>
              </>
            ) : null}
          </p>
        </div>
        <Button type="button" variant="outline" asChild>
          <Link to={canonicalBusinessPosPath(businessId)}>
            {t("pos.workspace.backToPos")}
          </Link>
        </Button>
      </div>

      {isClosed ? (
        <Alert>{t("pos.workspace.closedNotice")}</Alert>
      ) : null}
      {sentBatch ? (
        <Alert tone="success">
          {t("pos.workspace.batchSentWithTotal", {
            code: sentBatch.code,
            total: money(sentBatch.total),
          })}
        </Alert>
      ) : null}

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">
            {t("pos.workspace.draftsTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {removeFailure ? (
            <Alert tone="error">{resolveError(removeFailure)}</Alert>
          ) : null}
          {drafts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("pos.workspace.noDrafts")}
            </p>
          ) : (
            <ul className="space-y-2">
              {drafts.map((order) => {
                const summaries = choiceSummary(order);
                const blocked = goodsReady && !draftOrderable(order);
                const canSendOrEdit = !isClosed && !blocked;
                return (
                <li
                  key={order._id}
                  className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3 text-sm"
                >
                  {canSendOrEdit ? (
                    <Checkbox
                      aria-label={t("pos.workspace.selectDraft", {
                        name: goodName(order.businessGoodId),
                      })}
                      checked={selectedDraftIds.has(order._id)}
                      onCheckedChange={(checked) =>
                        setDraftSelected(order._id, checked === true)
                      }
                    />
                  ) : null}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="font-medium">{lineSummary(order)}</div>
                    {summaries ? (
                      <div className="text-muted-foreground">{summaries}</div>
                    ) : null}
                    {blocked ? (
                      <div className="text-muted-foreground">
                        {t("pos.workspace.goodUnavailable")}
                      </div>
                    ) : null}
                    {order.comments ? (
                      <div className="text-muted-foreground">{order.comments}</div>
                    ) : null}
                    {order.promotionApplyed ? (
                      <div className="text-muted-foreground">
                        {t("pos.workspace.promotionApplied", {
                          name: order.promotionApplyed,
                        })}
                      </div>
                    ) : null}
                  </div>
                  <div className="font-medium">{money(order.orderNetPrice)}</div>
                  {!isClosed ? (
                    <div className="flex gap-2">
                      {canSendOrEdit ? (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => startEditing(order)}
                        >
                          {t("pos.workspace.editDraft")}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        variant="outline"
                        disabled={removeMutation.isPending}
                        onClick={() =>
                          removeMutation.mutate(order._id, {
                            onSuccess: () => {
                              if (editingOrderId === order._id) resetBuilder();
                              setSelectedDraftIds((current) => {
                                const next = new Set(current);
                                next.delete(order._id);
                                return next;
                              });
                            },
                          })
                        }
                      >
                        {t("pos.workspace.removeDraft")}
                      </Button>
                    </div>
                  ) : null}
                </li>
                );
              })}
            </ul>
          )}
          {!isClosed && drafts.length > 0 ? (
            <div className="space-y-2">
              <Button
                type="button"
                disabled={selectedDraftIds.size === 0 || sendMutation.isPending}
                onClick={() =>
                  sendMutation.mutate([...selectedDraftIds], {
                    onSuccess: (result) => {
                      setSentBatch({
                        code: result.batch.identificationCode,
                        total: result.orders.reduce(
                          (total, order) => total + order.orderNetPrice,
                          0,
                        ),
                      });
                      setSelectedDraftIds(new Set());
                    },
                  })
                }
              >
                {t("pos.workspace.sendSelected")}
              </Button>
              {sendFailure ? (
                <Alert tone="error">{resolveError(sendFailure)}</Alert>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {!isClosed ? (
        <Card className="w-full max-w-4xl">
          <CardHeader>
            <CardTitle className="text-base">
              {editingOrderId
                ? t("pos.workspace.editingTitle")
                : t("pos.workspace.builderTitle")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {goodsQuery.isError ? (
              <Alert tone="error">
                {t("pos.workspace.goodsUnavailable")}
              </Alert>
            ) : (
              <form className="space-y-4" onSubmit={submitBuilder}>
                <div className="space-y-1">
                  <Label htmlFor="pos-main-good">
                    {t("pos.workspace.mainGood")}
                  </Label>
                  <select
                    id="pos-main-good"
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={selectedGoodId}
                    onChange={(event) => {
                      setSelectedGoodId(event.target.value);
                      setAddOnIds([]);
                      setChoices({});
                    }}
                  >
                    <option value="">{t("pos.workspace.selectGood")}</option>
                    {mainGoods.map((good) => (
                      <option key={good.id} value={good.id}>
                        {good.name} — {money(good.sellingPrice)}
                      </option>
                    ))}
                  </select>
                </div>

                {selectedGood?.choiceGroups.map((group) => (
                  <fieldset key={group.id} className="space-y-1">
                    <legend className="text-sm font-medium">
                      {group.name}
                      {group.required ? (
                        <span className="text-muted-foreground">
                          {" "}
                          ({t("pos.workspace.required")})
                        </span>
                      ) : null}
                    </legend>
                    <div className="flex flex-wrap gap-3">
                      {group.choices.map((choice) => (
                        <label
                          key={choice.label}
                          className="flex items-center gap-1 text-sm"
                        >
                          <input
                            type="radio"
                            name={`choice-${group.id}`}
                            value={choice.label}
                            checked={choices[group.id] === choice.label}
                            onChange={() =>
                              setChoices((current) => ({
                                ...current,
                                [group.id]: choice.label,
                              }))
                            }
                          />
                          {choice.label}
                        </label>
                      ))}
                      {!group.required ? (
                        <label className="flex items-center gap-1 text-sm">
                          <input
                            type="radio"
                            name={`choice-${group.id}`}
                            value=""
                            checked={!choices[group.id]}
                            onChange={() =>
                              setChoices((current) => {
                                const next = { ...current };
                                delete next[group.id];
                                return next;
                              })
                            }
                          />
                          {t("pos.workspace.noChoice")}
                        </label>
                      ) : null}
                    </div>
                  </fieldset>
                ))}

                {addOnGoods.length > 0 && selectedGood ? (
                  <div className="space-y-2">
                    <span className="text-sm font-medium">
                      {t("pos.workspace.addOns")}
                    </span>
                    {addOnIds.map((addOnId, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <Label htmlFor={`pos-addon-${index}`} className="sr-only">
                          {t("pos.workspace.addOnLabel", { index: index + 1 })}
                        </Label>
                        <select
                          id={`pos-addon-${index}`}
                          aria-label={t("pos.workspace.addOnLabel", {
                            index: index + 1,
                          })}
                          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                          value={addOnId}
                          onChange={(event) =>
                            setAddOnIds((current) =>
                              current.map((id, i) =>
                                i === index ? event.target.value : id,
                              ),
                            )
                          }
                        >
                          {addOnGoods.map((good) => (
                            <option key={good.id} value={good.id}>
                              {good.name} — {money(good.sellingPrice)}
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          variant="outline"
                          aria-label={t("pos.workspace.removeAddOn", {
                            index: index + 1,
                          })}
                          onClick={() =>
                            setAddOnIds((current) =>
                              current.filter((_, i) => i !== index),
                            )
                          }
                        >
                          ×
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        setAddOnIds((current) => [
                          ...current,
                          addOnGoods[0].id,
                        ])
                      }
                    >
                      {t("pos.workspace.addAddOn")}
                    </Button>
                  </div>
                ) : null}

                <div className="space-y-1">
                  <Label htmlFor="pos-comment">
                    {t("pos.workspace.comment")}
                  </Label>
                  <Input
                    id="pos-comment"
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                  />
                </div>

                {pricing ? (
                  <div className="space-y-1 text-sm">
                    <div>
                      {t("pos.workspace.draftTotal")}:{" "}
                      {money(pricing.orderNetPrice)}
                    </div>
                    {pricing.promotionApplyed ? (
                      <div className="text-muted-foreground">
                        {t("pos.workspace.promotionApplied", {
                          name: pricing.promotionApplyed,
                        })}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {missingRequired.length > 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t("pos.workspace.requiredChoiceMissing", {
                      group: missingRequired[0].name,
                    })}
                  </p>
                ) : null}

                {builderFailure ? (
                  <Alert tone="error">{resolveError(builderFailure)}</Alert>
                ) : null}

                <div className="flex gap-2">
                  <Button type="submit" disabled={submitDisabled}>
                    {editingOrderId
                      ? t("pos.workspace.saveDraft")
                      : t("pos.workspace.addDraft")}
                  </Button>
                  {editingOrderId ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={resetBuilder}
                    >
                      {t("pos.workspace.cancelEdit")}
                    </Button>
                  ) : null}
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">
            {t("pos.workspace.billTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {batches.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {t("pos.workspace.noSentBatches")}
            </p>
          ) : (
            batches.map((batch, batchIndex) => (
              <div
                key={`${batch.identificationCode}-${batchIndex}`}
                className="space-y-1 rounded-md border border-border p-3 text-sm"
              >
                <div className="font-medium">
                  {t("pos.workspace.batchCode", {
                    code: batch.identificationCode,
                  })}
                </div>
                <ul className="space-y-1">
                  {batch.orders.map((order) => (
                    <li key={order._id} className="space-y-2">
                      <div className="flex items-center justify-between gap-3">
                        <span>
                          {lineSummary(order)}
                          {order.billingStatus &&
                          order.billingStatus !== "Open" ? (
                            <span className="ml-2 font-medium">
                              {t(
                                `pos.workspace.billingStatus.${order.billingStatus}`,
                              )}
                            </span>
                          ) : null}
                          {order.billingStatus === "Void" ||
                          order.billingStatus === "Invitation" ? (
                            <span className="ml-2 text-muted-foreground">
                              {t("pos.workspace.uncharged")}
                            </span>
                          ) : null}
                        </span>
                        <span className="text-right">
                          <span className="font-medium">
                            {money(order.orderNetPrice)}
                          </span>
                          {order.orderGrossPrice !== order.orderNetPrice ? (
                            <span className="text-muted-foreground">
                              {" "}
                              ({money(order.orderGrossPrice)})
                            </span>
                          ) : null}
                          {order.promotionApplyed ? (
                            <span className="block text-muted-foreground">
                              {t("pos.workspace.promotionApplied", {
                                name: order.promotionApplyed,
                              })}
                            </span>
                          ) : null}
                          {order.discountPercentage !== undefined ? (
                            <span className="block text-muted-foreground">
                              {t("pos.workspace.manualDiscountApplied", {
                                percentage: order.discountPercentage,
                              })}
                            </span>
                          ) : null}
                        </span>
                      </div>
                      {canCorrectSentLines && !isClosed ? (
                        <div className="flex flex-wrap gap-2">
                          {canVoidOrInvite(order) ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() =>
                                  openCorrection(order._id, "Void")
                                }
                              >
                                {t("pos.workspace.voidLine")}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() =>
                                  openCorrection(order._id, "Invitation")
                                }
                              >
                                {t("pos.workspace.inviteLine")}
                              </Button>
                            </>
                          ) : null}
                          {canDiscount(order) ? (
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() =>
                                openCorrection(order._id, "Discount")
                              }
                            >
                              {t("pos.workspace.discountLine")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            disabled={cancelMutation.isPending}
                            onClick={() =>
                              cancelMutation.mutate(order._id, {
                                onSuccess: () => {
                                  if (correction?.orderId === order._id) {
                                    closeCorrection();
                                  }
                                },
                              })
                            }
                          >
                            {t("pos.workspace.cancelLine")}
                          </Button>
                        </div>
                      ) : null}
                      {cancelMutation.variables === order._id &&
                      failureOf(cancelMutation.error) ? (
                        <Alert tone="error">
                          {resolveError(failureOf(cancelMutation.error))}
                        </Alert>
                      ) : null}
                      {correction?.orderId === order._id ? (
                        <form
                          className="flex flex-wrap items-end gap-2"
                          onSubmit={submitCorrection}
                        >
                          {correction.kind === "Discount" ? (
                            <div className="space-y-1">
                              <Label
                                htmlFor={`correction-discount-${order._id}`}
                              >
                                {t("pos.workspace.discountPercentage")}
                              </Label>
                              <Input
                                id={`correction-discount-${order._id}`}
                                type="number"
                                min="0"
                                max="100"
                                step="any"
                                value={discountPercentage}
                                onChange={(event) =>
                                  setDiscountPercentage(event.target.value)
                                }
                              />
                            </div>
                          ) : null}
                          <div className="space-y-1">
                            <Label
                              htmlFor={`correction-reason-${order._id}`}
                            >
                              {t("pos.workspace.correctionReason")}
                            </Label>
                            <select
                              id={`correction-reason-${order._id}`}
                              className="flex h-10 rounded-md border border-input bg-background px-3 py-2 text-sm"
                              value={correctionReason}
                              onChange={(event) =>
                                setCorrectionReason(event.target.value)
                              }
                            >
                              <option value="">
                                {t("pos.workspace.correctionSelectReason")}
                              </option>
                              {OPERATIONAL_REASON_CATALOGUES[
                                correctionAct(correction.kind)
                              ]
                                .filter((entry) => !entry.retired)
                                .map((entry) => (
                                  <option key={entry.code} value={entry.code}>
                                    {t(
                                      `pos.workspace.reasons.${entry.code}`,
                                    )}
                                  </option>
                                ))}
                            </select>
                          </div>
                          {correctionReason === "other" ? (
                            <div className="space-y-1">
                              <Label
                                htmlFor={`correction-note-${order._id}`}
                              >
                                {t("pos.workspace.correctionReasonNote")}
                              </Label>
                              <Input
                                id={`correction-note-${order._id}`}
                                value={correctionNote}
                                onChange={(event) =>
                                  setCorrectionNote(event.target.value)
                                }
                              />
                            </div>
                          ) : null}
                          <Button
                            type="submit"
                            disabled={
                              !correctionReason ||
                              (correction.kind === "Discount" &&
                                !discountPercentageValid) ||
                              voidMutation.isPending ||
                              inviteMutation.isPending ||
                              discountMutation.isPending
                            }
                          >
                            {t("pos.workspace.applyCorrection")}
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={closeCorrection}
                          >
                            {t("pos.workspace.cancelCorrection")}
                          </Button>
                          {correctionFailure ? (
                            <Alert tone="error" className="w-full">
                              {resolveError(correctionFailure)}
                            </Alert>
                          ) : null}
                        </form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
          <div className="space-y-1">
            <div className="text-sm font-medium">
              {t("pos.workspace.paymentsTitle")}
            </div>
            {(tab?.payments ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("pos.workspace.noPayments")}
              </p>
            ) : (
              <ul className="space-y-1 text-sm">
                {(tab?.payments ?? []).map((payment, paymentIndex) => (
                  <li
                    key={payment._id ?? paymentIndex}
                    className="flex items-center justify-between gap-3"
                  >
                    <span>
                      {payment.paymentMethodType === "Cash" ||
                      payment.paymentMethodType === "Card"
                        ? t(
                            `pos.workspace.paymentMethods.${payment.paymentMethodType}`,
                          )
                        : payment.paymentMethodType}
                      {payment.methodBranch ? ` · ${payment.methodBranch}` : null}
                    </span>
                    <span className="text-right">
                      <span className="font-medium">
                        {money(payment.amount)}
                      </span>
                      {payment.tipAmount ? (
                        <span className="block text-muted-foreground">
                          {t("pos.workspace.paymentTip", {
                            amount: money(payment.tipAmount),
                          })}
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">
              {t("pos.workspace.outstandingBalance")}
            </span>
            <span className="font-medium">
              {money(tab?.outstandingBalance ?? 0)}
            </span>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
