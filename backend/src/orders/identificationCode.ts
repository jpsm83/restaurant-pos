/**
 * The server-issued batch identification code.
 *
 * Format `YYMMDD<weekday><4-digit random>` — two-digit year, month, day, a
 * lowercase three-letter weekday, then a four-digit random component that
 * resets each new working day (for example `261213thu4361`). The random source
 * is injectable so the collision-redraw loop is deterministic in tests.
 */

export type RandomSource = () => number;

const WEEKDAY_LABELS = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;

export const IDENTIFICATION_CODE_PATTERN = /^\d{6}[a-z]{3}\d{4}$/;

export const generateIdentificationCode = (
  now: Date,
  random: RandomSource = Math.random,
): string => {
  const year = String(now.getFullYear()).slice(-2);
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const weekday = WEEKDAY_LABELS[now.getDay()];
  const randomPart = String(Math.floor(random() * 10000)).padStart(4, "0");
  return `${year}${month}${day}${weekday}${randomPart}`;
};
