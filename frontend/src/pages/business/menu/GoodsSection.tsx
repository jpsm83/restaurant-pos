/**
 * Availability helpers, CreateGoodForm, GoodRow, and GoodsList for the Menu surface.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  goodsTaxCategoriesEnums,
  sellableMainCategoriesEnums,
  type AvailabilityState,
  type SellableMainCategory,
} from "restaurant-pos-packages/enums";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
import { Textarea } from "@/components/ui/textarea";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useBusinessGoodsQuery,
  useClearBusinessGoodUnavailableMutation,
  useCreateBusinessGoodMutation,
  useDeleteBusinessGoodMutation,
  useMarkBusinessGoodUnavailableMutation,
  useReactivateBusinessGoodMutation,
  useUpdateBusinessGoodMutation,
  type ManagerBusinessGoodView,
} from "@/services/goods/goodsService";
import type { ChoiceGroupView } from "@/services/goods/choiceGroupsService";
import { ServiceRequestError } from "@/services/serviceErrors";
import {
  useSubcategoryTreeQuery,
  type SubcategoryTree,
} from "@/services/subcategories/subcategoriesService";

import { goodsDeleteBlockerCopy } from "./fieldMessages";
import { GoodImagesEditor } from "./GoodImagesEditor";
import {
  draftsFromStored,
  revokeNewPreviews,
  type DraftImage,
} from "./goodImageDrafts";
import { ChoiceGroupAssignmentPicker } from "./ChoiceGroupsSection";
import { nodesForCategory } from "./subcategoryTreeHelpers";

const AVAILABILITY_LABEL_KEYS: Record<
  AvailabilityState,
  "available" | "soldOut" | "manuallyUnavailable"
> = {
  Available: "available",
  "Sold out": "soldOut",
  "Manually unavailable": "manuallyUnavailable",
};

function availabilityLabelKey(
  availability: AvailabilityState,
): `menu.goods.availability.${"available" | "soldOut" | "manuallyUnavailable"}` {
  return `menu.goods.availability.${AVAILABILITY_LABEL_KEYS[availability]}`;
}

export function CreateGoodForm({
  businessId,
  tree,
  choiceGroups,
}: {
  businessId: string;
  tree: SubcategoryTree | undefined;
  choiceGroups: ChoiceGroupView[];
}) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const createMutation = useCreateBusinessGoodMutation(businessId);
  const [name, setName] = useState("");
  const [keyword, setKeyword] = useState("");
  const [mainCategory, setMainCategory] = useState<SellableMainCategory>("Food");
  const [subcategoryId, setSubcategoryId] = useState("");
  const [taxCategory, setTaxCategory] = useState<(typeof goodsTaxCategoriesEnums)[number]>("Food");
  const [sellingPrice, setSellingPrice] = useState("");
  const [preparationTime, setPreparationTime] = useState("");
  const [description, setDescription] = useState("");
  const [onMenu, setOnMenu] = useState(true);
  const [addOn, setAddOn] = useState(false);
  const [choiceGroupIds, setChoiceGroupIds] = useState<string[]>([]);
  const [imageDrafts, setImageDrafts] = useState<DraftImage[]>([]);

  const subcategoryOptions = useMemo(
    () => nodesForCategory(tree, mainCategory),
    [tree, mainCategory],
  );

  const writeFailure =
    createMutation.error instanceof ServiceRequestError
      ? createMutation.error
      : null;

  useEffect(() => {
    return () => revokeNewPreviews(imageDrafts);
  }, [imageDrafts]);

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const imageFiles = imageDrafts
          .filter((draft): draft is Extract<DraftImage, { kind: "new" }> => draft.kind === "new")
          .map((draft) => draft.file);
        createMutation.mutate(
          {
            name,
            keyword,
            mainCategory,
            subcategoryId,
            taxCategory,
            sellingPrice: Number(sellingPrice),
            preparationTime: Number(preparationTime),
            onMenu,
            addOn,
            choiceGroupIds,
            description: description.trim() === "" ? undefined : description,
            ...(imageFiles.length > 0 ? { imageFiles } : {}),
          },
          {
            onSuccess: () => {
              revokeNewPreviews(imageDrafts);
              setName("");
              setKeyword("");
              setSellingPrice("");
              setPreparationTime("");
              setDescription("");
              setAddOn(false);
              setOnMenu(true);
              setChoiceGroupIds([]);
              setImageDrafts([]);
            },
          },
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="good-name">{t("menu.goods.form.name")}</Label>
          <Input
            id="good-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="good-keyword">{t("menu.goods.form.keyword")}</Label>
          <Input
            id="good-keyword"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="good-main-category">{t("menu.goods.form.mainCategory")}</Label>
          <Select
            value={mainCategory}
            onValueChange={(value) => {
              setMainCategory(value as SellableMainCategory);
              setSubcategoryId("");
            }}
          >
            <SelectTrigger id="good-main-category">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sellableMainCategoriesEnums.map((category) => (
                <SelectItem key={category} value={category}>
                  {category}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="good-subcategory">{t("menu.goods.form.subcategory")}</Label>
          <Select value={subcategoryId} onValueChange={setSubcategoryId}>
            <SelectTrigger id="good-subcategory">
              <SelectValue placeholder={t("menu.goods.form.subcategoryPlaceholder")} />
            </SelectTrigger>
            <SelectContent>
              {subcategoryOptions.map((node) => (
                <SelectItem key={node.id} value={node.id}>
                  {node.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="good-tax">{t("menu.goods.form.taxCategory")}</Label>
          <Select
            value={taxCategory}
            onValueChange={(value) =>
              setTaxCategory(value as (typeof goodsTaxCategoriesEnums)[number])
            }
          >
            <SelectTrigger id="good-tax">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {goodsTaxCategoriesEnums.map((category) => (
                <SelectItem key={category} value={category}>
                  {category}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="good-price">{t("menu.goods.form.sellingPrice")}</Label>
          <Input
            id="good-price"
            type="number"
            min="0"
            step="0.01"
            value={sellingPrice}
            onChange={(event) => setSellingPrice(event.target.value)}
            required
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="good-prep">{t("menu.goods.form.preparationTime")}</Label>
          <Input
            id="good-prep"
            type="number"
            min="0"
            step="1"
            value={preparationTime}
            onChange={(event) => setPreparationTime(event.target.value)}
            required
          />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="good-description">{t("menu.goods.form.description")}</Label>
        <Textarea
          id="good-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <GoodImagesEditor
        inputId="good-images"
        drafts={imageDrafts}
        onChange={setImageDrafts}
      />
      <ChoiceGroupAssignmentPicker
        groups={choiceGroups}
        selectedIds={choiceGroupIds}
        onChange={setChoiceGroupIds}
      />
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={onMenu}
            onCheckedChange={(checked) => setOnMenu(checked === true)}
          />
          {t("menu.goods.form.onMenu")}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={addOn}
            onCheckedChange={(checked) => setAddOn(checked === true)}
          />
          {t("menu.goods.form.addOn")}
        </label>
      </div>
      {writeFailure ? <Alert>{resolveError(writeFailure)}</Alert> : null}
      <Button type="submit" disabled={createMutation.isPending || !subcategoryId}>
        {t("menu.goods.form.submit")}
      </Button>
    </form>
  );
}

export function GoodRow({
  good,
  businessId,
  choiceGroups,
  canMarkClear,
}: {
  good: ManagerBusinessGoodView;
  businessId: string;
  choiceGroups: ChoiceGroupView[];
  canMarkClear: boolean;
}) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const updateMutation = useUpdateBusinessGoodMutation(businessId);
  const markMutation = useMarkBusinessGoodUnavailableMutation(businessId);
  const clearMutation = useClearBusinessGoodUnavailableMutation(businessId);
  const deleteMutation = useDeleteBusinessGoodMutation(businessId);
  const reactivateMutation = useReactivateBusinessGoodMutation(businessId);
  const [price, setPrice] = useState(String(good.sellingPrice));
  const [choiceGroupIds, setChoiceGroupIds] = useState(
    () => good.choiceGroups.map((group) => group.id),
  );
  const [imageDrafts, setImageDrafts] = useState<DraftImage[]>(() =>
    draftsFromStored(good.images),
  );
  const [prevImages, setPrevImages] = useState(good.images);
  const [prevChoiceGroups, setPrevChoiceGroups] = useState(good.choiceGroups);
  // Reset local edits when the stored images/choice groups change,
  // adjusting state during render instead of syncing in an effect.
  if (good.images !== prevImages) {
    setPrevImages(good.images);
    setImageDrafts(draftsFromStored(good.images));
  }
  if (good.choiceGroups !== prevChoiceGroups) {
    setPrevChoiceGroups(good.choiceGroups);
    setChoiceGroupIds(good.choiceGroups.map((group) => group.id));
  }
  const isDeleted = good.deleted === true;
  const editable =
    !isDeleted &&
    good.taxCategory !== undefined &&
    good.preparationTime !== undefined;
  const availabilityBusy = markMutation.isPending || clearMutation.isPending;
  const deleteBlocker = goodsDeleteBlockerCopy(
    deleteMutation.error instanceof ServiceRequestError
      ? deleteMutation.error
      : null,
    t,
  );
  const failure =
    updateMutation.error instanceof ServiceRequestError
      ? updateMutation.error
      : markMutation.error instanceof ServiceRequestError
        ? markMutation.error
        : clearMutation.error instanceof ServiceRequestError
          ? clearMutation.error
          : reactivateMutation.error instanceof ServiceRequestError
            ? reactivateMutation.error
            : deleteMutation.error instanceof ServiceRequestError && !deleteBlocker
              ? deleteMutation.error
              : null;

  useEffect(() => {
    return () => revokeNewPreviews(imageDrafts);
  }, [imageDrafts]);

  const baseFields = () => ({
    businessGoodId: good.id,
    name: good.name,
    keyword: good.keyword,
    mainCategory: good.subcategory.mainCategory,
    subcategoryId: good.subcategory.id,
    taxCategory: good.taxCategory!,
    sellingPrice: Number(price),
    preparationTime: good.preparationTime!,
    onMenu: good.onMenu,
    addOn: good.addOn,
    choiceGroupIds,
    ...(good.description !== undefined
      ? { description: good.description }
      : {}),
  });

  const savePrice = () => {
    if (!editable) return;
    updateMutation.mutate(baseFields(), {
      onSuccess: (updated) => setPrice(String(updated.sellingPrice)),
    });
  };

  const saveImages = () => {
    if (!editable) return;
    const imageIds = imageDrafts
      .filter((draft): draft is Extract<DraftImage, { kind: "kept" }> => draft.kind === "kept")
      .map((draft) => draft.id);
    const imageFiles = imageDrafts
      .filter((draft): draft is Extract<DraftImage, { kind: "new" }> => draft.kind === "new")
      .map((draft) => draft.file);
    updateMutation.mutate(
      {
        ...baseFields(),
        imageIds,
        ...(imageFiles.length > 0 ? { imageFiles } : {}),
      },
      {
        onSuccess: (updated) => {
          revokeNewPreviews(imageDrafts);
          setPrice(String(updated.sellingPrice));
          setImageDrafts(draftsFromStored(updated.images));
        },
      },
    );
  };

  return (
    <li className="space-y-2 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{good.name}</span>
        <span className="text-muted-foreground">{good.subcategory.label}</span>
        <span className="text-xs text-muted-foreground">
          {t(availabilityLabelKey(good.availability))}
        </span>
        {good.addOn ? (
          <span className="text-xs text-muted-foreground">
            {t("menu.goods.addOnBadge")}
          </span>
        ) : null}
        {isDeleted ? (
          <span className="text-xs text-muted-foreground">
            {t("menu.goods.deletedBadge")}
          </span>
        ) : null}
      </div>
      {isDeleted ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={reactivateMutation.isPending}
          onClick={() => reactivateMutation.mutate(good.id)}
          aria-label={t("menu.goods.reactivateFor", { name: good.name })}
        >
          {t("menu.goods.reactivate")}
        </Button>
      ) : null}
      {!isDeleted && canMarkClear && good.availability === "Available" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={availabilityBusy}
          onClick={() => markMutation.mutate(good.id)}
          aria-label={t("menu.goods.mark86For", { name: good.name })}
        >
          {t("menu.goods.mark86")}
        </Button>
      ) : null}
      {!isDeleted &&
      canMarkClear &&
      good.availability === "Manually unavailable" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={availabilityBusy}
          onClick={() => clearMutation.mutate(good.id)}
          aria-label={t("menu.goods.clear86For", { name: good.name })}
        >
          {t("menu.goods.clear86")}
        </Button>
      ) : null}
      {!isDeleted ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={deleteMutation.isPending}
          onClick={() => deleteMutation.mutate(good.id)}
          aria-label={t("menu.goods.deleteFor", { name: good.name })}
        >
          {t("menu.goods.delete")}
        </Button>
      ) : null}
      {editable ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              min="0"
              step="0.01"
              className="w-28"
              value={price}
              aria-label={t("menu.goods.priceFor", { name: good.name })}
              onChange={(event) => setPrice(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              onClick={savePrice}
              disabled={updateMutation.isPending || price.trim() === ""}
              aria-label={t("menu.goods.savePriceFor", { name: good.name })}
            >
              {t("menu.goods.savePrice")}
            </Button>
          </div>
          <GoodImagesEditor
            inputId={`good-images-${good.id}`}
            drafts={imageDrafts}
            onChange={setImageDrafts}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={saveImages}
            disabled={updateMutation.isPending}
            aria-label={t("menu.goods.saveImagesFor", { name: good.name })}
          >
            {t("menu.goods.saveImages")}
          </Button>
          <ChoiceGroupAssignmentPicker
            groups={choiceGroups}
            selectedIds={choiceGroupIds}
            onChange={setChoiceGroupIds}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => updateMutation.mutate(baseFields())}
            disabled={updateMutation.isPending}
            aria-label={t("menu.choiceGroups.saveAssignmentFor", {
              name: good.name,
            })}
          >
            {t("menu.choiceGroups.saveAssignment")}
          </Button>
        </>
      ) : null}
      {deleteBlocker ? <Alert>{deleteBlocker}</Alert> : null}
      {failure ? <Alert>{resolveError(failure)}</Alert> : null}
    </li>
  );
}

export function GoodsList({
  goods,
  businessId,
  choiceGroups,
  canMarkClear,
}: {
  goods: ManagerBusinessGoodView[];
  businessId: string;
  choiceGroups: ChoiceGroupView[];
  canMarkClear: boolean;
}) {
  const { t } = useTranslation("business");
  if (goods.length === 0) {
    return (
      <div className="space-y-1 text-sm text-muted-foreground">
        <p className="font-medium text-foreground">{t("menu.goods.emptyTitle")}</p>
        <p>{t("menu.goods.emptyDescription")}</p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="space-y-1 text-sm text-muted-foreground">
        <p>{t("menu.goods.availabilityLegend")}</p>
        <p>{t("menu.goods.availabilityHint")}</p>
      </div>
      <ul className="space-y-2">
        {goods.map((good) => (
          <GoodRow
            key={good.id}
            good={good}
            businessId={businessId}
            choiceGroups={choiceGroups}
            canMarkClear={canMarkClear}
          />
        ))}
      </ul>
    </div>
  );
}

export function GoodsSection({
  businessId,
  choiceGroups,
  canMarkClear,
}: {
  businessId: string;
  choiceGroups: ChoiceGroupView[];
  canMarkClear: boolean;
}) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const [addOnOnly, setAddOnOnly] = useState(false);
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const treeQuery = useSubcategoryTreeQuery(businessId);
  const goodsQuery = useBusinessGoodsQuery(businessId, {
    addOn: addOnOnly ? true : undefined,
    includeDeleted: includeDeleted ? true : undefined,
  });

  return (
    <>
      <CreateGoodForm
        businessId={businessId}
        tree={treeQuery.data}
        choiceGroups={choiceGroups}
      />
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={addOnOnly}
            onCheckedChange={(checked) => setAddOnOnly(checked === true)}
          />
          {t("menu.goods.filterAddOns")}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={includeDeleted}
            onCheckedChange={(checked) =>
              setIncludeDeleted(checked === true)
            }
          />
          {t("menu.goods.includeDeleted")}
        </label>
      </div>
      {goodsQuery.error instanceof ServiceRequestError ? (
        <Alert>{resolveError(goodsQuery.error)}</Alert>
      ) : null}
      <GoodsList
        goods={goodsQuery.data ?? []}
        businessId={businessId}
        choiceGroups={choiceGroups}
        canMarkClear={canMarkClear}
      />
    </>
  );
}
