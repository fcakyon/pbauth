import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type PocketBase from "pocketbase";
import { ClientResponseError, type RecordAuthResponse, type RecordModel } from "pocketbase";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PBAuthProvider } from "../../index";
import { ar, tr } from "../../i18n/locales";
import {
  ConnectedApps,
  createPBOAuthClient,
  DEFAULT_OAUTH_ROUTE_PREFIX,
  MCPSetupCard,
  OAuthConsentCard,
  PBOAuthError,
  resolveVerifiedClient,
  safeHttpUrl,
  type AuthorizeRequestInfo,
  type ConsentResult,
  type OAuthGrant,
} from "../index";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const USER_RECORD: RecordModel = {
  id: "usr_1",
  collectionId: "c_users",
  collectionName: "users",
  email: "ada@example.com",
  name: "Ada Lovelace",
};

const AUTH_RESPONSE: RecordAuthResponse = {
  token: "tok_1",
  record: USER_RECORD,
};

const SAMPLE_REQUEST: AuthorizeRequestInfo = {
  client_id: "https://claude.ai/oauth/client.json",
  client_name: "Claude",
  client_host: "claude.ai",
  client_uri: "https://claude.ai",
  redirect_uri: "https://claude.ai/api/mcp/auth_callback",
  redirect_host: "claude.ai",
  local_redirect: false,
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
  resource: "https://api.example.com/mcp",
  scopes: ["notes:read", "notes:write"],
  scope_details: [
    { name: "notes:read", title: "Read notes", description: "Search and read saved notes." },
    { name: "notes:write", title: "Write notes", description: "Create and update notes." },
  ],
  state: "state-123",
  issuer: "https://api.example.com",
};

