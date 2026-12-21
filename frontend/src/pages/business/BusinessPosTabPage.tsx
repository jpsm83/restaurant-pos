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
 *
 * Between the builder and the bill sits the transfer pull panel: the
 * tab's responsible employee pulls drafts, whole sent batches, or full
 * contents from another open staff tab into this one, with no source
 * approval (see pos/TransferPullPanel).
 *
 * Below the bill sits the pay screen: any employee requests the bill and
 * takes part-payments (cash with tendered change, or card with an optional
 * tip), an ephemeral split arrangement guides sequential parts, and only
 * the responsible employee closes — by the covering payment or by closing
 * a bill that owes nothing (see pos/PaySection).
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import type { ICustomerReceipt } from "restaurant-pos-packages/interfaces/ICustomerReceipt";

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
  useCreateDraftOrderMutation,
  useEditDraftOrderMutation,
  useRemoveDraftOrderMutation,
  useSendBatchMutation,
  useTabOrdersQuery,
  type PosOrderGoodRef,
  type PosOrderView,
} from "@/services/orders/ordersService";
import {
  usePosTabQuery,
  useReceiptDocumentQuery,
} from "@/services/salesInstances/staffTabsService";
import BillSection from "./pos/BillSection";
import CustomerDocumentView from "./pos/CustomerDocumentView";
import PaySection from "./pos/PaySection";
import TransferPullPanel from "./pos/TransferPullPanel";
import { useBusinessProfileQuery } from "@/services/business/businessProfileApi";
import { useBusinessPromotionsQuery } from "@/services/promotions/promotionsService";
import { currencyMinorUnitDigits } from "restaurant-pos-packages/enums";
import { idFromRef } from "@/services/idRef";
import { asServiceRequestError } from "@/services/serviceErrors";
import { priceDraftLine } from "./pos/draftPricing";

