import type { RecordModel } from "pocketbase";
import type { PBAuthClientOptions } from "../client";
import type { PBAuthClient } from "../types";

export type OAuthScopeDetail = {
  name: string;
  title?: string;
  description?: string;
  default?: boolean;
};

export type AuthorizeRequestInfo = {
  client_id: string;
  client_name: string;
  client_host?: string;
  client_uri?: string;
  redirect_uri: string;
  redirect_host: string;
  local_redirect: boolean;
  code_challenge: string;
  code_challenge_method: string;
  resource: string;
  scopes: string[];
  scope_details?: OAuthScopeDetail[];
  state?: string;
  issuer: string;
};

export type ConsentDecision = "approve" | "deny";

export type DeviceAuthorization = Pick<AuthorizeRequestInfo, "client_id" | "client_name" | "resource" | "scopes" | "scope_details"> & {
  request_id: string;
  expected_user_id: string;
  label?: string;
};

export type DeviceConsentClient = {
  previewDevice(userCode: string): Promise<DeviceAuthorization>;
  decideDevice(
    userCode: string,
    request: DeviceAuthorization,
    decision: ConsentDecision,
    opts?: { label?: string },
  ): Promise<void>;
};

export type ConsentInput = {
  decision: ConsentDecision;
  expected_user_id?: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  resource?: string;
  scope?: string;
  state?: string;
};

export type ConsentResult = {
  decision: ConsentDecision;
  redirect_to: string;
  issuer: string;
  scopes?: string[];
  resource?: string;
};

export type OAuthGrant = {
  id: string;
  client_id: string;
  client_name: string;
  label?: string;
  client_host?: string;
  resource: string;
  scopes: string[];
  access_expires: string;
  refresh_expires?: string;
  last_used_at?: string;
  created: string;
};

export type PBOAuthClientOptions = {
  routePrefix?: string;
  pbAuth?: PBAuthClient;
  pbAuthOptions?: PBAuthClientOptions;
};

/** MCP_CLIENTS lists every MCP client in the order the setup card shows them. */
export const MCP_CLIENTS = [
  "claude",
  "chatgpt",
  "claude-code",
  "codex",
  "vscode",
  "grok-build",
  "antigravity",
  "t3-code",
] as const;

export type MCPClientId = (typeof MCP_CLIENTS)[number];

export type PBOAuthClient = {
  readonly pbAuth: PBAuthClient;
  currentUser(): RecordModel | null;
  clearAuth(): void;
  subscribeAuth(listener: (user: RecordModel | null) => void): () => void;
  getAuthorizeRequest(query: string | URLSearchParams, signal?: AbortSignal): Promise<AuthorizeRequestInfo>;
  submitConsent(input: ConsentInput): Promise<ConsentResult>;
  listGrants(signal?: AbortSignal): Promise<OAuthGrant[]>;
  renameGrant?(id: string, label: string): Promise<string>;
  revokeGrant(id: string): Promise<void>;
};
