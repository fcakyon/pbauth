import type { RecordAuthResponse, RecordModel } from "pocketbase";

/** ProviderId is the provider key the UI uses. */
export type ProviderId = "google" | "microsoft" | "github" | "apple" | "huggingface" | "chatgpt";

/** PBProviderId is the provider name PocketBase stores. Hugging Face and ChatGPT ride on its generic OIDC slots. */
export type PBProviderId = "google" | "microsoft" | "github" | "apple" | "oidc" | "oidc2";

/** Theme picks the light or dark tokens, or follows the page and OS when "auto". */
export type Theme = "light" | "dark" | "auto";

/** EmailVerificationMode chooses between numeric email OTP codes ("otp") or confirmation links ("link"). */
export type EmailVerificationMode = "otp" | "link";

/** OTPRequestResult is returned by OTP request endpoints to identify the pending challenge. */
export type OTPRequestResult = { otpId: string };

/** PublicMethods is what `GET <routePrefix>/methods` returns to signed-out visitors. */
export type PublicMethods = {
  providers: Partial<Record<PBProviderId, boolean>>;
  email_password: boolean;
  signup: boolean;
  email_verification: boolean;
  password_reset: boolean;
  verification_mode?: EmailVerificationMode;
  password_reset_mode?: EmailVerificationMode;
  otp_login?: boolean;
  otp_length?: number;
  min_password_length?: number;
  max_per_provider?: Record<string, number>;
};

/** ConnectedAccount is one `_externalAuths` row of the signed-in user. */
export type ConnectedAccount = {
  id: string;
  provider: PBProviderId | string;
  email: string;
  created?: string;
};

/** AccountsList is what `GET <routePrefix>/accounts` returns. */
export type AccountsList = {
  accounts: ConnectedAccount[];
  providers: Partial<Record<PBProviderId, boolean>>;
  max_per_provider?: Record<string, number>;
};

/** AccountProof is a short-lived server token proving a fresh provider sign-in, plus who owns that identity now. */
export type AccountProof = {
  proof: string;
  owner: string;
  provider: ProviderId;
  email: string;
  meta?: Record<string, unknown>;
};

/** RememberedLogin is the non-secret hint pbauth keeps after a sign-in, so the next visit offers a 1-click button. */
export type RememberedLogin = { email: string; provider: ProviderId | "email" };

/** ProviderSignInOptions tunes one provider sign-in. A plain string is read as `emailHint`. */
export type ProviderSignInOptions = {
  /** emailHint becomes `login_hint`, which preselects that account. Without it the provider shows its chooser. */
  emailHint?: string;
  /** returnTo is the same-site path the redirect flow comes back to. It defaults to the current path and query. */
  returnTo?: string;
  /** prompt overrides the `prompt=select_account` sent when there is no email hint. */
  prompt?: string;
};

/** ProveOptions tunes one account proof. A plain string is read as `emailHint`. */
export type ProveOptions = Omit<ProviderSignInOptions, "prompt"> & {
  /**
   * mergeProof is the proof of a sign-in owned by another account. The redirect flow keeps it for this tab and,
   * when the new proof belongs to the current account, combines both accounts on return.
   */
  mergeProof?: string;
};

/** RedirectError is why a same-tab provider sign-in did not finish. "wrong-account" means a merge was confirmed with a sign-in from another account. */
export type RedirectError = "cancelled" | "expired" | "failed" | "wrong-account";

/** RedirectResult is what `completeRedirect()` found in the URL the provider returned to. */
export type RedirectResult =
  | { kind: "none" }
  | { kind: "login"; auth: RecordAuthResponse; provider?: ProviderId }
  | { kind: "connect"; proof: AccountProof; conflict: boolean; merged?: boolean }
  | { kind: "error"; reason: RedirectError; provider?: ProviderId; message: string };

/** PBAuthClient is the contract the components call, so apps and demos can pass their own implementation. */
export type PBAuthClient = {
  /** The id of the signed-in record, or "" when signed out. */
  currentUserId(): string;
  getMethods(signal?: AbortSignal): Promise<PublicMethods>;
  /** signInWithProvider navigates this tab to the provider by default, so its promise settles only in popup mode. */
  signInWithProvider(provider: ProviderId, options?: string | ProviderSignInOptions): Promise<RecordAuthResponse>;
  signInWithEmail(email: string, password: string): Promise<RecordAuthResponse>;
  signUpWithEmail(
    email: string,
    password: string,
    name?: string,
    options?: { sendVerificationLink?: boolean },
  ): Promise<RecordModel>;
  requestEmailVerification(email: string): Promise<boolean>;
  confirmEmailVerification(token: string): Promise<boolean>;
  requestPasswordReset(email: string): Promise<boolean>;
  confirmPasswordReset(token: string, password: string): Promise<boolean>;
  requestEmailVerificationOTP(email: string): Promise<OTPRequestResult>;
  confirmEmailVerificationOTP(otpId: string, code: string, password: string): Promise<RecordAuthResponse>;
  requestPasswordResetOTP(email: string): Promise<OTPRequestResult>;
  confirmPasswordResetOTP(otpId: string, code: string, password: string): Promise<RecordAuthResponse>;
  requestOTP(email: string): Promise<OTPRequestResult>;
  signInWithOTP(otpId: string, code: string): Promise<RecordAuthResponse>;
  listConnectedAccounts(signal?: AbortSignal): Promise<AccountsList>;
  /** proveSocialAccount navigates this tab like signInWithProvider, and `completeRedirect` finishes it on return. */
  proveSocialAccount(provider: ProviderId, options?: string | ProveOptions): Promise<AccountProof>;
  connectSocialAccount(
    proof: string,
    options?: { currentProof?: string; merge?: boolean; extra?: unknown },
  ): Promise<RecordAuthResponse>;
  disconnectSocialAccount(id: string): Promise<void>;
  readRememberedLogin(): RememberedLogin | null;
  /** saveRememberedLogin stores the hint, or forgets it when given null. */
  saveRememberedLogin(profile: RememberedLogin | null): void;
  /**
   * completeRedirect finishes a same-tab sign-in or connect from the URL it returned to, then removes the pbauth
   * keys from the address bar. Calls that supply the same captured ticket URL share one exchange. Keep the first promise across effect replays.
   */
  completeRedirect(locationHref?: string): Promise<RedirectResult>;
};
