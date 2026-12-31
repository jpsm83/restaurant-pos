import type { ClientSession } from "mongoose";

/** Attach a transaction session to a Mongoose query when one was supplied. */
export const withSession = <T extends { session(session: ClientSession): T }>(
  query: T,
  session?: ClientSession | null,
): T => (session ? query.session(session) : query);
