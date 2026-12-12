import type PocketBase from "pocketbase";
import { ClientResponseError, type RecordAuthResponse, type SendOptions } from "pocketbase";
import { errorMessage } from "./errors";
import { PROVIDER_META, pbKeyed, toPBProvider, toProviderId } from "./providers";
import { DEFAULT_REMEMBER_KEY, defaultStorage, readRemembered, saveRemembered } from "./remembered";
import type {
  AccountProof,
  AccountsList,
  ConnectedAccount,
  OTPRequestResult,
  PBAuthClient,
  ProveOptions,
  ProviderId,
  ProviderSignInOptions,
  PublicMethods,
  RedirectError,
  RedirectResult,
} from "./types";

export const DEFAULT_COLLECTION = "users";
export const DEFAULT_ROUTE_PREFIX = "/api/auth";
export const DEFAULT_PROOF_HEADER = "X-PBAuth-Account-Proof";

export type PBAuthClientOptions = {
  collection?: string;
  routePrefix?: string;
  proofHeader?: string;
  /** flow sends provider sign-ins through this tab ("redirect") or a popup window ("popup"). */
  flow?: "redirect" | "popup";
  /** storage keeps the remembered-login hint. It defaults to `localStorage`, and null turns remembering off. */
  storage?: Storage | null;
  rememberKey?: string;
  /** providerScopes overrides the default OAuth scopes requested in popup mode per provider. */
  providerScopes?: Partial<Record<ProviderId, string[]>>;
};

let popupSeq = 0;

// A ticket works once, so every completeRedirect call for one ticket shares one exchange, StrictMode replays included.
const exchanges = new Map<string, Promise<RedirectResult>>();
const REDIRECT_KEYS = new Set(["pbauth_ticket", "pbauth_mode", "pbauth_provider", "auth_error", "auth_provider"]);
// The merge proof waits in this tab while the redirect proves one of the current account's own sign-ins.
const MERGE_KEY = "pbauth.pendingMerge";

const optionsOf = <T extends { emailHint?: string }>(options?: string | T): T =>
  (typeof options === "string" ? { emailHint: options } : (options ?? {})) as T;

// The server appends its keys to any query or fragment the page already had, so only those keys are dropped and
// everything else keeps its exact spelling.
const dropKeys = (part: string) =>
  part
    .split("&")
    .filter((pair) => !REDIRECT_KEYS.has(decodeURIComponent(pair.split("=")[0])))
    .join("&");

const withoutRedirectKeys = (url: URL) => {
  const query = dropKeys(url.search.slice(1));
  const hash = dropKeys(url.hash.slice(1));
  return `${url.pathname}${query ? `?${query}` : ""}${hash ? `#${hash}` : ""}`;
};

// return_to must stay on this site. The server checks it again and falls back to "/".
const sameSitePath = (value?: string) =>
  value && value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")
    ? value
    : `${window.location.pathname}${window.location.search}`;

const session = (): Storage | null => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

const REDIRECT_COPY: Record<RedirectError, (label: string) => string> = {
  cancelled: (label) => `${label} sign-in was cancelled. Nothing changed.`,
  expired: (label) => `${label} sign-in took too long and expired. Try again.`,
  failed: (label) => `${label} sign-in didn’t finish. Try again, or choose another way to sign in.`,
};

/**
 * createPBAuthClient wraps a PocketBase SDK instance with the pbauth routes.
 *
 * Provider sign-ins navigate this tab to `<routePrefix>/oauth/<provider>/start` by default, and `completeRedirect`
 * finishes them on the page they return to. `flow: "popup"` keeps the PocketBase popup flow instead, in which case
 * call signInWithProvider and proveSocialAccount straight from a press, because browsers block popups opened after
 * an await.
 */
