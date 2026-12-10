import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import { Plus, ShieldAlert, UtensilsCrossed } from "lucide-react";
import {
  goodsTaxCategoriesEnums,
  sellableMainCategoriesEnums,
  type SellableMainCategory,
} from "restaurant-pos-packages/enums";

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
import { Textarea } from "@/components/ui/textarea";
import { useErrorMessage, type ErrorFailure } from "@/i18n/errorCopy";
import {
  useBusinessGoodsQuery,
  useCreateBusinessGoodMutation,
  useUpdateBusinessGoodMutation,
  type ManagerBusinessGoodView,
} from "@/services/goods/goodsService";
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
} from "@/services/employees/employeesService";
import { ServiceRequestError } from "@/services/serviceErrors";
import {
  useCreateSubcategoryMutation,
  useDeleteSubcategoryMutation,
  useRenameSubcategoryMutation,
  useSubcategoryTreeQuery,
  type SubcategoryTree,
  type SubcategoryTreeNode,
} from "@/services/subcategories/subcategoriesService";

function isForbiddenFailure(failure: ErrorFailure | null): boolean {
  return failure?.status === 403 || failure?.code.endsWith(".forbidden") === true;
}

function flattenNodes(nodes: SubcategoryTreeNode[]): SubcategoryTreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenNodes(node.children)]);
}

function nodesForCategory(
  tree: SubcategoryTree | undefined,
  mainCategory: SellableMainCategory,
): SubcategoryTreeNode[] {
  const category = tree?.categories.find(
    (entry) => entry.mainCategory === mainCategory,
  );
  return category ? flattenNodes(category.nodes) : [];
}

function AddNodeForm({
  mainCategory,
  parentId,
  parentLabel,
  onSubmit,
  isPending,
}: {
  mainCategory: SellableMainCategory;
  parentId?: string;
  parentLabel?: string;
  onSubmit: (label: string) => void;
  isPending: boolean;
}) {
  const { t } = useTranslation("business");
  const [label, setLabel] = useState("");
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
      >
        <Plus className="size-4" aria-hidden />
        {parentLabel
          ? t("menu.addUnder", { parent: parentLabel })
          : t("menu.add")}
      </Button>
    );
  }

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const next = label.trim();
        if (!next) return;
        onSubmit(next);
        setLabel("");
        setOpen(false);
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`add-${mainCategory}-${parentId ?? "root"}`}>
          {t("menu.label")}
        </Label>
        <Input
          id={`add-${mainCategory}-${parentId ?? "root"}`}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          required
        />
      </div>
      <Button type="submit" size="sm" disabled={isPending || !label.trim()}>
        {t("menu.add")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen(false)}
      >
        {t("menu.cancel")}
      </Button>
    </form>
  );
}

