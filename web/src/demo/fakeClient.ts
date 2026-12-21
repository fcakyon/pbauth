import { getTokenPayload, type RecordModel } from "pocketbase";
import type { AuthorizeRequestInfo, OAuthGrant, PBOAuthClient } from "../oauth/types";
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

export type DemoClientOptions = {
  /** delayMs overrides the simulated network latency. Set 0 for instant in-memory resolution. */
  delayMs?: number;
};

const makePause = (options?: DemoClientOptions) => (ms: number) =>
  options?.delayMs === 0 ? Promise.resolve() : wait(options?.delayMs ?? ms);

/**
 * createDemoClient is an in-memory PBAuthClient with short delays, so the playground needs no PocketBase server.
 *
 * Provider sign-ins resolve in place instead of leaving the page, and the remembered login lives in memory only.
 */
export function createDemoClient(settings: () => DemoSettings, options?: DemoClientOptions): PBAuthClient {
  const pause = makePause(options);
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
      await pause(250);
      return settings().methods;
    },
    async signInWithProvider(provider: ProviderId, options) {
      await pause(700);
      const email = hintOf(options) ?? `ada@${provider}.example`;
      remembered = { email, provider };
      return auth(email);
    },
    async signInWithEmail(email, password) {
      await pause(450);
      if (password.length < 8)
        throw new Error("That email and password don’t match. Try again or reset your password.");
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async signUpWithEmail(email) {
      await pause(500);
      return record(email);
    },
    requestEmailVerification: () => pause(400).then(() => true),
    async confirmEmailVerification(token) {
      await pause(600);
      if (getTokenPayload(token).expired) throw new Error("The link expired.");
      return true;
    },
    requestPasswordReset: () => pause(400).then(() => true),
    confirmPasswordReset: () => pause(500).then(() => true),
    async requestEmailVerificationOTP(email) {
      await pause(350);
      return issueOTP("verify", email);
    },
    async confirmEmailVerificationOTP(otpId, code) {
      await pause(450);
      if (code.length < 6 || code === "000000") throw new Error("Invalid or expired code.");
      const email = otpEmails.get(otpId) ?? "ada@example.com";
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async requestPasswordResetOTP(email) {
      await pause(350);
      return issueOTP("reset", email);
    },
    async confirmPasswordResetOTP(otpId, code, password) {
      await pause(450);
      if (code.length < 6 || code === "000000") throw new Error("Invalid or expired code.");
      if (password.length < 8) throw new Error("Password must be at least 8 characters.");
      const email = otpEmails.get(otpId) ?? "ada@example.com";
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async requestOTP(email) {
      await pause(350);
      return issueOTP("login", email);
    },
    async signInWithOTP(otpId, code) {
      await pause(450);
      if (code.length < 6 || code === "000000") throw new Error("Invalid or expired code.");
      const email = otpEmails.get(otpId) ?? "ada@example.com";
      remembered = { email, provider: "email" };
      return auth(email);
    },
    async listConnectedAccounts() {
      await pause(300);
      const { methods } = settings();
      return { accounts: [...accounts], providers: methods.providers, max_per_provider: methods.max_per_provider };
    },
    async proveSocialAccount(provider, options) {
      await pause(700);
      const emailHint = hintOf(options);
      const n = accounts.filter((a) => a.provider === PROVIDER_META[provider].pb).length + 1;
      const email = emailHint ?? `ada${n > 1 ? `+${n}` : ""}@${provider}.example`;
      const owner = !emailHint && settings().conflictNext() ? "other-user" : emailHint ? "demo-user" : "";
      return { proof: JSON.stringify({ provider, email }), owner, provider, email };
    },
    async connectSocialAccount(proof) {
      await pause(350);
      const { provider, email } = JSON.parse(proof) as { provider: ProviderId; email: string };
      accounts = [...accounts, { id: `ext-new-${++seq}`, provider: PROVIDER_META[provider].pb as PBProviderId, email }];
      return auth("ada@gmail.com");
    },
    async disconnectSocialAccount(id) {
      await pause(350);
      accounts = accounts.filter((a) => a.id !== id);
    },
    readRememberedLogin: () => remembered,
    saveRememberedLogin(profile) {
      remembered = profile;
    },
    completeRedirect: async () => ({ kind: "none" }),
  };
}

export type DemoOAuthClientKind = "codex" | "claude" | "generic";

const OAUTH_BASE = {
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
  resource: "https://notes.example.com/mcp",
  scopes: ["notes:read", "notes:write", "notes:ask", "profile:read"],
  scope_details: [
    { name: "notes:read", title: "Read notes", description: "Search and read your notes, files and saved links." },
    { name: "notes:write", title: "Create and edit notes", description: "Add notes and update the ones you own." },
    { name: "notes:ask", title: "Ask questions", description: "Answers grounded in your notes." },
    { name: "profile:read", title: "Read profile", description: "Your name and email address." },
  ],
  state: "demo-state",
  issuer: "https://notes.example.com",
};

/** DEMO_OAUTH_REQUESTS are the consent requests the playground shows for each client kind. */
export const DEMO_OAUTH_REQUESTS: Record<DemoOAuthClientKind, AuthorizeRequestInfo> = {
  codex: {
    ...OAUTH_BASE,
    client_id: "https://chatgpt.com/oauth/codex/client.json",
    client_name: "Codex",
    client_host: "chatgpt.com",
    redirect_uri: "http://127.0.0.1:1455/auth/callback",
    redirect_host: "127.0.0.1",
    local_redirect: true,
  },
  claude: {
    ...OAUTH_BASE,
    client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    client_name: "Claude",
    client_host: "claude.ai",
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    redirect_host: "claude.ai",
    local_redirect: false,
  },
  generic: {
    ...OAUTH_BASE,
    client_id: "dcr_8f2c41d9a0b7e6c35d14",
    client_name: "Notes Sync",
    redirect_uri: "https://notes-sync.example.net/oauth/callback",
    redirect_host: "notes-sync.example.net",
    local_redirect: false,
  },
};

/**
 * createDemoOAuthClient is an in-memory PBOAuthClient for the playground: a signed-in user, one consent request per
 * client kind and three connected apps. Allow and Cancel resolve to the request's redirect URI.
 */
export function createDemoOAuthClient(
  pbAuth: PBAuthClient,
  request: () => AuthorizeRequestInfo,
  options?: DemoClientOptions,
): PBOAuthClient {
  const pause = makePause(options);
  let user: RecordModel | null = record("ada.lovelace@gmail.com");
  const listeners = new Set<(next: RecordModel | null) => void>();
  let grants: OAuthGrant[] = [
    {
      id: "grant-claude",
      client_id: DEMO_OAUTH_REQUESTS.claude.client_id,
      client_name: "Claude",
      resource: OAUTH_BASE.resource,
      scopes: ["notes:read", "notes:ask"],
      access_expires: "2027-01-02T10:00:00Z",
      last_used_at: "2026-12-02T09:12:00Z",
      created: "2026-11-18T10:00:00Z",
    },
    {
      id: "grant-codex",
      client_id: DEMO_OAUTH_REQUESTS.codex.client_id,
      client_name: "Codex",
      resource: OAUTH_BASE.resource,
      scopes: ["notes:read", "notes:write"],
      access_expires: "2027-01-02T10:00:00Z",
      created: "2026-11-29T16:40:00Z",
    },
    {
      id: "grant-generic",
      client_id: DEMO_OAUTH_REQUESTS.generic.client_id,
      client_name: "Notes Sync",
      resource: OAUTH_BASE.resource,
      scopes: ["notes:read"],
      access_expires: "2027-01-02T10:00:00Z",
      created: "2026-10-04T08:00:00Z",
    },
  ];
  const setUser = (next: RecordModel | null) => {
    user = next;
    for (const listener of listeners) listener(next);
  };
  return {
    pbAuth,
    currentUser: () => user,
    clearAuth: () => setUser(null),
    subscribeAuth(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAuthorizeRequest: () => pause(150).then(request),
    async submitConsent(input) {
      await pause(400);
      const target = new URL(input.redirect_uri);
      target.searchParams.set(
        input.decision === "approve" ? "code" : "error",
        input.decision === "approve" ? "demo-code" : "access_denied",
      );
      return { decision: input.decision, redirect_to: target.href, issuer: OAUTH_BASE.issuer };
    },
    listGrants: () => pause(200).then(() => grants),
    async renameGrant(id, label) {
      await pause(250);
      const trimmed = label.trim();
      grants = grants.map((grant) =>
        grant.id === id ? { ...grant, label: trimmed || undefined } : grant,
      );
      return trimmed;
    },
    async revokeGrant(id) {
      await pause(350);
      grants = grants.filter((grant) => grant.id !== id);
    },
  };
}
