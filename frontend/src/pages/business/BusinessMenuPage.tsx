import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useParams } from "react-router-dom";
import {
  ArrowDown,
  ArrowUp,
  Plus,
  ShieldAlert,
  Trash2,
  UtensilsCrossed,
} from "lucide-react";
import {
  goodsTaxCategoriesEnums,
  sellableMainCategoriesEnums,
  type AvailabilityState,
  type SellableMainCategory,
} from "restaurant-pos-packages/enums";
import type { BusinessGoodImageView } from "restaurant-pos-packages/interfaces/IBusinessGood";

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
  useChoiceGroupsQuery,
  useCreateChoiceGroupMutation,
  useDeleteChoiceGroupMutation,
  useUpdateChoiceGroupMutation,
  type ChoiceGroupView,
} from "@/services/goods/choiceGroupsService";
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
import {
  canAdministerVenue,
  canManageVenue,
  useBusinessAccessSnapshotQuery,
  type BusinessAccessSnapshot,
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

const MAX_GOOD_IMAGES = 3;

/** Authored good names from a delete-in-use conflict's structured errors. */
function goodsNamedInDeleteConflict(
  failure: ServiceRequestError | null,
): string | null {
  if (failure?.code !== "choiceGroupsDelete.conflict") return null;
  const names = failure.fieldErrors
    .filter((error) => error.field === "goods")
    .map((error) => error.message.trim())
    .filter(Boolean);
  return names.length > 0 ? names.join(", ") : null;
}

function fieldMessages(
  failure: ServiceRequestError | null,
  field: string,
): string[] {
  if (!failure) return [];
  return failure.fieldErrors
    .filter((error) => error.field === field)
    .map((error) => error.message.trim())
    .filter(Boolean);
}

function goodsDeleteBlockerCopy(
  failure: ServiceRequestError | null,
  t: (key: string, values?: Record<string, string>) => string,
): string | null {
  if (failure?.code !== "goodsDelete.conflict") return null;
  if (fieldMessages(failure, "openOrder").length > 0) {
    return t("menu.goods.deleteBlockedOpenOrder");
  }
  const setMenus = fieldMessages(failure, "setMenu");
  if (setMenus.length > 0) {
    return t("menu.goods.deleteBlockedSetMenu", {
      names: setMenus.join(", "),
    });
  }
  return null;
}

function ChoiceGroupAssignmentPicker({
  groups,
  selectedIds,
  onChange,
}: {
  groups: ChoiceGroupView[];
  selectedIds: string[];
  onChange: (next: string[]) => void;
}) {
  const { t } = useTranslation("business");

  if (groups.length === 0) {
    return null;
  }

  const toggle = (id: string, checked: boolean) => {
    if (checked) {
      onChange([...selectedIds, id]);
      return;
    }
    onChange(selectedIds.filter((entry) => entry !== id));
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= selectedIds.length) return;
    const next = [...selectedIds];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    onChange(next);
  };

  const byId = new Map(groups.map((group) => [group.id, group]));

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{t("menu.choiceGroups.assign")}</p>
      <p className="text-xs text-muted-foreground">
        {t("menu.choiceGroups.assignHint")}
      </p>
      <ul className="space-y-2">
        {groups.map((group) => (
          <li key={group.id}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selectedIds.includes(group.id)}
                onCheckedChange={(checked) =>
                  toggle(group.id, checked === true)
                }
              />
              <span>
                {group.name}{" "}
                <span className="text-muted-foreground">
                  (
                  {group.required
                    ? t("menu.choiceGroups.required")
                    : t("menu.choiceGroups.optional")}
                  )
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {selectedIds.length > 1 ? (
        <ol className="space-y-1">
          {selectedIds.map((id, index) => {
            const group = byId.get(id);
            if (!group) return null;
            return (
              <li key={id} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">{group.name}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("menu.choiceGroups.moveUp", { name: group.name })}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp className="size-4" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("menu.choiceGroups.moveDown", {
                    name: group.name,
                  })}
                  disabled={index === selectedIds.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown className="size-4" aria-hidden />
                </Button>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

function ChoiceGroupsSection({ businessId }: { businessId: string }) {
  const { t } = useTranslation("business");
  const resolveError = useErrorMessage();
  const groupsQuery = useChoiceGroupsQuery(businessId);
  const createMutation = useCreateChoiceGroupMutation(businessId);
  const updateMutation = useUpdateChoiceGroupMutation(businessId);
  const deleteMutation = useDeleteChoiceGroupMutation(businessId);
  const [name, setName] = useState("");
  const [required, setRequired] = useState(true);
  const [choicesText, setChoicesText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editRequired, setEditRequired] = useState(true);
  const [editChoicesText, setEditChoicesText] = useState("");

  const writeFailure =
    createMutation.error instanceof ServiceRequestError
      ? createMutation.error
      : updateMutation.error instanceof ServiceRequestError
        ? updateMutation.error
        : deleteMutation.error instanceof ServiceRequestError
          ? deleteMutation.error
          : null;
  const deleteInUseNames = goodsNamedInDeleteConflict(writeFailure);

  const startEdit = (group: ChoiceGroupView) => {
    setEditingId(group.id);
    setEditName(group.name);
    setEditRequired(group.required);
    setEditChoicesText(group.choices.map((choice) => choice.label).join("\n"));
  };

  return (
    <Card className="w-full max-w-4xl">
      <CardHeader>
        <CardTitle className="text-base">{t("menu.choiceGroups.title")}</CardTitle>
        <CardDescription>{t("menu.choiceGroups.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            const choices = choicesText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
              .map((label) => ({ label }));
            createMutation.mutate(
              { name, required, choices },
              {
                onSuccess: () => {
                  setName("");
                  setChoicesText("");
                  setRequired(true);
                },
              },
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="choice-group-name">
                {t("menu.choiceGroups.name")}
              </Label>
              <Input
                id="choice-group-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <label className="flex items-end gap-2 pb-2 text-sm">
              <Checkbox
                checked={required}
                onCheckedChange={(checked) => setRequired(checked === true)}
              />
              {t("menu.choiceGroups.required")}
            </label>
          </div>
          <div className="space-y-1">
            <Label htmlFor="choice-group-choices">
              {t("menu.choiceGroups.choices")}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t("menu.choiceGroups.choicesHint")}
            </p>
            <Textarea
              id="choice-group-choices"
              value={choicesText}
              onChange={(event) => setChoicesText(event.target.value)}
              required
            />
          </div>
          <Button type="submit" disabled={createMutation.isPending}>
            {t("menu.choiceGroups.submit")}
          </Button>
        </form>

        {groupsQuery.data && groupsQuery.data.length > 0 ? (
          <ul className="space-y-2">
            {groupsQuery.data.map((group) => (
              <li key={group.id} className="space-y-2 text-sm">
                {editingId === group.id ? (
                  <form
                    className="space-y-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const choices = editChoicesText
                        .split("\n")
                        .map((line) => line.trim())
                        .filter(Boolean)
                        .map((label) => ({ label }));
                      updateMutation.mutate(
                        {
                          choiceGroupId: group.id,
                          name: editName,
                          required: editRequired,
                          choices,
                        },
                        { onSuccess: () => setEditingId(null) },
                      );
                    }}
                  >
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input
                        value={editName}
                        onChange={(event) => setEditName(event.target.value)}
                        aria-label={t("menu.choiceGroups.name")}
                        required
                      />
                      <label className="flex items-center gap-2">
                        <Checkbox
                          checked={editRequired}
                          onCheckedChange={(checked) =>
                            setEditRequired(checked === true)
                          }
                        />
                        {t("menu.choiceGroups.required")}
                      </label>
                    </div>
                    <Textarea
                      value={editChoicesText}
                      onChange={(event) =>
                        setEditChoicesText(event.target.value)
                      }
                      aria-label={t("menu.choiceGroups.choices")}
                      required
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="submit"
                        size="sm"
                        disabled={updateMutation.isPending}
                      >
                        {t("menu.choiceGroups.saveEdit")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setEditingId(null)}
                      >
                        {t("menu.cancel")}
                      </Button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <span className="font-medium">{group.name}</span>{" "}
                      <span className="text-muted-foreground">
                        (
                        {group.required
                          ? t("menu.choiceGroups.required")
                          : t("menu.choiceGroups.optional")}
                        )
                        {" — "}
                        {group.choices.map((choice) => choice.label).join(", ")}
                      </span>
                    </span>
                    <div className="flex gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => startEdit(group)}
                      >
                        {t("menu.choiceGroups.edit")}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={t("menu.choiceGroups.delete", {
                          name: group.name,
                        })}
                        disabled={deleteMutation.isPending}
                        onClick={() => deleteMutation.mutate(group.id)}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-1 text-sm text-muted-foreground">
            <p className="font-medium text-foreground">
              {t("menu.choiceGroups.emptyTitle")}
            </p>
            <p>{t("menu.choiceGroups.emptyDescription")}</p>
          </div>
        )}

        {writeFailure ? (
          <Alert>
            {deleteInUseNames
              ? t("menu.choiceGroups.deleteInUse", { names: deleteInUseNames })
              : resolveError(writeFailure)}
          </Alert>
        ) : null}
      </CardContent>
    </Card>
  );
}

type DraftImage =
  | { kind: "kept"; id: string; url: string }
  | { kind: "new"; key: string; file: File; previewUrl: string };

function isForbiddenFailure(failure: ErrorFailure | null): boolean {
  return failure?.status === 403 || failure?.code.endsWith(".forbidden") === true;
}

function draftsFromStored(images: BusinessGoodImageView[] | undefined): DraftImage[] {
  return (images ?? []).map((image) => ({
    kind: "kept" as const,
    id: image.id,
    url: image.url,
  }));
}

function revokeNewPreviews(drafts: DraftImage[]): void {
  for (const draft of drafts) {
    if (draft.kind === "new") URL.revokeObjectURL(draft.previewUrl);
  }
}

function moveDraft(drafts: DraftImage[], index: number, delta: number): DraftImage[] {
  const target = index + delta;
  if (target < 0 || target >= drafts.length) return drafts;
  const next = [...drafts];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

function GoodImagesEditor({
  drafts,
  onChange,
  inputId,
}: {
  drafts: DraftImage[];
  onChange: (next: DraftImage[]) => void;
  inputId: string;
}) {
  const { t } = useTranslation("business");
  const remaining = MAX_GOOD_IMAGES - drafts.length;

  return (
    <div className="space-y-2">
      <Label htmlFor={inputId}>{t("menu.goods.form.images")}</Label>
      <p className="text-xs text-muted-foreground">
        {t("menu.goods.form.imagesHint", { max: MAX_GOOD_IMAGES })}
      </p>
      {drafts.length > 0 ? (
        <ul className="space-y-2">
          {drafts.map((draft, index) => {
            const src = draft.kind === "kept" ? draft.url : draft.previewUrl;
            const key = draft.kind === "kept" ? draft.id : draft.key;
            return (
              <li
                key={key}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2"
              >
                <img
                  src={src}
                  alt={t("menu.goods.form.imageAlt", { position: index + 1 })}
                  className="size-14 rounded object-cover"
                  referrerPolicy="no-referrer"
                />
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={index === 0}
                    aria-label={t("menu.goods.form.moveImageUp", {
                      position: index + 1,
                    })}
                    onClick={() => onChange(moveDraft(drafts, index, -1))}
                  >
                    <ArrowUp className="size-4" aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={index === drafts.length - 1}
                    aria-label={t("menu.goods.form.moveImageDown", {
                      position: index + 1,
                    })}
                    onClick={() => onChange(moveDraft(drafts, index, 1))}
                  >
                    <ArrowDown className="size-4" aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={t("menu.goods.form.removeImage", {
                      position: index + 1,
                    })}
                    onClick={() => {
                      const removed = drafts[index]!;
                      if (removed.kind === "new") {
                        URL.revokeObjectURL(removed.previewUrl);
                      }
                      onChange(drafts.filter((_, i) => i !== index));
                    }}
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {remaining > 0 ? (
        <Input
          id={inputId}
          type="file"
          accept="image/*"
          multiple
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            if (files.length === 0) return;
            const room = MAX_GOOD_IMAGES - drafts.length;
            const accepted = files.slice(0, room).map((file) => ({
              kind: "new" as const,
              key: `${file.name}-${file.size}-${file.lastModified}-${Math.random()}`,
              file,
              previewUrl: URL.createObjectURL(file),
            }));
            onChange([...drafts, ...accepted]);
          }}
        />
      ) : null}
    </div>
  );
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

function canMarkClearManualUnavailability(
  access: BusinessAccessSnapshot | null | undefined,
): boolean {
  return (
    access?.capabilities.includes("markClearManualUnavailability") === true
  );
}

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

function GoodRow({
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
    setImageDrafts(draftsFromStored(good.images));
  }, [good.images]);

  useEffect(() => {
    setChoiceGroupIds(good.choiceGroups.map((group) => group.id));
  }, [good.choiceGroups]);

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

function GoodsList({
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

/**
 * Venue Menu page (`/business/:businessId/menu`).
 *
 * The access snapshot gates the page; managers author the subcategory tree,
 * choice groups, and simple business goods.
 */
export default function BusinessMenuPage() {
  const { t } = useTranslation("business");
  const { businessId } = useParams<{ businessId: string }>();
  const resolveError = useErrorMessage();
  const accessQuery = useBusinessAccessSnapshotQuery(businessId);
  const access = accessQuery.data;
  const canManage =
    canManageVenue(access) || canAdministerVenue(access);
  const canMarkClear = canMarkClearManualUnavailability(access);
  const treeQuery = useSubcategoryTreeQuery(businessId, { enabled: canManage });
  const choiceGroupsQuery = useChoiceGroupsQuery(businessId, {
    enabled: canManage,
  });
  const [addOnOnly, setAddOnOnly] = useState(false);
  const [includeDeleted, setIncludeDeleted] = useState(false);
  const goodsQuery = useBusinessGoodsQuery(businessId, {
    enabled: canManage,
    addOn: addOnOnly ? true : undefined,
    includeDeleted: includeDeleted ? true : undefined,
  });
  const createMutation = useCreateSubcategoryMutation(businessId ?? "");
  const choiceGroups = choiceGroupsQuery.data ?? [];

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

      {businessId ? <ChoiceGroupsSection businessId={businessId} /> : null}

      <Card className="w-full max-w-4xl">
        <CardHeader>
          <CardTitle className="text-base">{t("menu.goods.title")}</CardTitle>
          <CardDescription>{t("menu.goods.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {businessId ? (
            <CreateGoodForm
              businessId={businessId}
              tree={treeQuery.data}
              choiceGroups={choiceGroups}
            />
          ) : null}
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
          {businessId ? (
            <GoodsList
              goods={goodsQuery.data ?? []}
              businessId={businessId}
              choiceGroups={choiceGroups}
              canMarkClear={canMarkClear}
            />
          ) : null}
        </CardContent>
      </Card>
    </main>
  );
}
