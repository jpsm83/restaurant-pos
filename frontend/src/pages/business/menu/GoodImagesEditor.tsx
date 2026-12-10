/**
 * DraftImage type, draft helpers, and GoodImagesEditor component.
 */
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import type { BusinessGoodImageView } from "restaurant-pos-packages/interfaces/IBusinessGood";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const MAX_GOOD_IMAGES = 3;

export type DraftImage =
  | { kind: "kept"; id: string; url: string }
  | { kind: "new"; key: string; file: File; previewUrl: string };

export function draftsFromStored(images: BusinessGoodImageView[] | undefined): DraftImage[] {
  return (images ?? []).map((image) => ({
    kind: "kept" as const,
    id: image.id,
    url: image.url,
  }));
}

export function revokeNewPreviews(drafts: DraftImage[]): void {
  for (const draft of drafts) {
    if (draft.kind === "new") URL.revokeObjectURL(draft.previewUrl);
  }
}

export function moveDraft(drafts: DraftImage[], index: number, delta: number): DraftImage[] {
  const target = index + delta;
  if (target < 0 || target >= drafts.length) return drafts;
  const next = [...drafts];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

export function GoodImagesEditor({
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
