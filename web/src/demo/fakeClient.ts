import { getTokenPayload, type RecordModel } from "pocketbase";
import { PROVIDER_META } from "../providers";
import type {
  ConnectedAccount,
  PBAuthClient,
  PBProviderId,
  ProviderId,
  PublicMethods,
  RememberedLogin,
} from "../types";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const b64url = (value: object) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** demoToken builds an unsigned token with the claims PocketBase puts in verification and reset links. */
export const demoToken = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(claims)}.demo`;

const record = (email: string): RecordModel => ({
  id: "demo-user",
  collectionId: "_pb_users_auth_",
  collectionName: "users",
  email,
});

export type DemoSettings = {
  methods: PublicMethods;
  /** conflictNext makes the next connected provider belong to another account. */
  conflictNext: () => boolean;
};

const hintOf = (options?: string | { emailHint?: string }) =>
  (typeof options === "string" ? options : options?.emailHint) || undefined;

/**
 * createDemoClient is an in-memory PBAuthClient with short delays, so the playground needs no PocketBase server.
 *
 * Provider sign-ins resolve in place instead of leaving the page, and the remembered login lives in memory only.
 */
export function createDemoClient(settings: () => DemoSettings): PBAuthClient {
  let seq = 0;
  let remembered: RememberedLogin | null = null;
  const otpEmails = new Map<string, string>();
  let accounts: ConnectedAccount[] = [
    { id: "ext-google-1", provider: "google", email: "ada@gmail.com" },
    { id: "ext-github-1", provider: "github", email: "ada@users.noreply.github.com" },
  ];
  const auth = (email: string) => ({ token: "demo", record: record(email) });
  const issueOTP = (prefix: string, email: string) => {
    const otpId = `${prefix}-${++seq}`;
    otpEmails.set(otpId, email);
    return { otpId };
  };
  return {
    currentUserId: () => "demo-user",
    async getMethods() {
      await wait(250);
      return settings().methods;
    },
    async signInWithProvider(provider: ProviderId, options) {
      await wait(700);
      const email = hintOf(options) ?? `ada@${provider}.example`;
      remembered = { email, provider };
      return auth(email);
    },
    async signInWithEmail(email, password) {
      await wait(450);
      if (password.length < 8)
        throw new Error("That email and password don’t match. Try again or reset your password.");
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async signUpWithEmail(email) {
      await wait(500);
      return record(email);
    },
    requestEmailVerification: () => wait(400).then(() => true),
    async confirmEmailVerification(token) {
      await wait(600);
      if (getTokenPayload(token).expired) throw new Error("The link expired.");
      return true;
    },
    requestPasswordReset: () => wait(400).then(() => true),
    confirmPasswordReset: () => wait(500).then(() => true),
    async requestEmailVerificationOTP(email) {
      await wait(350);
      return issueOTP("verify", email);
    },
    async confirmEmailVerificationOTP(otpId, code) {
      await wait(450);
      if (code.length < 6 || code === "000000") throw new Error("Invalid or expired code.");
      const email = otpEmails.get(otpId) ?? "ada@example.com";
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async requestPasswordResetOTP(email) {
      await wait(350);
      return issueOTP("reset", email);
    },
    async confirmPasswordResetOTP(otpId, code, password) {
      await wait(450);
      if (code.length < 6 || code === "000000") throw new Error("Invalid or expired code.");
      if (password.length < 8) throw new Error("Password must be at least 8 characters.");
      const email = otpEmails.get(otpId) ?? "ada@example.com";
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async requestOTP(email) {
      await wait(350);
      return issueOTP("login", email);
    },
    async signInWithOTP(otpId, code) {
      await wait(450);
      if (code.length < 6 || code === "000000") throw new Error("Invalid or expired code.");
      const email = otpEmails.get(otpId) ?? "ada@example.com";
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async listConnectedAccounts() {
      await wait(300);
      const { methods } = settings();
      return { accounts: [...accounts], providers: methods.providers, max_per_provider: methods.max_per_provider };
    },
    async proveSocialAccount(provider, options) {
      await wait(700);
      const emailHint = hintOf(options);
      const n = accounts.filter((a) => a.provider === PROVIDER_META[provider].pb).length + 1;
      const email = emailHint ?? `ada${n > 1 ? `+${n}` : ""}@${provider}.example`;
      const owner = !emailHint && settings().conflictNext() ? "other-user" : emailHint ? "demo-user" : "";
      return { proof: JSON.stringify({ provider, email }), owner, provider, email };
    },
    async connectSocialAccount(proof) {
      await wait(350);
      const { provider, email } = JSON.parse(proof) as { provider: ProviderId; email: string };
      accounts = [...accounts, { id: `ext-new-${++seq}`, provider: PROVIDER_META[provider].pb as PBProviderId, email }];
      return auth("ada@gmail.com");
    },
    async disconnectSocialAccount(id) {
      await wait(350);
      accounts = accounts.filter((a) => a.id !== id);
    },
    readRememberedLogin: () => remembered,
    saveRememberedLogin(profile) {
      remembered = profile;
    },
    completeRedirect: async () => ({ kind: "none" }),
  };
}
