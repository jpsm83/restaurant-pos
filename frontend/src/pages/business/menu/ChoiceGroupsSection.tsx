/**
 * ChoiceGroupAssignmentPicker and ChoiceGroupsSection for the Menu surface.
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";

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
import { Textarea } from "@/components/ui/textarea";
import { useErrorMessage } from "@/i18n/errorCopy";
import {
  useChoiceGroupsQuery,
  useCreateChoiceGroupMutation,
  useDeleteChoiceGroupMutation,
  useUpdateChoiceGroupMutation,
  type ChoiceGroupView,
} from "@/services/goods/choiceGroupsService";
import { ServiceRequestError } from "@/services/serviceErrors";

import { goodsNamedInDeleteConflict } from "./fieldMessages";

export function ChoiceGroupAssignmentPicker({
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

export function ChoiceGroupsSection({ businessId }: { businessId: string }) {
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
