import { ClientResponseError } from "pocketbase";
import { formatMessage } from "./i18n/format";
import type { PBAuthMessages } from "./i18n/types";
import { PROVIDER_META } from "./providers";
import type { RedirectResult } from "./types";

type PBFieldError = {
  code?: string;
  message?: unknown;
  params?: Record<string, unknown>;
};

/** fieldCode returns the validation code PocketBase reported for one field, such as "validation_not_unique". */
export const fieldCode = (error: unknown, field: string): string | undefined =>
  error instanceof ClientResponseError
    ? ((error.response?.data as Record<string, { code?: string }> | undefined)?.[field]?.code ?? undefined)
    : undefined;

function extractMinParam(error: ClientResponseError, field: string): number | undefined {
  const data = error.response?.data as Record<string, PBFieldError> | undefined;
  const rawMin = data?.[field]?.params?.min;
  return typeof rawMin === "number" && rawMin > 0 ? rawMin : undefined;
}

/**
 * errorMessage reads the most specific message a PocketBase or plain error carries,
 * mapping known validation codes and HTTP errors through `messages` when provided.
 */
export function errorMessage(error: unknown, messages?: PBAuthMessages, minPasswordLength = 8): string {
  if (error instanceof ClientResponseError) {
    const data = (error.response?.data ?? {}) as Record<string, PBFieldError>;
    const fields = Object.values(data);
    const field = fields.find((value) => typeof value?.message === "string");
    const top = typeof error.response?.message === "string" ? error.response.message : "";
    const raw = (typeof field?.message === "string" && field.message) || top || error.message;

    if (!messages) {
      return raw;
    }

    if (error.status === 0) return messages.networkError;
    if (error.status === 429) return messages.rateLimitedError;

    const emailCode = data.email?.code;
    if (emailCode === "validation_not_unique") return messages.emailAlreadyExists;
    if (emailCode === "validation_required") return messages.requiredFieldError;
    if (emailCode === "validation_email_domain_not_allowed") return messages.emailNotAllowedError;
    if (
      emailCode === "validation_is_email" ||
      emailCode === "validation_invalid_email" ||
      emailCode === "validation_invalid_format"
    ) {
      return messages.invalidEmailError;
    }

    const passwordCode = data.password?.code;
    if (passwordCode === "validation_required") return messages.requiredFieldError;
    if (passwordCode === "validation_min_text_constraint" || passwordCode === "validation_length_out_of_range") {
      return formatMessage(messages.passwordTooShortError, {
        min: extractMinParam(error, "password") ?? minPasswordLength,
      });
    }

    const lower = raw.toLowerCase();
    if (lower.includes("failed to authenticate")) return messages.wrongEmailOrPassword;
    if (lower.includes("collection requirements to authenticate")) return messages.accountNotVerifiedError;
    if (lower.includes("invalid verification code or password")) return messages.invalidCodeOrPasswordError;
    if (
      lower.includes("invalid or expired") &&
      (lower.includes("code") || lower.includes("otp") || lower.includes("reset"))
    ) {
      return messages.invalidCodeError;
    }
    if (lower.includes("not authorized to sign in") || lower.includes("not authorized")) {
      return messages.accountNotAuthorizedError;
    }
    if (lower.includes("email address is not allowed")) return messages.emailNotAllowedError;
    if (lower.includes("too many attempts") || lower.includes("too many requests")) return messages.rateLimitedError;

    return raw || messages.genericError;
  }
  return error instanceof Error ? error.message : String(error);
}

/** localizedRedirectError maps a redirect error result through the active locale dictionary. */
export function localizedRedirectError(
  result: Extract<RedirectResult, { kind: "error" }>,
  messages: PBAuthMessages,
): string {
  const label = result.provider ? PROVIDER_META[result.provider].label : "Provider";
  const key =
    result.reason === "cancelled"
      ? messages.redirectCancelled
      : result.reason === "expired"
        ? messages.redirectExpired
        : result.reason === "wrong-account"
          ? messages.conflictWrongAccount
          : messages.redirectFailed;
  const localized = formatMessage(key, { provider: label });
  if (
    result.reason === "failed" &&
    result.message &&
    result.message !== `${label} sign-in didn’t finish. Try again, or choose another way to sign in.`
  ) {
    return result.message;
  }
  return localized;
}