export function createPBAuthClient(
  pb: PocketBase,
  {
    collection = DEFAULT_COLLECTION,
    routePrefix = DEFAULT_ROUTE_PREFIX,
    proofHeader = DEFAULT_PROOF_HEADER,
    flow = "redirect",
    storage = defaultStorage(),
    rememberKey = DEFAULT_REMEMBER_KEY,
    providerScopes,
  }: PBAuthClientOptions = {},
): PBAuthClient {
  const users = () => pb.collection(collection);
  let inflightMethods: Promise<PublicMethods> | null = null;
  let lastAccounts: ConnectedAccount[] = [];
  const oauthEmail = (auth: RecordAuthResponse): unknown =>
    (typeof auth.meta?.email === "string" && auth.meta.email.trim()) || auth.record?.email;
  const remember = (email: unknown, provider: ProviderId | "email") =>
    saveRemembered(storage, rememberKey, typeof email === "string" && email ? { email, provider } : null);

  // The redirect flow leaves the page, so its promise never settles and callers keep their pending state until then.
  const start = (
    provider: ProviderId,
    mode: "login" | "connect",
    { emailHint, returnTo, prompt }: ProviderSignInOptions,
  ) => {
    const params = new URLSearchParams({ return_to: sameSitePath(returnTo), mode });
    // The server forwards prompt only to providers that support it, and drops it whenever a login hint is set.
    if (emailHint) params.set("login_hint", emailHint);
    else params.set("prompt", prompt ?? "select_account");
    window.location.assign(`${routePrefix}/oauth/${provider}/start?${params}`);
    return new Promise<never>(() => {});
  };

  // PocketBase owns the popup OAuth, while this adds account selection, login hints and cancellation on close.
  const oauth = async (provider: ProviderId, options: SendOptions = {}, email = ""): Promise<RecordAuthResponse> => {
    const meta = PROVIDER_META[provider];
    const popup =
      typeof window !== "undefined" && typeof window.open === "function"
        ? window.open("about:blank", "_blank", "popup,width=520,height=720")
        : null;
    if (!popup) throw new Error(`Allow the sign-in popup, then continue with ${meta.label} again.`);
    const requestKey = `pbauth:oauth:${++popupSeq}`;
    const closed = setInterval(() => {
      if (popup.closed) pb.cancelRequest(requestKey);
    }, 250);
    try {
      const scopes = providerScopes?.[provider] ? [...providerScopes[provider]] : [...meta.scopes];
      return await users().authWithOAuth2({
        ...options,
        provider: meta.pb,
        scopes,
        requestKey,
        // The code exchange is the first fetch after the popup returns, so a popup closing now is no cancel.
        fetch: (input, init) => {
          clearInterval(closed);
          return (options.fetch ?? fetch)(input, init);
        },
        urlCallback: (value) => {
          const url = new URL(value);
          if (meta.selectAccount) url.searchParams.set("prompt", "select_account");
          if (email) url.searchParams.set("login_hint", email);
          popup.location.href = url.href;
        },
      });
    } catch (error) {
      if (error instanceof ClientResponseError && error.isAbort)
        throw new Error(`${meta.label} sign-in was cancelled. Nothing changed.`);
      throw error;
    } finally {
      clearInterval(closed);
      popup.close();
      pb.cancelRequest(requestKey);
    }
  };

  const proofOf = ({ meta }: RecordAuthResponse, provider: ProviderId): AccountProof => {
    if (typeof meta?.proof !== "string" || !meta.proof)
      throw new Error(`The server did not confirm the ${PROVIDER_META[provider].label} sign-in. Nothing changed.`);
    const extraMeta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(meta)) {
      if (key !== "proof" && key !== "owner" && key !== "provider" && key !== "email") {
        extraMeta[key] = value;
      }
    }
    const base: AccountProof = {
      proof: meta.proof,
      owner: typeof meta.owner === "string" ? meta.owner : "",
      provider: (typeof meta.provider === "string" && toProviderId(meta.provider)) || provider,
      email: typeof meta.email === "string" ? meta.email : "",
    };
    if (Object.keys(extraMeta).length > 0) {
      base.meta = extraMeta;
    }
    return base;
  };

  const connectSocialAccount: PBAuthClient["connectSocialAccount"] = async (
    proof,
    { currentProof = "", merge = !!currentProof, extra } = {},
  ) => {
    const body: Record<string, unknown> = { proof, currentProof, merge };
    if (extra !== undefined) body.extra = extra;
    const result = await pb.send<RecordAuthResponse>(`${routePrefix}/accounts/connect`, {
      method: "POST",
      body,
      requestKey: null,
    });
    pb.authStore.save(result.token, result.record);
    return result;
  };

  const completeEmailAuth = (auth: RecordAuthResponse, fallbackEmail?: string) => {
    pb.authStore.save(auth.token, auth.record);
    remember(auth.record?.email || fallbackEmail, "email");
    return auth;
  };

  const exchange = async (
    ticket: string,
    mode: "login" | "connect",
    provider?: ProviderId,
  ): Promise<RedirectResult> => {
    const label = provider ? PROVIDER_META[provider].label : "Provider";
    try {
      const auth = await pb.send<RecordAuthResponse>(`${routePrefix}/oauth/exchange`, {
        method: "POST",
        body: { ticket },
        requestKey: null,
      });
      if (mode === "login") {
        session()?.removeItem(MERGE_KEY);
        pb.authStore.save(auth.token, auth.record);
        if (provider) remember(oauthEmail(auth), provider);
        return { kind: "login", auth, provider };
      }
      // A connect never switches the session to the proved account, so ownership is checked before anything is saved.
      const proof = proofOf(auth, provider ?? "google");
      const pending = session()?.getItem(MERGE_KEY) ?? "";
      session()?.removeItem(MERGE_KEY);
      if (pending) {
        if (!proof.owner || proof.owner !== pb.authStore.record?.id) {
          return {
            kind: "error",
            reason: "failed",
            provider,
            message: "Choose a sign-in connected to your current account. Nothing changed.",
          };
        }
        await connectSocialAccount(pending, { currentProof: proof.proof, merge: true });
        return { kind: "connect", proof, conflict: false, merged: true };
      }
      const mine = !proof.owner || proof.owner === pb.authStore.record?.id;
      if (!mine) return { kind: "connect", proof, conflict: true };
      await connectSocialAccount(proof.proof);
      return { kind: "connect", proof, conflict: false };
    } catch (error) {
      session()?.removeItem(MERGE_KEY);
      const verb = mode === "login" ? `Sign in with ${label}` : label;
      return {
        kind: "error",
        reason: "failed",
        provider,
        message: `${verb} didn’t ${mode === "login" ? "finish" : "connect"}. ${errorMessage(error)}`,
      };
    }
  };

  return {
    currentUserId: () => pb.authStore.record?.id ?? "",

    getMethods(signal) {
      if (signal?.aborted) {
        return Promise.reject(new DOMException("Aborted", "AbortError"));
      }
      if (!inflightMethods) {
        inflightMethods = (async () => {
          try {
            const raw = await pb.send<PublicMethods>(`${routePrefix}/methods`, { requestKey: null });
            return { ...raw, providers: pbKeyed(raw.providers), max_per_provider: pbKeyed(raw.max_per_provider) };
          } catch (error) {
            // Apps that don't mount the pbauth routes still get PocketBase's own auth methods.
            if (!(error instanceof ClientResponseError) || error.status !== 404) throw error;
            const list = await users().listAuthMethods({ requestKey: null });
            const password = list.password.enabled && list.password.identityFields.includes("email");
            const otpEnabled = Boolean((list as { otp?: { enabled?: boolean } }).otp?.enabled);
            return {
              providers: list.oauth2.enabled
                ? Object.fromEntries(list.oauth2.providers.map((p) => [toPBProvider(p.name), true]))
                : {},
              email_password: password,
              signup: password,
              email_verification: password,
              password_reset: password,
              verification_mode: "link",
              password_reset_mode: "link",
              otp_login: otpEnabled,
            };
          } finally {
            inflightMethods = null;
          }
        })();
      }
      const req = inflightMethods;
      if (!signal) return req;
      return new Promise<PublicMethods>((resolve, reject) => {
        const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
        req.then(
          (value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          },
          (error) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          },
        );
      });
    },

    async signInWithProvider(provider, options) {
      const opts = optionsOf<ProviderSignInOptions>(options);
      if (flow === "redirect") return start(provider, "login", opts);
      const auth = await oauth(provider, {}, opts.emailHint);
      remember(oauthEmail(auth), provider);
      return auth;
    },

    async signInWithEmail(email, password) {
      const auth = await users().authWithPassword(email, password, { requestKey: null });
      remember(auth.record.email || email, "email");
      return auth;
    },

    async signUpWithEmail(email, password, name, options) {
      const record = await users().create({ email, password, passwordConfirm: password, name }, { requestKey: null });
      if (options?.sendVerificationLink !== false) {
        await users().requestVerification(email, { requestKey: null });
      }
      return record;
    },

    requestEmailVerification: (email) => users().requestVerification(email, { requestKey: null }),
    confirmEmailVerification: (token) => users().confirmVerification(token, { requestKey: null }),
    requestPasswordReset: (email) => users().requestPasswordReset(email, { requestKey: null }),
    confirmPasswordReset: (token, password) =>
      users().confirmPasswordReset(token, password, password, { requestKey: null }),

    requestEmailVerificationOTP: (email) =>
      pb.send<OTPRequestResult>(`${routePrefix}/otp/verify/request`, {
        method: "POST",
        body: { email },
        requestKey: null,
      }),

    async confirmEmailVerificationOTP(otpId, code, password) {
      const auth = await pb.send<RecordAuthResponse>(`${routePrefix}/otp/verify/confirm`, {
        method: "POST",
        body: { otpId, code, password },
        requestKey: null,
      });
      return completeEmailAuth(auth);
    },

    requestPasswordResetOTP: (email) =>
      pb.send<OTPRequestResult>(`${routePrefix}/otp/reset/request`, {
        method: "POST",
        body: { email },
        requestKey: null,
      }),

    async confirmPasswordResetOTP(otpId, code, password) {
      const auth = await pb.send<RecordAuthResponse>(`${routePrefix}/otp/reset/confirm`, {
        method: "POST",
        body: { otpId, code, password },
        requestKey: null,
      });
      return completeEmailAuth(auth);
    },

    requestOTP: (email) => users().requestOTP(email, { requestKey: null }),

    async signInWithOTP(otpId, code) {
      const auth = await users().authWithOTP(otpId, code, { requestKey: null });
      return completeEmailAuth(auth);
    },

    async listConnectedAccounts(signal) {
      const raw = await pb.send<AccountsList>(`${routePrefix}/accounts`, { signal, requestKey: null });
      const accounts = raw.accounts.map((a): ConnectedAccount => ({ ...a, provider: toPBProvider(a.provider) }));
      lastAccounts = accounts;
      const saved = readRemembered(storage, rememberKey);
      if (saved && saved.provider !== "email") {
        const providerAccounts = accounts.filter((a) => toProviderId(a.provider) === saved.provider);
        if (!providerAccounts.some((a) => a.email && a.email.toLowerCase() === saved.email.toLowerCase())) {
          const withEmail = providerAccounts.filter((a) => Boolean(a.email));
          if (withEmail.length === 1 && providerAccounts.length === 1) {
            saveRemembered(storage, rememberKey, { provider: saved.provider, email: withEmail[0].email });
          } else if (providerAccounts.every((a) => Boolean(a.email))) {
            saveRemembered(storage, rememberKey, null);
          }
        }
      }
      return {
        accounts,
        providers: pbKeyed(raw.providers),
        max_per_provider: pbKeyed(raw.max_per_provider),
      };
    },

    async proveSocialAccount(provider, options) {
      const { mergeProof, ...opts } = optionsOf<ProveOptions>(options);
      if (flow === "redirect") {
        if (mergeProof) session()?.setItem(MERGE_KEY, mergeProof);
        else session()?.removeItem(MERGE_KEY);
        return start(provider, "connect", opts);
      }
      return proofOf(await oauth(provider, { headers: { [proofHeader]: "1" } }, opts.emailHint), provider);
    },

    connectSocialAccount,

    async disconnectSocialAccount(id) {
      await pb.send(`${routePrefix}/accounts/${encodeURIComponent(id)}`, { method: "DELETE", requestKey: null });
      const removed = lastAccounts.find((a) => a.id === id);
      if (removed) {
        lastAccounts = lastAccounts.filter((a) => a.id !== id);
        const saved = readRemembered(storage, rememberKey);
        if (saved && saved.provider === toProviderId(removed.provider)) {
          const matchesRemoved = removed.email && saved.email.toLowerCase() === removed.email.toLowerCase();
          const hasMatchingRemaining = lastAccounts.some(
            (a) =>
              toProviderId(a.provider) === saved.provider &&
              a.email &&
              a.email.toLowerCase() === saved.email.toLowerCase(),
          );
          if (matchesRemoved || (!removed.email && !hasMatchingRemaining)) {
            saveRemembered(storage, rememberKey, null);
          }
        }
      }
    },

    readRememberedLogin: () => readRemembered(storage, rememberKey),
    saveRememberedLogin: (profile) => saveRemembered(storage, rememberKey, profile),

    completeRedirect(locationHref) {
      if (flow === "popup" || typeof window === "undefined") return Promise.resolve({ kind: "none" });
      const url = new URL(locationHref ?? window.location.href, window.location.href);
      const fragment = new URLSearchParams(url.hash.slice(1));
      const ticket = fragment.get("pbauth_ticket") ?? "";
      const reason = url.searchParams.get("auth_error");
      if (!ticket && !reason) return Promise.resolve({ kind: "none" });

      // The ticket leaves the address bar before anything is awaited, so a reload or a shared link can't replay it.
      const live = new URL(window.location.href);
      const clean = withoutRedirectKeys(live);
      if (clean !== `${live.pathname}${live.search}${live.hash}`)
        window.history.replaceState(window.history.state, "", clean);

      if (ticket) {
        let pending = exchanges.get(ticket);
        if (!pending) {
          const mode = fragment.get("pbauth_mode") === "connect" ? "connect" : "login";
          if (mode === "login") session()?.removeItem(MERGE_KEY);
          pending = exchange(ticket, mode, toProviderId(fragment.get("pbauth_provider") ?? ""));
          exchanges.set(ticket, pending);
        }
        return pending;
      }
      session()?.removeItem(MERGE_KEY);
      const why: RedirectError = reason === "cancelled" || reason === "expired" ? reason : "failed";
      const provider = toProviderId(url.searchParams.get("auth_provider") ?? "");
      return Promise.resolve({
        kind: "error",
        reason: why,
        provider,
        message: REDIRECT_COPY[why](provider ? PROVIDER_META[provider].label : "Provider"),
      });
    },
  };
}
