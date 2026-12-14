import type { AuthorizeRequestInfo, MCPClientId } from "./types";

/** VENDOR_HOSTS groups the verified client hosts by vendor, so a redirect between one vendor's hosts stays trusted. */
const VENDOR_HOSTS = {
  claude: ["claude.ai", "claude.com"],
  openai: ["chatgpt.com", "openai.com"],
} as const;

export const VERIFIED_OAUTH_HOSTS: ReadonlySet<string> = new Set(Object.values(VENDOR_HOSTS).flat());

export type VerifiedClientKind = MCPClientId | "generic";

/** PREDEFINED_CLIENT_KINDS maps the server's built-in connector IDs, which dynamic registration can never issue. */
const PREDEFINED_CLIENT_KINDS: ReadonlyMap<string, VerifiedClientKind> = new Map<string, VerifiedClientKind>([
  ["claude-connector", "claude"],
  ["chatgpt-connector", "chatgpt"],
]);

/** CLIENT_LABELS names every MCP client. */
export const CLIENT_LABELS: Readonly<Record<MCPClientId, string>> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  "claude-code": "Claude Code",
  codex: "Codex",
  vscode: "VS Code",
  "grok-build": "Grok Build",
  antigravity: "Antigravity",
  "t3-code": "T3 Code",
};

export type VerifiedClientInfo = {
  verified: boolean;
  host: string;
  label: string;
  kind: VerifiedClientKind;
};

/** safeHttpUrl returns a parsed URL only when its protocol is http or https. */
export function safeHttpUrl(raw?: string): URL | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

/** vendorOf names the vendor that owns a host or one of its subdomains. */
function vendorOf(host: string): keyof typeof VENDOR_HOSTS | undefined {
  return (Object.keys(VENDOR_HOSTS) as (keyof typeof VENDOR_HOSTS)[]).find((vendor) =>
    VENDOR_HOSTS[vendor].some((known) => host === known || host.endsWith(`.${known}`)),
  );
}

export function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1";
}

/**
 * resolveVerifiedClient derives the display label, verified host status and client kind.
 *
 * A brand kind comes only from a verified client ID host or a predefined connector ID, never from `client_name`
 * alone, so a dynamically registered app named "Codex" keeps the neutral `generic` mark. On a verified host the name
 * only picks between products of that vendor (ChatGPT or Codex, Claude or Claude Code).
 */
export function resolveVerifiedClient(input: {
  client_id: string;
  client_name?: string;
  client_host?: string;
}): VerifiedClientInfo {
  const parsed = safeHttpUrl(input.client_id);
  let host = "";
  if (parsed && (parsed.protocol === "https:" || isLoopbackHost(parsed.hostname))) {
    host = parsed.hostname.toLowerCase();
  } else if (input.client_host) {
    const fallback = safeHttpUrl(`https://${input.client_host}`);
    if (fallback && fallback.hostname.toLowerCase() === input.client_host.toLowerCase()) {
      host = fallback.hostname.toLowerCase();
    }
  }

  const verified = !!host && VERIFIED_OAUTH_HOSTS.has(host);
  let kind: VerifiedClientKind = PREDEFINED_CLIENT_KINDS.get(input.client_id) ?? "generic";
  const vendor = verified ? vendorOf(host) : undefined;
  if (vendor === "openai") {
    kind = /\bcodex\b/i.test(input.client_name ?? "") || /codex/i.test(input.client_id) ? "codex" : "chatgpt";
  } else if (vendor === "claude") {
    kind = /claude[\s-]*code/i.test(`${input.client_id} ${input.client_name ?? ""}`) ? "claude-code" : "claude";
  }
  const label =
    input.client_name?.trim() ||
    (CLIENT_LABELS as Partial<Record<VerifiedClientKind, string>>)[kind] ||
    host ||
    input.client_id;

  return { verified, host, label, kind };
}

/**
 * shouldShowRedirectDestination names a remote redirect host unless the verified client's own vendor owns it, so
 * claude.ai returning to claude.com or chatgpt.com returning to chat.openai.com shows no extra line.
 */
export function shouldShowRedirectDestination(info: AuthorizeRequestInfo, resolved: VerifiedClientInfo): boolean {
  const redirectHost = info.redirect_host.toLowerCase();
  if (info.local_redirect || !redirectHost) return false;
  return !resolved.verified || vendorOf(redirectHost) !== vendorOf(resolved.host);
}
