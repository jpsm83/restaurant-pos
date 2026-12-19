/**
 * Whether the signed-in user is the tab's responsible employee — the one
 * actor who may close the tab or pull orders into it. Shared by the pay
 * screen and the transfer panel so both read the identity the same way;
 * the server repeats the check on every act.
 */
export function isTabResponsible(
  currentUserId: string | undefined,
  responsibleUserId: string | undefined,
): boolean {
  return (
    currentUserId !== undefined &&
    responsibleUserId !== undefined &&
    responsibleUserId !== "" &&
    currentUserId === responsibleUserId
  );
}