function makeFakePb(initialUser: RecordModel | null = USER_RECORD) {
  let currentRecord: RecordModel | null = initialUser;
  const listeners = new Set<() => void>();

  const usersCollection = {
    listAuthMethods: vi.fn(async () => ({ oauth2: { enabled: false, providers: [] } })),
    authWithPassword: vi.fn(async () => {
      currentRecord = USER_RECORD;
      for (const fn of listeners) fn();
      return AUTH_RESPONSE;
    }),
    create: vi.fn(async () => USER_RECORD),
    requestVerification: vi.fn(async () => true),
    requestPasswordReset: vi.fn(async () => true),
    confirmPasswordReset: vi.fn(async () => true),
  };

  const send = vi.fn(
    async (path: string, _opts?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<unknown> => {
      if (path.endsWith("/methods")) {
        return {
          providers: {},
          email_password: true,
          signup: true,
          email_verification: false,
          password_reset: true,
        };
      }
      if (path.includes("/request")) {
        return SAMPLE_REQUEST;
      }
      return {};
    },
  );

  const pb = {
    authStore: {
      get isValid() {
        return currentRecord !== null;
      },
      get record() {
        return currentRecord;
      },
      clear: vi.fn(() => {
        currentRecord = null;
        for (const fn of listeners) fn();
      }),
      save: vi.fn((_token: string, record?: RecordModel | null) => {
        currentRecord = record ?? null;
        for (const fn of listeners) fn();
      }),
      onChange: vi.fn((cb: () => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      }),
    },
    collection: vi.fn(() => usersCollection),
    send,
    cancelRequest: vi.fn(),
  };

  return {
    pb: pb as unknown as PocketBase,
    rawPb: pb,
    usersCollection,
    send,
    setUser(record: RecordModel | null) {
      currentRecord = record;
      for (const fn of listeners) fn();
    },
  };
}

describe("verifiedClient helpers", () => {
  it("accepts http/https URLs and rejects unsafe schemes", () => {
    expect(safeHttpUrl("https://claude.ai/cb")?.href).toBe("https://claude.ai/cb");
    expect(safeHttpUrl("http://localhost:3000/cb")?.href).toBe("http://localhost:3000/cb");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<script>1</script>")).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
  });

  it("identifies verified MCP client hosts, ChatGPT, loopback, and generic hosts", () => {
    expect(resolveVerifiedClient({ client_id: "https://claude.ai/client.json" })).toEqual({
      verified: true,
      host: "claude.ai",
      label: "Claude",
      kind: "claude",
    });
    expect(resolveVerifiedClient({ client_id: "https://chatgpt.com/meta.json", client_name: "" })).toEqual({
      verified: true,
      host: "chatgpt.com",
      label: "ChatGPT",
      kind: "chatgpt",
    });
    expect(resolveVerifiedClient({ client_id: "http://127.0.0.1:4123/client.json", client_name: "Local CLI" })).toEqual(
      {
        verified: false,
        host: "127.0.0.1",
        label: "Local CLI",
        kind: "generic",
      },
    );
    expect(resolveVerifiedClient({ client_id: "dcr-client-1", client_host: "app.example.com" })).toEqual({
      verified: false,
      host: "app.example.com",
      label: "app.example.com",
      kind: "generic",
    });
  });

  it("tells Codex from ChatGPT and Claude Code from Claude only on verified hosts", () => {
    expect(
      resolveVerifiedClient({ client_id: "https://chatgpt.com/oauth/codex/client.json", client_name: "Codex" }),
    ).toEqual({ verified: true, host: "chatgpt.com", label: "Codex", kind: "codex" });
    expect(resolveVerifiedClient({ client_id: "https://openai.com/codex-cli.json" }).kind).toBe("codex");
    expect(resolveVerifiedClient({ client_id: "https://openai.com/client.json", client_name: "Codecs" }).kind).toBe(
      "chatgpt",
    );
    expect(
      resolveVerifiedClient({ client_id: "https://claude.ai/oauth/client.json", client_name: "Claude Code" }),
    ).toEqual({ verified: true, host: "claude.ai", label: "Claude Code", kind: "claude-code" });
    expect(resolveVerifiedClient({ client_id: "https://claude.com/claude-code.json" }).label).toBe("Claude Code");
    expect(resolveVerifiedClient({ client_id: "claude-connector", client_name: "Claude" })).toEqual({
      verified: false,
      host: "",
      label: "Claude",
      kind: "claude",
    });
    expect(resolveVerifiedClient({ client_id: "chatgpt-connector" }).kind).toBe("chatgpt");
  });

  it("never gives a brand logo to a dynamically registered or look-alike client", () => {
    for (const client_name of ["Codex", "Claude Code", "ChatGPT", "Claude"]) {
      expect(resolveVerifiedClient({ client_id: "dcr_0123456789abcdef", client_name })).toMatchObject({
        verified: false,
        kind: "generic",
        label: client_name,
      });
    }
    expect(
      resolveVerifiedClient({ client_id: "https://chatgpt.com.evil.example/client.json", client_name: "Codex" }),
    ).toMatchObject({ verified: false, host: "chatgpt.com.evil.example", kind: "generic" });
    expect(resolveVerifiedClient({ client_id: "constructor" }).kind).toBe("generic");
  });
});

describe("createPBOAuthClient", () => {
  it("confirms the displayed device request and account even after an account switch", async () => {
    const fake = makeFakePb();
    const client = createPBOAuthClient(fake.pb, { routePrefix: "/custom" });
    const request = { request_id: "request", expected_user_id: USER_RECORD.id, client_name: "CLI" };
    fake.send.mockResolvedValueOnce(request);
    const preview = await client.previewDevice("ABCDE-FGHIJ");
    expect(fake.send).toHaveBeenCalledWith("/custom/device/consent", {
      method: "POST", body: { user_code: "ABCDE-FGHIJ" }, requestKey: null,
    });
    client.clearAuth();
    fake.send.mockRejectedValueOnce(new ClientResponseError({ status: 403, response: { error: "access_denied" } }));
    await expect(client.decideDevice("ABCDE-FGHIJ", preview, "approve")).rejects.toMatchObject({ code: "access_denied" });
    expect(fake.send).toHaveBeenLastCalledWith("/custom/device/consent", {
      method: "POST", requestKey: null,
      body: { user_code: "ABCDE-FGHIJ", request_id: "request", expected_user_id: USER_RECORD.id, decision: "approve" },
    });
  });

  it("calls OAuth endpoints with configured routePrefix and maps ClientResponseError details", async () => {
    const fake = makeFakePb();
    const grants: OAuthGrant[] = [
      {
        id: "tok_1",
        client_id: "https://claude.ai/oauth/client.json",
        client_name: "Claude",
        resource: "https://api.example.com/mcp",
        scopes: ["notes:read"],
        access_expires: "2026-12-31T00:00:00Z",
        created: "2026-12-01T00:00:00Z",
      },
    ];
    const consentResult: ConsentResult = {
      decision: "approve",
      redirect_to: "https://claude.ai/api/mcp/auth_callback?code=abc&state=s1",
      issuer: "https://api.example.com",
    };

    fake.send.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (path.startsWith("/custom-oauth/request")) return SAMPLE_REQUEST;
      if (path === "/custom-oauth/consent" && options?.method === "POST") return consentResult;
      if (path === "/custom-oauth/grants" && !options?.method) return { grants };
      if (path === "/custom-oauth/grants/tok_1" && options?.method === "PATCH") return { id: "tok_1", label: "Work MacBook" };
      if (path === "/custom-oauth/grants/tok_1" && options?.method === "DELETE") return null;
      throw new ClientResponseError({
        status: 400,
        response: {
          error: "invalid_request",
          error_description: "Missing code_challenge parameter.",
          back: "https://claude.ai/connectors",
        },
      });
    });

    expect(DEFAULT_OAUTH_ROUTE_PREFIX).toBe("/oauth");
    const client = createPBOAuthClient(fake.pb, { routePrefix: "custom-oauth/" });

    await expect(client.getAuthorizeRequest("?client_id=https://claude.ai/oauth/client.json")).resolves.toEqual(
      SAMPLE_REQUEST,
    );
    await expect(
      client.submitConsent({
        decision: "approve",
        client_id: SAMPLE_REQUEST.client_id,
        redirect_uri: SAMPLE_REQUEST.redirect_uri,
        code_challenge: SAMPLE_REQUEST.code_challenge,
        code_challenge_method: "S256",
      }),
    ).resolves.toEqual(consentResult);
    await expect(client.listGrants()).resolves.toEqual(grants);
    await expect(client.renameGrant?.("tok_1", "Work MacBook")).resolves.toBe("Work MacBook");
    await expect(client.revokeGrant("tok_1")).resolves.toBeUndefined();

    fake.send.mockRejectedValueOnce(
      new ClientResponseError({
        status: 400,
        response: {
          error: "invalid_request",
          error_description: "Redirect URI mismatch.",
          back: "https://claude.ai/retry",
        },
      }),
    );

    try {
      await client.getAuthorizeRequest("client_id=bad");
      throw new Error("expected rejection");
    } catch (err) {
      expect(err).toBeInstanceOf(PBOAuthError);
      const oauthErr = err as PBOAuthError;
      expect(oauthErr.status).toBe(400);
      expect(oauthErr.code).toBe("invalid_request");
      expect(oauthErr.message).toBe("Redirect URI mismatch.");
      expect(oauthErr.back).toBe("https://claude.ai/retry");
    }
  });
});

