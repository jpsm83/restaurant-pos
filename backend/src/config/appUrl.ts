/**
 * Trusted app-base-URL resolution and absolute app page links.
 */
const BASE_ENV_KEYS = ["APP_BASE_URL", "PUBLIC_APP_URL", "FRONTEND_URL"] as const;

export function normalizeAppBaseUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  if (!url.hostname) {
    return null;
  }

  let pathname = url.pathname;
  if (pathname !== "/" && pathname.endsWith("/")) {
    pathname = pathname.slice(0, -1);
  }

  if (pathname === "" || pathname === "/") {
    return url.origin;
  }

  return `${url.origin}${pathname}`;
}

export function resolveAppBaseUrl(): string {
  if (process.env.NODE_ENV === "development") {
    return "http://localhost:5173";
  }

  for (const key of BASE_ENV_KEYS) {
    const raw = process.env[key]?.trim();
    if (!raw) continue;
    const base = normalizeAppBaseUrl(raw);
    if (base) return base;
  }

  throw new Error(
    "App URL: no trusted app base URL. Set APP_BASE_URL (or PUBLIC_APP_URL, FRONTEND_URL).",
  );
}

export function buildAppPageUrl(pathSegment: string): string {
  const base = resolveAppBaseUrl();
  const baseForResolve = base.endsWith("/") ? base : `${base}/`;
  return new URL(pathSegment, baseForResolve).href;
}
