export const VERIFIED_OAUTH_HOSTS: ReadonlySet<string> = new Set([
  "claude.ai",
  "claude.com",
  "chatgpt.com",
  "openai.com",
]);

export type VerifiedClientKind = "claude" | "chatgpt" | "generic";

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

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]" || lower === "::1";
}

/** resolveVerifiedClient derives display label, verified host badge status, and client kind. */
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
  const kind: VerifiedClientKind =
    host === "claude.ai" || host === "claude.com"
      ? "claude"
      : host === "chatgpt.com" || host === "openai.com"
        ? "chatgpt"
        : "generic";
  const fallbackLabel = kind === "claude" ? "Claude" : kind === "chatgpt" ? "ChatGPT" : host || input.client_id;
  const label = input.client_name?.trim() || fallbackLabel;

  return { verified, host, label, kind };
}