export default function BusinessPosTabPage() {
  const { t } = useTranslation("business");
  const formatters = useFormatting();
  const { businessId, salesInstanceId } = useParams<{
    businessId: string;
    salesInstanceId: string;
  }>();
  const resolveError = useErrorMessage();

  const tabQuery = usePosTabQuery(salesInstanceId);
  const ordersQuery = useTabOrdersQuery(salesInstanceId);
  const goodsQuery = useBusinessGoodsQuery(businessId);
  const promotionsQuery = useBusinessPromotionsQuery(businessId);
  const businessQuery = useBusinessProfileQuery(businessId);

  const createMutation = useCreateDraftOrderMutation(salesInstanceId ?? "");
  const editMutation = useEditDraftOrderMutation(salesInstanceId ?? "");
  const removeMutation = useRemoveDraftOrderMutation(salesInstanceId ?? "");
  const sendMutation = useSendBatchMutation(salesInstanceId ?? "");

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
  // Original receipt returned by this session's closing act; a fresh visit to
  // a closed tab shows the frozen snapshot from the receipt read instead.
  // Leaving the tab resets it during render so a later visit reads the
  // frozen reprint rather than showing a stale close-success copy. It also
  // stops applying once the tab's active receipt number moves to a
  // replacement, so the replacement snapshot is read rather than kept
  // behind the original close-success copy.
  const [receiptState, setReceiptState] = useState<{
    salesInstanceId: string | undefined;
    receipt: ICustomerReceipt | null;
  }>({ salesInstanceId, receipt: null });
  if (receiptState.salesInstanceId !== salesInstanceId) {
    setReceiptState({ salesInstanceId, receipt: null });
  }

  const currency = businessQuery.data?.currencyTrade;
  const money = (value: number) => formatters.formatCurrency(value, currency);
  // The profile already resolves a missing/unsupported stored zone to
  // "UTC", which is exactly the shared algorithm's fallback — pass the
  // resolved zone through so draft pricing evaluates the venue's weekday,
  // never this device's local one.
  const timeZone = businessQuery.data?.timezone;
  const digits = currencyMinorUnitDigits(currency ?? "");

  const tab = tabQuery.data;
  const isClosed = tab?.salesInstanceStatus === "Closed";
  const dailyReferenceNumber = tab?.dailyReferenceNumber;
  const storedIssuedReceipt = receiptState.receipt;
  const currentIssuedReceipt =
    storedIssuedReceipt &&
    (tab?.receiptNumber == null ||
      tab.receiptNumber === storedIssuedReceipt.receiptNumber)
      ? storedIssuedReceipt
      : null;
  const shouldReadReceipt =
    isClosed && tab?.receiptNumber != null && currentIssuedReceipt === null;
  const receiptQuery = useReceiptDocumentQuery(
    salesInstanceId ?? "",
    shouldReadReceipt,
  );
  const receiptFailure = asServiceRequestError(receiptQuery.error);
  const readReceipt =
    receiptQuery.data &&
    (tab?.receiptNumber == null ||
      receiptQuery.data.receiptNumber === tab.receiptNumber)
      ? receiptQuery.data
      : undefined;
  const displayedReceipt =
    currentIssuedReceipt ?? (shouldReadReceipt ? readReceipt : undefined);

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
  // Editing a draft whose good was 86'd keeps that good selectable (so the
  // line's contents stay visible) while the submit guard below still
  // blocks saving/sending until an orderable good replaces it.
  const currentMainGood = goodById.get(selectedGoodId);
  const mainGoodOptions =
    currentMainGood &&
    !mainGoods.some((good) => good.id === selectedGoodId)
      ? [...mainGoods, currentMainGood]
      : mainGoods;

  const selectedGood = goodById.get(selectedGoodId);
  const selectedAddOnGoods = addOnIds
    .map((id) => goodById.get(id))
    .filter(
      (good): good is ManagerBusinessGoodView => good !== undefined,
    );
  // As with the main good, a selected add-on that stopped being orderable
  // stays in its picker while editing; the submit guard blocks saving it.
  const addOnOptions = [
    ...addOnGoods,
    ...selectedAddOnGoods.filter(
      (good) => !addOnGoods.some((candidate) => candidate.id === good.id),
    ),
  ];
  const pricing = selectedGood
    ? priceDraftLine({
        mainGood: selectedGood,
        addOns: selectedAddOnGoods,
        promotions: promotionsQuery.data ?? [],
        timeZone,
        digits,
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
   * A draft stays sendable only while its main good and every add-on are
   * still orderable; a newly-86'd good blocks sending until the draft is
   * edited to an orderable good or removed.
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
    // A fresh builder must not inherit the last create/edit's failure or
    // a stale "batch sent" receipt from an earlier round.
    createMutation.reset();
    editMutation.reset();
    setSentBatch(null);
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


  const builderFailure =
    asServiceRequestError(editMutation.error) ?? asServiceRequestError(createMutation.error);
  const removeFailure = asServiceRequestError(removeMutation.error);
  const sendFailure = asServiceRequestError(sendMutation.error);

  const hasUnorderableSelection =
    !selectedGood ||
    !isOrderableGood(selectedGood) ||
    addOnIds.some((id) => {
      const good = goodById.get(id);
      return good === undefined || !isOrderableGood(good);
    });

  // A failed promotions/profile read would price the draft against the
  // wrong promotions or weekday and fail only at send, so it blocks here
  // exactly like a goods failure (a promotions 404 already reads as []).
  const submitDisabled =
    hasUnorderableSelection ||
    missingRequired.length > 0 ||
    dailyReferenceNumber === undefined ||
    goodsQuery.isLoading ||
    goodsQuery.isError ||
    promotionsQuery.isLoading ||
    promotionsQuery.isError ||
    businessQuery.isLoading ||
    businessQuery.isError ||
    createMutation.isPending ||
    editMutation.isPending;

  const submitBuilder = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitDisabled) return;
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

  const loadFailure = asServiceRequestError(tabQuery.error) ?? asServiceRequestError(ordersQuery.error);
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
          count: tab.guests,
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
      {displayedReceipt ? (
        <CustomerDocumentView
          receipt={displayedReceipt}
          forwardTarget={{ businessId, salesInstanceId }}
        />
      ) : null}
      {shouldReadReceipt && receiptFailure ? (
        <Alert tone="error">{resolveError(receiptFailure)}</Alert>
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
                // A blocked draft can still be edited (to swap the 86'd
                // good while keeping add-ons/choices/comment); only its
                // send stays blocked.
                const canSend = !isClosed && !blocked;
                const canEdit = !isClosed;
                return (
                <li
                  key={order._id}
                  className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3 text-sm"
                >
                  {canSend ? (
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
                      {canEdit ? (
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
            {goodsQuery.isError && allGoods.length === 0 ? (
              <div className="space-y-3">
                <Alert tone="error">
                  {t("pos.workspace.goodsUnavailable")}
                </Alert>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void goodsQuery.refetch()}
                  >
                    {t("pos.workspace.states.retry")}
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
              </div>
            ) : (
              <form className="space-y-4" onSubmit={submitBuilder}>
                {goodsQuery.isError ? (
                  <Alert tone="error">
                    {t("pos.workspace.goodsUnavailable")}{" "}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void goodsQuery.refetch()}
                    >
                      {t("pos.workspace.states.retry")}
                    </Button>
                  </Alert>
                ) : null}
                {promotionsQuery.isError ? (
                  <Alert tone="error">
                    {t("pos.workspace.promotionsUnavailable")}{" "}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void promotionsQuery.refetch()}
                    >
                      {t("pos.workspace.states.retry")}
                    </Button>
                  </Alert>
                ) : null}
                {businessQuery.isError ? (
                  <Alert tone="error">
                    {t("pos.workspace.businessProfileUnavailable")}{" "}
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void businessQuery.refetch()}
                    >
                      {t("pos.workspace.states.retry")}
                    </Button>
                  </Alert>
                ) : null}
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
                    {mainGoodOptions.map((good) => (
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

                {addOnOptions.length > 0 && selectedGood ? (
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
                          {addOnOptions.map((good) => (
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
                      disabled={addOnGoods.length === 0}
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

                {dailyReferenceNumber === undefined ? (
                  <p className="text-sm text-muted-foreground">
                    {t("pos.workspace.builderDailyRefMissing")}
                  </p>
                ) : null}

                {selectedGoodId !== "" && hasUnorderableSelection ? (
                  <p className="text-sm text-muted-foreground">
                    {t("pos.workspace.selectionUnavailable")}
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

      {!isClosed ? (
        <TransferPullPanel
          businessId={businessId}
          salesInstanceId={salesInstanceId}
          responsibleUserId={
            tab?.responsibleByUserId
              ? idFromRef(tab.responsibleByUserId)
              : undefined
          }
          money={money}
          lineSummary={lineSummary}
        />
      ) : null}

      <BillSection
        businessId={businessId}
        salesInstanceId={salesInstanceId}
        batches={tab?.batches ?? []}
        payments={tab?.payments ?? []}
        outstandingBalance={tab?.outstandingBalance ?? 0}
        isClosed={isClosed}
        billNumber={tab?.billNumber}
        money={money}
        lineSummary={lineSummary}
        choiceSummary={choiceSummary}
      />

      {/* Pay amounts derive in the business currency's minor units, so the
          section waits for the profile (a failed profile still renders it
          with the default digits rather than hiding payment entirely). */}
      {!isClosed && !businessQuery.isLoading ? (
        <PaySection
          key={salesInstanceId}
          businessId={businessId}
          salesInstanceId={salesInstanceId}
          tabStatus={tab?.salesInstanceStatus}
          guests={tab?.guests}
          responsibleUserId={
            tab?.responsibleByUserId
              ? idFromRef(tab.responsibleByUserId)
              : undefined
          }
          batches={tab?.batches ?? []}
          hasRecordedPayments={(tab?.payments?.length ?? 0) > 0}
          outstandingBalance={tab?.outstandingBalance ?? 0}
          draftsCount={drafts.length}
          currency={currency}
          money={money}
          lineSummary={lineSummary}
          onReceiptIssued={(receipt) =>
            setReceiptState({
              salesInstanceId: salesInstanceId as string,
              receipt,
            })
          }
        />
      ) : null}
    </main>
  );
}