describe("OAuthConsentCard", () => {
  it("pre-validates request before sign-in and renders safe back link only for http/https URLs", async () => {
    const fake = makeFakePb(null);
    fake.send.mockRejectedValueOnce(
      new ClientResponseError({
        status: 400,
        response: {
          error: "invalid_request",
          error_description: "PKCE is required.",
          back: "https://claude.ai/apps",
        },
      }),
    );
    const client = createPBOAuthClient(fake.pb);

    render(<OAuthConsentCard client={client} query="?client_id=x" />);
    expect(screen.getByRole("status").textContent).toContain("Checking connection request");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("PKCE is required.");
    const backLink = screen.getByRole("link", { name: "Back to claude.ai" });
    expect(backLink.getAttribute("href")).toBe("https://claude.ai/apps");
  });

  it("drops unsafe javascript: back links on request errors", async () => {
    const fake = makeFakePb(null);
    fake.send.mockRejectedValueOnce(
      new ClientResponseError({
        status: 400,
        response: {
          error: "invalid_request",
          error_description: "Invalid client.",
          back: "javascript:alert(1)",
        },
      }),
    );
    const client = createPBOAuthClient(fake.pb);

    render(<OAuthConsentCard client={client} query="?client_id=bad" />);
    await screen.findByRole("alert");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders inline AuthCard when signed out and transitions to consent after sign-in", async () => {
    const fake = makeFakePb(null);
    const client = createPBOAuthClient(fake.pb);

    render(<OAuthConsentCard client={client} query="?client_id=https://claude.ai/oauth/client.json" appName="Acme" />);

    expect(await screen.findByRole("heading", { name: "Sign in to connect Claude" })).toBeTruthy();
    expect(screen.getByText("Sign in to Acme to review permissions.")).toBeTruthy();

    fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(screen.getByLabelText("Password", { selector: "input" }), { target: { value: "supersecret" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Connect Claude" })).toBeTruthy();
  });

  it("shows verified badge, local redirect note, scope overrides, account switch, technical details, and submits Allow/Cancel", async () => {
    const fake = makeFakePb(USER_RECORD);
    const onRedirect = vi.fn();
    const localReq: AuthorizeRequestInfo = {
      ...SAMPLE_REQUEST,
      redirect_uri: "http://127.0.0.1:51234/callback",
      redirect_host: "127.0.0.1:51234",
      local_redirect: true,
    };

    fake.send.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path.startsWith("/oauth/request")) return localReq;
      if (path === "/oauth/consent" && opts?.method === "POST") {
        const body = opts.body as { decision: string };
        return {
          decision: body.decision,
          redirect_to:
            body.decision === "approve"
              ? "http://127.0.0.1:51234/callback?code=code_1&state=state-123"
              : "http://127.0.0.1:51234/callback?error=access_denied",
          issuer: localReq.issuer,
        };
      }
      if (path.endsWith("/methods")) {
        return {
          providers: {},
          email_password: true,
          signup: true,
          email_verification: false,
          password_reset: true,
        };
      }
      return {};
    });

    const client = createPBOAuthClient(fake.pb);

    render(
      <OAuthConsentCard
        client={client}
        query="?client_id=https://claude.ai/oauth/client.json&scope=notes:read%20notes:write"
        scopeLabels={{ "notes:read": { title: "View all notes", description: "Custom label override." } }}
        onRedirect={onRedirect}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Connect Claude" })).toBeTruthy();
    expect(screen.getByText("claude.ai").closest(".pbauth-oauth-host--verified")?.textContent).toBe(
      "Verified claude.ai",
    );
    expect(screen.queryByText(/Returns to/)).toBeNull();
    expect(screen.queryByText(/on this device/)).toBeNull();

    const scopeList = screen.getByRole("list", { name: "Claude will be able to" });
    expect(within(scopeList).getByText("View all notes")).toBeTruthy();
    expect(within(scopeList).getByText("Custom label override.")).toBeTruthy();
    expect(within(scopeList).getByText("Write notes")).toBeTruthy();
    expect(within(scopeList).queryByText("notes:read")).toBeNull();
    expect(screen.getByText("notes:read notes:write")).toBeTruthy();
    expect(document.querySelector(".pbauth-oauth-account__email")?.textContent).toBe("ada@example.com");

    expect(screen.getByText(localReq.client_id)).toBeTruthy();
    expect(screen.getByText(localReq.redirect_uri)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => {
      expect(onRedirect).toHaveBeenCalledWith("http://127.0.0.1:51234/callback?code=code_1&state=state-123");
    });
    expect(fake.send).toHaveBeenCalledWith(
      "/oauth/consent",
      expect.objectContaining({
        method: "POST",
        body: expect.objectContaining({
          decision: "approve",
          expected_user_id: "usr_1",
          scope: "notes:read notes:write",
        }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(onRedirect).toHaveBeenCalledWith("http://127.0.0.1:51234/callback?error=access_denied");
    });

    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    expect(fake.rawPb.authStore.clear).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("heading", { name: "Sign in to connect Claude" })).toBeTruthy();
  });

  it("names a remote redirect host only for clients not verified for it, and shows scope codes on request", async () => {
    const fake = makeFakePb(USER_RECORD);
    const dcrReq: AuthorizeRequestInfo = {
      ...SAMPLE_REQUEST,
      client_id: "dcr_0123456789abcdef",
      client_name: "Codex",
      client_host: undefined,
      redirect_uri: "https://sync.example.net/callback",
      redirect_host: "sync.example.net",
    };
    fake.send.mockImplementation(async (path: string) => (path.startsWith("/oauth/request") ? dcrReq : {}));
    const client = createPBOAuthClient(fake.pb);

    const { container } = render(
      <OAuthConsentCard client={client} query="?client_id=dcr" showScopeCodes appIcon={<svg data-testid="app" />} />,
    );

    expect(await screen.findByRole("heading", { name: "Connect Codex" })).toBeTruthy();
    expect(container.querySelector(".pbauth-client-logo--generic")).toBeTruthy();
    expect(container.querySelector(".pbauth-oauth-host--verified")).toBeNull();
    expect(screen.getByText("sync.example.net").closest("p")?.textContent).toBe("Returns to sync.example.net");
    expect(screen.getByTestId("app").closest(".pbauth-oauth-tile")).toBeTruthy();
    const scopeList = screen.getByRole("list", { name: "Codex will be able to" });
    expect(within(scopeList).getByText("notes:read")).toBeTruthy();
  });

  it("blocks unsafe redirect_to targets returned from consent endpoint", async () => {
    const fake = makeFakePb(USER_RECORD);
    const onRedirect = vi.fn();
    fake.send.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path.startsWith("/oauth/request")) return SAMPLE_REQUEST;
      if (path === "/oauth/consent" && opts?.method === "POST") {
        return { decision: "approve", redirect_to: "javascript:alert(1)", issuer: SAMPLE_REQUEST.issuer };
      }
      return {};
    });

    const client = createPBOAuthClient(fake.pb);
    render(<OAuthConsentCard client={client} query="?client_id=x" onRedirect={onRedirect} />);

    await screen.findByRole("heading", { name: "Connect Claude" });
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("unsafe redirect address");
    expect(onRedirect).not.toHaveBeenCalled();
  });

  it("supports custom renderSignIn when signed out and transitions to consent once authenticated", async () => {
    const fake = makeFakePb(null);
    fake.send.mockImplementation(async (path: string) => {
      if (path.startsWith("/oauth/request")) return SAMPLE_REQUEST;
      return {};
    });

    const client = createPBOAuthClient(fake.pb);
    render(
      <OAuthConsentCard
        client={client}
        query="?client_id=x"
        renderSignIn={({ clientLabel, onAuthenticated }) => (
          <div>
            <span>Custom login for {clientLabel}</span>
            <button type="button" onClick={() => onAuthenticated(USER_RECORD)}>
              Complete custom login
            </button>
          </div>
        )}
      />,
    );

    expect(await screen.findByText("Custom login for Claude")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Complete custom login" }));
    expect(await screen.findByRole("heading", { name: "Connect Claude" })).toBeTruthy();
  });
});

