import type PocketBase from "pocketbase";
import { ClientResponseError, type RecordModel } from "pocketbase";
import { createPBAuthClient } from "../client";
import { errorMessage } from "../errors";
import type {
  AuthorizeRequestInfo,
  ConsentInput,
  ConsentResult,
  DeviceAuthorization,
  DeviceConsentClient,
  OAuthGrant,
  PBOAuthClient,
  PBOAuthClientOptions,
} from "./types";

export const DEFAULT_OAUTH_ROUTE_PREFIX = "/oauth";

export class PBOAuthError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly back?: string;

  constructor(message: string, { status = 400, code, back }: { status?: number; code?: string; back?: string } = {}) {
    super(message);
    this.name = "PBOAuthError";
    this.status = status;
    this.code = code;
    this.back = back;
  }
}

function normalizePrefix(raw?: string): string {
  const trimmed = (raw ?? DEFAULT_OAUTH_ROUTE_PREFIX).trim();
  if (!trimmed || trimmed === "/") return "";
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withSlash.replace(/\/+$/, "");
}

function toOAuthError(error: unknown, fallback: string): PBOAuthError {
  if (error instanceof PBOAuthError) return error;
  if (error instanceof ClientResponseError) {
    const body = (error.response ?? {}) as Record<string, unknown>;
    const desc = typeof body.error_description === "string" ? body.error_description : "";
    const msg = typeof body.message === "string" ? body.message : "";
    const code = typeof body.error === "string" ? body.error : undefined;
    const back =
      typeof body.back === "string" ? body.back : typeof body.redirect_to === "string" ? body.redirect_to : undefined;
    return new PBOAuthError(desc || msg || errorMessage(error) || fallback, {
      status: error.status || 400,
      code,
      back,
    });
  }
  return new PBOAuthError(errorMessage(error) || fallback);
}

function activeUser(pb: PocketBase): RecordModel | null {
  return pb.authStore.isValid && pb.authStore.record ? pb.authStore.record : null;
}

/** createPBOAuthClient creates an OAuth 2.1 consent and grant management client over a PocketBase SDK instance. */
export function createPBOAuthClient(pb: PocketBase, opts: PBOAuthClientOptions = {}): PBOAuthClient & DeviceConsentClient {
  const prefix = normalizePrefix(opts.routePrefix);
  const pbAuth = opts.pbAuth ?? createPBAuthClient(pb, opts.pbAuthOptions);

  async function deviceConsent<T>(body: Record<string, string>): Promise<T> {
    try {
      return await pb.send<T>(`${prefix}/device/consent`, { method: "POST", body, requestKey: null });
    } catch (error) {
      throw toOAuthError(error, "Could not verify the device request.");
    }
  }

  return {
    pbAuth,

    previewDevice: (user_code) => deviceConsent<DeviceAuthorization>({ user_code }),

    async decideDevice(user_code, { request_id, expected_user_id }, decision, opts) {
      const body: Record<string, string> = { user_code, request_id, expected_user_id, decision };
      if (opts?.label !== undefined) body.label = opts.label;
      await deviceConsent(body);
    },

    currentUser: () => activeUser(pb),

    clearAuth: () => pb.authStore.clear(),

    subscribeAuth: (listener) =>
      pb.authStore.onChange(() => {
        listener(activeUser(pb));
      }, false),

    async getAuthorizeRequest(query, signal) {
      const qs = typeof query === "string" ? query.replace(/^\?/, "") : new URLSearchParams(query).toString();
      try {
        return await pb.send<AuthorizeRequestInfo>(`${prefix}/request${qs ? `?${qs}` : ""}`, {
          signal,
          requestKey: null,
        });
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw toOAuthError(error, "Could not verify this connection request.");
      }
    },

    async submitConsent(input: ConsentInput) {
      try {
        return await pb.send<ConsentResult>(`${prefix}/consent`, {
          method: "POST",
          body: input,
          requestKey: null,
        });
      } catch (error) {
        throw toOAuthError(error, "Could not complete authorization.");
      }
    },

    async listGrants(signal) {
      try {
        const res = await pb.send<{ grants?: OAuthGrant[] }>(`${prefix}/grants`, {
          signal,
          requestKey: null,
        });
        return Array.isArray(res?.grants) ? res.grants : [];
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        throw toOAuthError(error, "Could not load connected apps.");
      }
    },

    async renameGrant(id, label) {
      try {
        const res = await pb.send<{ label: string }>(`${prefix}/grants/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: { label },
          requestKey: null,
        });
        if (typeof res?.label !== "string") {
          throw new PBOAuthError("Could not rename app.");
        }
        return res.label;
      } catch (error) {
        throw toOAuthError(error, "Could not rename app.");
      }
    },

    async revokeGrant(id) {
      try {
        await pb.send(`${prefix}/grants/${encodeURIComponent(id)}`, {
          method: "DELETE",
          requestKey: null,
        });
      } catch (error) {
        throw toOAuthError(error, "Could not disconnect app.");
      }
    },
  };
}
