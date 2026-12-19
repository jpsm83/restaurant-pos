/**
 * Id extraction for entity references that arrive either as a bare id
 * string (write responses) or as a populated object carrying `_id`/`id`
 * (read responses). Shared by the orders and promotions services.
 */
export interface EntityRef {
  _id?: string;
  id?: string;
}

export function idFromRef(ref: string | EntityRef): string {
  return typeof ref === "string" ? ref : (ref._id ?? ref.id ?? "");
}