describe("ConnectedApps", () => {
  it("loads grants, retries after errors, shows empty state, and treats 404 revoke as removed", async () => {
    const fake = makeFakePb(USER_RECORD);
    const grants: OAuthGrant[] = [
      {
        id: "g1",
        client_id: "https://claude.ai/oauth/client.json",
        client_name: "Claude",
        resource: "https://api.example.com/mcp",
        scopes: ["notes:read"],
        access_expires: "2026-12-31T00:00:00Z",
        last_used_at: "2026-12-02T10:00:00Z",
        created: "2026-12-01T10:00:00Z",
      },
      {
        id: "g2",
        client_id: "dcr_local",
        client_name: "Custom CLI",
        client_host: "localhost",
        resource: "https://api.example.com/mcp",
        scopes: ["notes:write"],
        access_expires: "2026-12-31T00:00:00Z",
        created: "2026-12-01T10:00:00Z",
      },
    ];

    let attempt = 0;
    fake.send.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === "/oauth/grants" && !opts?.method) {
        attempt += 1;
        if (attempt === 1) {
          throw new ClientResponseError({ status: 500, response: { message: "Server offline" } });
        }
        return { grants };
      }
      if (path === "/oauth/grants/g1" && opts?.method === "DELETE") {
        return null;
      }
      if (path === "/oauth/grants/g2" && opts?.method === "DELETE") {
        throw new ClientResponseError({ status: 404, response: { error: "not_found" } });
      }
      return {};
    });

    const onRevoke = vi.fn();
    const client = createPBOAuthClient(fake.pb);
    render(
      <ConnectedApps client={client} scopeLabels={{ "notes:read": { title: "Read notes" } }} onRevoke={onRevoke} />,
    );

    expect(screen.getByRole("status").textContent).toContain("Loading connected apps");
    expect((await screen.findByRole("alert")).textContent).toContain("Server offline");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect((await screen.findByText("claude.ai")).closest(".pbauth-oauth-host--verified")?.textContent).toBe(
      "Verified claude.ai",
    );
    expect(document.querySelector('[data-grant="g1"] .pbauth-client-logo--claude')).toBeTruthy();
    expect(document.querySelector('[data-grant="g2"] .pbauth-client-logo--generic')).toBeTruthy();
    expect(screen.getByText("Custom CLI")).toBeTruthy();
    expect(screen.getByText("Read notes")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Revoke Claude" }));
    await waitFor(() => {
      expect(screen.queryByText("claude.ai")).toBeNull();
    });
    expect(onRevoke).toHaveBeenCalledWith("g1");
    expect(screen.getByRole("status").textContent).toContain("Revoked access for Claude.");

    fireEvent.click(screen.getByRole("button", { name: "Revoke Custom CLI" }));
    expect(await screen.findByText("No apps connected yet.")).toBeTruthy();
    expect(onRevoke).toHaveBeenCalledWith("g2");
  });

  it("invokes onGrantsLoaded and honors hideWhenEmpty when empty or populated", async () => {
    const fake = makeFakePb(USER_RECORD);
    const grants: OAuthGrant[] = [];
    fake.send.mockImplementation(async () => ({ grants }));

    const onGrantsLoaded = vi.fn();
    const client = createPBOAuthClient(fake.pb);
    const { container, rerender } = render(
      <ConnectedApps client={client} hideWhenEmpty onGrantsLoaded={onGrantsLoaded} />,
    );

    await waitFor(() => expect(onGrantsLoaded).toHaveBeenCalledWith([]));
    expect(container.innerHTML).toBe("");

    const loadedGrant: OAuthGrant = {
      id: "g9",
      client_id: "claude-connector",
      client_name: "Claude",
      resource: "https://api.example.com/mcp",
      scopes: ["mcp"],
      access_expires: "2026-12-31T00:00:00Z",
      created: "2026-12-01T10:00:00Z",
    };
    const fakeNonEmpty = makeFakePb(USER_RECORD);
    fakeNonEmpty.send.mockImplementation(async () => ({ grants: [loadedGrant] }));
    const onGrantsLoaded2 = vi.fn();
    rerender(
      <ConnectedApps client={createPBOAuthClient(fakeNonEmpty.pb)} hideWhenEmpty onGrantsLoaded={onGrantsLoaded2} />,
    );
    expect(await screen.findByText("Claude")).toBeTruthy();
    expect(onGrantsLoaded2).toHaveBeenCalledWith([loadedGrant]);
  });

  it("renames a grant inline, handles Escape cancel, resets to default name, and surfaces errors", async () => {
    const fake = makeFakePb(USER_RECORD);
    const grants: OAuthGrant[] = [
      {
        id: "g1",
        client_id: "akyon-cli",
        client_name: "AlCode Connect Command line",
        resource: "https://connect.example.test/connect",
        scopes: ["openid"],
        access_expires: "2026-12-31T00:00:00Z",
        created: "2026-12-01T10:00:00Z",
      },
    ];
    let failRename = false;
    fake.send.mockImplementation(async (path: string, opts?: { method?: string; body?: unknown }) => {
      if (path === "/oauth/grants" && !opts?.method) return { grants };
      if (path === "/oauth/grants/g1" && opts?.method === "PATCH") {
        if (failRename) throw new ClientResponseError({ status: 400, response: { error_description: "Label too long" } });
        const label = (opts.body as { label?: string } | undefined)?.label ?? "";
        return { id: "g1", label: label.trim() };
      }
      return {};
    });

    const onRename = vi.fn();
    const client = createPBOAuthClient(fake.pb);
    render(<ConnectedApps client={client} onRename={onRename} />);

    const renameTrigger = await screen.findByRole("button", { name: "Rename AlCode Connect Command line" });
    fireEvent.click(renameTrigger);
    const input = screen.getByRole("textbox", { name: "Name for AlCode Connect Command line" });
    fireEvent.change(input, { target: { value: "akyon-server" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename AlCode Connect Command line" }));

    fireEvent.click(screen.getByRole("button", { name: "Rename AlCode Connect Command line" }));
    const editInput = screen.getByRole("textbox", { name: "Name for AlCode Connect Command line" });
    fireEvent.change(editInput, { target: { value: "  akyon-server  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("akyon-server")).toBeTruthy();
    expect(fake.send).toHaveBeenCalledWith("/oauth/grants/g1", {
      method: "PATCH",
      body: { label: "  akyon-server  " },
      requestKey: null,
    });
    expect(screen.getByText("AlCode Connect Command line")).toBeTruthy();
    expect(onRename).toHaveBeenCalledWith("g1", "akyon-server");
    expect(screen.getByRole("status").textContent).toContain("Renamed to akyon-server.");

    failRename = true;
    fireEvent.click(screen.getByRole("button", { name: "Rename akyon-server" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "\takyon-server\t" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Label too long");
    expect(fake.send).toHaveBeenCalledWith("/oauth/grants/g1", {
      method: "PATCH",
      body: { label: "\takyon-server\t" },
      requestKey: null,
    });
    const retryInput = screen.getByRole("textbox");
    expect(document.activeElement).toBe(retryInput);
    fireEvent.keyDown(retryInput, { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Rename akyon-server" }));

    failRename = false;
    fireEvent.click(screen.getByRole("button", { name: "Rename akyon-server" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("Reset name to AlCode Connect Command line.");
    expect(onRename).toHaveBeenCalledWith("g1", "");
  });

  it("hides rename controls when renameGrant is absent and forwards device label", async () => {
    const fake = makeFakePb(USER_RECORD);
    fake.send.mockImplementation(async (path: string, opts?: { method?: string }) => {
      if (path === "/oauth/grants" && !opts?.method) {
        return {
          grants: [
            {
              id: "g1",
              client_id: "akyon-cli",
              client_name: "AlCode Connect Command line",
              resource: "https://connect.example.test/connect",
              scopes: ["openid"],
              access_expires: "2026-12-31T00:00:00Z",
              created: "2026-12-01T10:00:00Z",
            },
          ],
        };
      }
      return {};
    });
    const fullClient = createPBOAuthClient(fake.pb);
    await fullClient.decideDevice(
      "ABCDE-12345",
      {
        request_id: "r1",
        expected_user_id: USER_RECORD.id,
        client_id: "akyon-cli",
        client_name: "AlCode Connect Command line",
        resource: "https://connect.example.test/connect",
        scopes: ["openid"],
      },
      "approve",
      { label: "work-mac" },
    );
    expect(fake.send).toHaveBeenCalledWith("/oauth/device/consent", {
      method: "POST",
      body: {
        user_code: "ABCDE-12345",
        request_id: "r1",
        expected_user_id: USER_RECORD.id,
        decision: "approve",
        label: "work-mac",
      },
      requestKey: null,
    });

    const { renameGrant: _unused, ...clientWithoutRename } = fullClient;
    render(<ConnectedApps client={clientWithoutRename} />);
    await screen.findByText("AlCode Connect Command line");
    expect(screen.queryByRole("button", { name: /^Rename / })).toBeNull();
  });
});

describe("MCPSetupCard", () => {
  it("copies MCP URL and client snippets, warns on loopback URLs, and supports keyboard tab navigation", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    render(<MCPSetupCard mcpUrl="http://localhost:8090/mcp" serverName="Acme Notes" />);

    expect(screen.getByText("http://localhost:8090/mcp")).toBeTruthy();
    expect(screen.getByText("Needs a public HTTPS URL.")).toBeTruthy();

    const claudeLink = screen.getByRole("link", { name: "Add Acme Notes to Claude" });
    const parsedClaude = new URL(claudeLink.getAttribute("href")!);
    expect(parsedClaude.searchParams.get("connectorName")).toBe("Acme Notes");
    expect(parsedClaude.searchParams.get("connectorUrl")).toBe("http://localhost:8090/mcp");

    fireEvent.click(screen.getByRole("button", { name: "Copy URL" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("http://localhost:8090/mcp"));
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Copied: http://localhost:8090/mcp");

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(8);
    expect(tabs.map((tab) => tab.querySelector(".pbauth-client-logo")?.classList[2])).toEqual([
      "pbauth-client-logo--claude",
      "pbauth-client-logo--chatgpt",
      "pbauth-client-logo--claude-code",
      "pbauth-client-logo--codex",
      "pbauth-client-logo--vscode",
      "pbauth-client-logo--grok-build",
      "pbauth-client-logo--antigravity",
      "pbauth-client-logo--alcode",
    ]);

    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(screen.getByRole("link", { name: "Open ChatGPT Plugins" }).getAttribute("href")).toBe(
      "https://chatgpt.com/plugins",
    );

    fireEvent.keyDown(tabs[1], { key: "ArrowLeft" });
    expect(screen.getByRole("link", { name: "Add Acme Notes to Claude" })).toBeTruthy();

    fireEvent.keyDown(tabs[0], { key: "End" });
    expect(screen.queryByRole("button", { name: "Copy AlCode setup" })).toBeNull();
    const alcodeLink = screen.getByRole("link", { name: "Add Acme Notes to AlCode" });
    expect(alcodeLink.getAttribute("href")).toBe(
      "t3code://mcp/install?name=acme-notes&url=http%3A%2F%2Flocalhost%3A8090%2Fmcp",
    );
    expect(alcodeLink.hasAttribute("target")).toBe(false);

    fireEvent.keyDown(tabs[7], { key: "Home" });
    expect(screen.getByRole("link", { name: "Add Acme Notes to Claude" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "VS Code" }));
    expect(screen.getByRole("tabpanel").textContent).toContain('"type": "http"');
    const vscodeLink = screen.getByRole("link", { name: "Add Acme Notes to VS Code" });
    const vscodeHref = vscodeLink.getAttribute("href")!;
    expect(vscodeHref.startsWith("vscode:mcp/install?")).toBe(true);
    expect(JSON.parse(decodeURIComponent(vscodeHref.split("?")[1]))).toEqual({
      name: "acme-notes",
      type: "http",
      url: "http://localhost:8090/mcp",
    });
    expect(vscodeLink.hasAttribute("target")).toBe(false);
    expect(screen.queryByText("Needs a public HTTPS URL.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy VS Code setup" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        JSON.stringify({ servers: { "acme-notes": { type: "http", url: "http://localhost:8090/mcp" } } }, null, 2),
      ),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(screen.getByRole("tabpanel").textContent).toContain("codex mcp add acme-notes");
    expect(screen.queryByText("Needs a public HTTPS URL.")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Antigravity" }));
    expect(screen.getByRole("tabpanel").textContent).toContain('agy mcp add acme-notes "http://localhost:8090/mcp"');

    fireEvent.click(screen.getByRole("tab", { name: "Grok Build" }));
    expect(screen.getByRole("tabpanel").textContent).toContain("~/.cursor/mcp.json");
    const grokHref = screen.getByRole("link", { name: "Add Acme Notes to Grok Build" }).getAttribute("href")!;
    expect(grokHref.startsWith("cursor://anysphere.cursor-deeplink/mcp/install?")).toBe(true);
    const grokParams = new URLSearchParams(grokHref.split("?")[1]);
    expect(grokParams.get("name")).toBe("acme-notes");
    expect(JSON.parse(atob(grokParams.get("config")!))).toEqual({ url: "http://localhost:8090/mcp" });

    fireEvent.click(screen.getByRole("tab", { name: "Claude Code" }));
    expect(screen.getByRole("tabpanel").textContent).toContain(
      "claude mcp add --scope user --transport http acme-notes",
    );
  });

  it("keeps a server address with non-Latin letters intact in the Grok Build link", () => {
    const mcpUrl = "https://örnek.şirket.com/mcp";
    render(<MCPSetupCard mcpUrl={mcpUrl} defaultClient="grok-build" />);
    const href = screen.getByRole("link", { name: "Add MCP Server to Grok Build" }).getAttribute("href")!;
    const config = atob(new URLSearchParams(href.split("?")[1]).get("config")!);
    expect(JSON.parse(new TextDecoder().decode(Uint8Array.from(config, (c) => c.charCodeAt(0))))).toEqual({
      url: mcpUrl,
    });
  });

  it("keeps a URL with its own query whole in the AlCode link", () => {
    render(<MCPSetupCard mcpUrl="https://notes.example.com/mcp?team=a&b=1" serverSlug="My Notes" defaultClient="alcode" />);
    const params = new URLSearchParams(screen.getByRole("link").getAttribute("href")!.split("?")[1]);
    expect([...params]).toEqual([
      ["name", "My Notes"],
      ["url", "https://notes.example.com/mcp?team=a&b=1"],
    ]);
  });

  it.each([
    ["http://[::1]:8090/mcp", true],
    ["http://LOCALHOST/mcp", true],
    ["http://box.local/mcp", true],
    ["not a url", true],
  ])("shows the public HTTPS note for %s: %s", (mcpUrl, local) => {
    render(<MCPSetupCard mcpUrl={mcpUrl} serverName="Notes" />);
    expect(!!screen.queryByText("Needs a public HTTPS URL.")).toBe(local);
  });

  it("links to the server's own ChatGPT plugin page when it has one", () => {
    const href = "https://chatgpt.com/plugins/plugin_example";
    render(
      <MCPSetupCard
        mcpUrl="https://notes.example.com/mcp"
        serverName="Notes"
        defaultClient="chatgpt"
        chatgptPluginUrl={href}
      />,
    );
    expect(screen.getByRole("link", { name: "Add Notes to ChatGPT" }).getAttribute("href")).toBe(href);
    expect(screen.queryByText(/Add custom MCP server/)).toBeNull();
  });

  it("does not display Copied when clipboard write rejects", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("clipboard blocked");
    });
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    render(<MCPSetupCard mcpUrl="https://notes.example.com/mcp" serverName="Notes" defaultClient="grok-build" />);
    expect(screen.queryByText("Needs a public HTTPS URL.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Copy Grok Build setup" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(screen.queryByText("Copied")).toBeNull();
    expect(screen.getByRole("button", { name: "Copy Grok Build setup" }).textContent).toBe("Copy");
  });

  it("calls onCopy with the copied key and the selected client", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn(async () => undefined) } });
    const onCopy = vi.fn();
    render(
      <MCPSetupCard mcpUrl="https://notes.example.com/mcp" serverName="Notes" defaultClient="codex" onCopy={onCopy} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy Codex setup" }));
    await waitFor(() => expect(onCopy).toHaveBeenCalledWith("codex", "codex"));

    fireEvent.click(screen.getByRole("button", { name: "Copy URL" }));
    await waitFor(() => expect(onCopy).toHaveBeenCalledWith("url", "codex"));
  });

  it("localizes OAuthConsentCard, ConnectedApps, and MCPSetupCard with RTL support", async () => {
    const fake = makeFakePb(USER_RECORD);
    const grants: OAuthGrant[] = [
      {
        id: "g1",
        client_id: "https://claude.ai/oauth/client.json",
        client_name: "Claude",
        resource: "https://api.example.com/mcp",
        scopes: ["notes:read"],
        access_expires: "2026-12-31T00:00:00Z",
        created: "2026-12-01T10:00:00Z",
      },
    ];
    fake.send.mockImplementation(async (path: string) => {
      if (path.startsWith("/oauth/request")) return SAMPLE_REQUEST;
      if (path === "/oauth/grants") return { grants };
      return {};
    });
    const oauthClient = createPBOAuthClient(fake.pb);

    const { container, rerender } = render(
      <PBAuthProvider locale={ar}>
        <OAuthConsentCard client={oauthClient} query="?client_id=x" />
        <ConnectedApps client={oauthClient} />
        <MCPSetupCard mcpUrl="https://notes.example.com/mcp" serverName="Notes" />
      </PBAuthProvider>,
    );

    expect(await screen.findByRole("button", { name: ar.oauth!.allowButton })).toBeTruthy();
    const sections = container.querySelectorAll("section[dir='rtl']");
    expect(sections).toHaveLength(3);
    expect(screen.getByRole("heading", { name: ar.oauth!.connectedAppsTitle })).toBeTruthy();
    expect(screen.getByRole("heading", { name: ar.oauth!.mcpSetupTitle })).toBeTruthy();

    // RTL tab navigation flips ArrowLeft / ArrowRight
    const tabs = screen.getAllByRole("tab");
    fireEvent.keyDown(tabs[0], { key: "ArrowLeft" });
    expect(screen.getByRole("link", { name: ar.oauth!.openChatGPTPluginsButton })).toBeTruthy();

    rerender(
      <PBAuthProvider locale={tr}>
        <OAuthConsentCard client={oauthClient} query="?client_id=x" messages={{ allowButton: "Onayla" }} />
      </PBAuthProvider>,
    );
    expect(await screen.findByRole("button", { name: "Onayla" })).toBeTruthy();
  });
});
