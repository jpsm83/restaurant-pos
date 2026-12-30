/**
 * Whether a keyed attempt's outcome is still unknown (ADR-0020 §5).
 *
 * Transport drops have no HTTP status; timeouts and server failures (including
 * an internal 500) may have committed before the reply was lost. Client and
 * server share this predicate so both keep the attempt open on those failures.
 */
export function isOpenAttemptFailure(status: number | undefined): boolean {
  return status === undefined || status === 408 || status >= 500;
}
