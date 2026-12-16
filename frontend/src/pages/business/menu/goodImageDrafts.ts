/**
 * Draft image state for the good form: kept stored images plus newly
 * picked files, with preview handling and reordering.
 */
import type { BusinessGoodImageView } from "restaurant-pos-packages/interfaces/IBusinessGood";

export const MAX_GOOD_IMAGES = 3;

export type DraftImage =
  | { kind: "kept"; id: string; url: string }
  | { kind: "new"; key: string; file: File; previewUrl: string };

export function draftsFromStored(
  images: BusinessGoodImageView[] | undefined,
): DraftImage[] {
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

export function moveDraft(
  drafts: DraftImage[],
  index: number,
  delta: number,
): DraftImage[] {
  const target = index + delta;
  if (target < 0 || target >= drafts.length) return drafts;
  const next = [...drafts];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}
