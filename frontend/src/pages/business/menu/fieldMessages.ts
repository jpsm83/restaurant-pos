/**
 * Shared field-error message helpers for the Menu surface.
 */
import { ServiceRequestError } from "@/services/serviceErrors";

export function fieldMessages(
  failure: ServiceRequestError | null,
  field: string,
): string[] {
  if (!failure) return [];
  return failure.fieldErrors
    .filter((error) => error.field === field)
    .map((error) => error.message.trim())
    .filter(Boolean);
}

/** Authored good names from a delete-in-use conflict's structured errors. */
export function goodsNamedInDeleteConflict(
  failure: ServiceRequestError | null,
): string | null {
  if (failure?.code !== "choiceGroupsDelete.conflict") return null;
  const names = fieldMessages(failure, "goods");
  return names.length > 0 ? names.join(", ") : null;
}

export function goodsDeleteBlockerCopy(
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