function SubcategoryNodeRow({
  node,
  businessId,
}: {
  node: SubcategoryTreeNode;
  businessId: string;
}) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(node.label);
  const createMutation = useCreateSubcategoryMutation(businessId);
  const renameMutation = useRenameSubcategoryMutation(businessId);
  const deleteMutation = useDeleteSubcategoryMutation(businessId);
  const writeFailure =
    createMutation.error instanceof ServiceRequestError
      ? createMutation.error
      : renameMutation.error instanceof ServiceRequestError
        ? renameMutation.error
        : deleteMutation.error instanceof ServiceRequestError
          ? deleteMutation.error
          : null;

  return (
    <li className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {renaming && !node.seeded ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const next = draft.trim();
              if (!next) return;
              renameMutation.mutate(
                { subcategoryId: node.id, label: next },
                { onSuccess: () => setRenaming(false) },
              );
            }}
          >
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              aria-label={t("menu.label")}
            />
            <Button type="submit" size="sm" disabled={renameMutation.isPending}>
              {t("menu.saveRename")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setDraft(node.label);
                setRenaming(false);
              }}
            >
              {t("menu.cancel")}
            </Button>
          </form>
        ) : (
          <>
            <span className="font-medium">{node.label}</span>
            {node.seeded ? (
              <span className="text-xs text-muted-foreground">
                {t("menu.seeded")}
              </span>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setRenaming(true)}
                >
                  {t("menu.rename")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => deleteMutation.mutate(node.id)}
                  disabled={deleteMutation.isPending}
                >
                  {t("menu.delete")}
                </Button>
              </>
            )}
          </>
        )}
      </div>
      {writeFailure ? <Alert>{resolveError(writeFailure)}</Alert> : null}
      <div className="pl-4">
        <AddNodeForm
          mainCategory={node.mainCategory}
          parentId={node.id}
          parentLabel={node.label}
          isPending={createMutation.isPending}
          onSubmit={(label) =>
            createMutation.mutate({
              label,
              mainCategory: node.mainCategory,
              parentId: node.id,
            })
          }
        />
        {node.children.length > 0 ? (
          <ul className="mt-2 space-y-2 border-l border-border pl-4">
            {node.children.map((child) => (
              <SubcategoryNodeRow
                key={child.id}
                node={child}
                businessId={businessId}
              />
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

function CreateGoodForm({
  businessId,
  tree,
}: {
  businessId: string;
  tree: SubcategoryTree | undefined;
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

  const subcategoryOptions = useMemo(
    () => nodesForCategory(tree, mainCategory),
    [tree, mainCategory],
  );

  const writeFailure =
    createMutation.error instanceof ServiceRequestError
      ? createMutation.error
      : null;

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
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
            description: description.trim() === "" ? undefined : description,
          },
          {
            onSuccess: () => {
              setName("");
              setKeyword("");
              setSellingPrice("");
              setPreparationTime("");
              setDescription("");
              setAddOn(false);
              setOnMenu(true);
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

function GoodRow({ good, businessId }: { good: ManagerBusinessGoodView; businessId: string }) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const updateMutation = useUpdateBusinessGoodMutation(businessId);
  const [price, setPrice] = useState(String(good.sellingPrice));
  const editable =
    good.taxCategory !== undefined && good.preparationTime !== undefined;
  const failure =
    updateMutation.error instanceof ServiceRequestError
      ? updateMutation.error
      : null;

  const save = () => {
    if (!editable) return;
    updateMutation.mutate({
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
      ...(good.description !== undefined
        ? { description: good.description }
        : {}),
    },
    {
      onSuccess: (updated) => setPrice(String(updated.sellingPrice)),
    });
  };

  return (
    <li className="space-y-1 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-medium">{good.name}</span>
        <span className="text-muted-foreground">{good.subcategory.label}</span>
        {good.addOn ? (
          <span className="text-xs text-muted-foreground">
            {t("menu.goods.addOnBadge")}
          </span>
        ) : null}
      </div>
      {editable ? (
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
            onClick={save}
            disabled={updateMutation.isPending || price.trim() === ""}
            aria-label={t("menu.goods.savePriceFor", { name: good.name })}
          >
            {t("menu.goods.savePrice")}
          </Button>
        </div>
      ) : null}
      {failure ? <Alert>{resolveError(failure)}</Alert> : null}
    </li>
  );
}

function GoodsList({
  goods,
  businessId,
}: {
  goods: ManagerBusinessGoodView[];
  businessId: string;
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
    <ul className="space-y-2">
      {goods.map((good) => (
        <GoodRow key={good.id} good={good} businessId={businessId} />
      ))}
    </ul>
  );
}

/**
 * Venue Menu page (`/business/:businessId/menu`).
 *
 * The access snapshot gates the page; managers author the subcategory tree
 * and create simple business goods.
 */
export default function BusinessMenuPage() {
  const { t } = useTranslation("business");
  const { businessId } = useParams<{ businessId: string }>();
  const resolveError = useErrorMessage();
  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const access = accessQuery.data;
  const canManage =
    canManageVenue(access) || canAdministerVenue(access);
  const treeQuery = useSubcategoryTreeQuery(businessId, { enabled: canManage });
  const [addOnOnly, setAddOnOnly] = useState(false);
  const goodsQuery = useBusinessGoodsQuery(businessId, {
    enabled: canManage,
    addOn: addOnOnly ? true : undefined,
  });
  const createMutation = useCreateSubcategoryMutation(businessId ?? "");

  const accessFailure =
    accessQuery.error instanceof ServiceRequestError
      ? accessQuery.error
      : null;
  const treeFailure =
    treeQuery.error instanceof ServiceRequestError ? treeQuery.error : null;

  if (accessQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("menu.states.loading")}</span>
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
          {t("menu.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldAlert className="size-4" aria-hidden />
              {t("menu.states.accessDeniedTitle")}
            </CardTitle>
            <CardDescription>
              {t("menu.states.accessDeniedDescription")}
            </CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  if (treeQuery.isLoading) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6" aria-busy="true">
        <span className="sr-only">{t("menu.states.loading")}</span>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-40 w-full max-w-4xl" />
      </main>
    );
  }

  if (treeFailure) {
    return (
      <main className="min-h-0 flex-1 space-y-4 p-6">
        <h1 className="text-xl font-semibold text-foreground">
          {t("menu.title")}
        </h1>
        <Card className="w-full max-w-2xl">
          <CardHeader>
            <CardTitle>{t("menu.states.errorTitle")}</CardTitle>
            <CardDescription>{t("menu.states.errorDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Alert>{resolveError(treeFailure)}</Alert>
            <Button type="button" onClick={() => void treeQuery.refetch()}>
              {t("menu.states.retry")}
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  const categories = treeQuery.data?.categories ?? [];

  return (
    <main className="min-h-0 flex-1 space-y-6 p-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          {t("menu.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("menu.description")}</p>
      </div>

      {categories.map((category) => (
        <Card key={category.mainCategory} className="w-full max-w-4xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <UtensilsCrossed className="size-4" aria-hidden />
              {category.mainCategory}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {businessId ? (
              <AddNodeForm
                mainCategory={category.mainCategory}
                isPending={createMutation.isPending}
                onSubmit={(label) =>
                  createMutation.mutate({
                    label,
                    mainCategory: category.mainCategory,
                  })
                }
              />
            ) : null}
            {createMutation.error instanceof ServiceRequestError ? (
              <Alert>{resolveError(createMutation.error)}</Alert>
            ) : null}
            <ul className="space-y-3">
              {category.nodes.map((node) => (
                <SubcategoryNodeRow
                  key={node.id}
                  node={node}
                  businessId={businessId ?? ""}
                />
              ))}
            </ul>
          </CardContent>
        </Card>
      ))}

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">{t("menu.goods.title")}</CardTitle>
          <CardDescription>{t("menu.goods.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {businessId ? (
            <CreateGoodForm businessId={businessId} tree={treeQuery.data} />
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={addOnOnly}
              onCheckedChange={(checked) => setAddOnOnly(checked === true)}
            />
            {t("menu.goods.filterAddOns")}
          </label>
          {goodsQuery.error instanceof ServiceRequestError ? (
            <Alert>{resolveError(goodsQuery.error)}</Alert>
          ) : null}
          {businessId ? (
            <GoodsList goods={goodsQuery.data ?? []} businessId={businessId} />
          ) : null}
        </CardContent>
      </Card>
    </main>
  );
}
