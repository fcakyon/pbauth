import { toProviderId } from "./providers";
import type { RememberedLogin } from "./types";

export const DEFAULT_REMEMBER_KEY = "pbauth.lastLogin";

// Reading web storage throws in sandboxed frames and when the browser blocks site data, and the hint is optional,
// so every access falls back to "nothing remembered".

/** defaultStorage returns `localStorage`, or null where it is missing or blocked. */
export function defaultStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** readRemembered returns the saved hint when it is well formed, so a hand-edited value never breaks the card. */
export function readRemembered(storage: Storage | null, key: string): RememberedLogin | null {
  try {
    const value: unknown = JSON.parse(storage?.getItem(key) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { email, provider } = value as Record<string, unknown>;
    const id = provider === "email" ? "email" : typeof provider === "string" ? toProviderId(provider) : undefined;
    return typeof email === "string" && email && id ? { email, provider: id } : null;
  } catch {
    return null;
  }
}

/** saveRemembered stores only the email and provider, or removes the hint when given null. */
export function saveRemembered(storage: Storage | null, key: string, profile: RememberedLogin | null): void {
  try {
    if (profile?.email) storage?.setItem(key, JSON.stringify({ email: profile.email, provider: profile.provider }));
    else storage?.removeItem(key);
  } catch {
    // Blocked storage only costs the 1-click button on the next visit.
  }
}
