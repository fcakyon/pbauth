export const DEFAULT_OAUTH_ROUTE_PREFIX = "/oauth";

export function normalizePrefix(raw?: string): string {
  const trimmed = (raw ?? DEFAULT_OAUTH_ROUTE_PREFIX).trim();
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "");
}
