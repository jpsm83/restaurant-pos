/**
 * Subcategory tree helpers, AddNodeForm, and SubcategoryNodeRow for the Menu surface.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import type { SellableMainCategory } from "restaurant-pos-packages/enums";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useCreateSubcategoryMutation,
  useDeleteSubcategoryMutation,
  useRenameSubcategoryMutation,
  type SubcategoryTree,
  type SubcategoryTreeNode,
} from "@/services/subcategories/subcategoriesService";
import { ServiceRequestError } from "@/services/serviceErrors";

export function flattenNodes(nodes: SubcategoryTreeNode[]): SubcategoryTreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenNodes(node.children)]);
}

export function nodesForCategory(
  tree: SubcategoryTree | undefined,
  mainCategory: SellableMainCategory,
): SubcategoryTreeNode[] {
  const category = tree?.categories.find(
    (entry) => entry.mainCategory === mainCategory,
  );
  return category ? flattenNodes(category.nodes) : [];
}

export function AddNodeForm({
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

export function SubcategoryNodeRow({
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
