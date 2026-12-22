import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatMessage, usePBAuthLocale, type PBAuthLocaleProps, type PBOAuthMessages } from "../i18n";
import type { Theme } from "../types";
import { ClientLogo } from "./ClientLogo";
import { MCP_CLIENTS, type MCPClientId } from "./types";
import { CLIENT_LABELS, isLoopbackHost, safeHttpUrl } from "./verifiedClient";

export type MCPSetupCardProps = {
  mcpUrl: string;
  serverName?: string;
  serverSlug?: string;
  theme?: Theme;
  title?: string;
  defaultClient?: MCPClientId;
  /** The server's own page in the ChatGPT plugin directory. Without it, the ChatGPT tab explains how to add the URL. */
  chatgptPluginUrl?: string;
  onCopy?: (key: string, client: MCPClientId) => void;
} & PBAuthLocaleProps<PBOAuthMessages>;

function slugifyServerName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "mcp-server";
}

function isLocalMcpUrl(rawUrl: string): boolean {
  const host = safeHttpUrl(rawUrl)?.hostname;
  return !host || isLoopbackHost(host) || host.endsWith(".local");
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * MCPSetupCard renders a copyable MCP server URL above a client switcher with official logos: an install link for
 * Claude, ChatGPT, VS Code, Grok Build and AlCode, and a copyable command or config for every client but Claude, ChatGPT
 * and AlCode.
 */
export function MCPSetupCard({
  mcpUrl,
  serverName = "MCP Server",
  serverSlug,
  theme = "auto",
  title,
  defaultClient = "claude",
  chatgptPluginUrl,
  onCopy,
  locale,
  dir,
  messages,
}: MCPSetupCardProps): ReactNode {
  const id = useId();
  const { dir: resolvedDir, oauth: o } = usePBAuthLocale({ locale, dir, oauth: messages });
  const [selected, setSelected] = useState<MCPClientId>(defaultClient);
  const [copied, setCopied] = useState<{ key: string; label: string } | null>(null);

  const slug = serverSlug?.trim() || slugifyServerName(serverName);
  const localUrl = isLocalMcpUrl(mcpUrl);

  const vscodeServer = { type: "http", url: mcpUrl };
  const grokBuildServer = { url: mcpUrl };
  // btoa takes Latin-1 only, so a URL with other letters goes in as UTF-8 bytes
  const grokBuildConfig = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(grokBuildServer))));
  const installLinks: Partial<Record<MCPClientId, { href: string; label?: string; hint?: string }>> = {
    claude: {
      href: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(serverName)}&connectorUrl=${encodeURIComponent(mcpUrl)}`,
    },
    chatgpt: chatgptPluginUrl
      ? { href: chatgptPluginUrl }
      : { href: "https://chatgpt.com/plugins", label: o.openChatGPTPluginsButton, hint: o.chatgptHint },
    vscode: {
      href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: slug, ...vscodeServer }))}`,
    },
    // Grok Build kept the `cursor://` scheme and handler id it registered as Cursor
    "grok-build": {
      href: `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(slug)}&config=${encodeURIComponent(grokBuildConfig)}`,
    },
    // AlCode is a fork of T3 Code and kept its `t3code://` scheme
    alcode: {
      href: `t3code://mcp/install?name=${encodeURIComponent(slug)}&url=${encodeURIComponent(mcpUrl)}`,
    },
  };
  const installLink = installLinks[selected];
  // An app's own scheme opens the installed app, so it stays in this tab and works with a local URL
  const website = installLink?.href.startsWith("https:");

  const snippets: Partial<Record<MCPClientId, { hint?: string; code: string }>> = {
    "claude-code": {
      code: `claude mcp add --scope user --transport http ${slug} "${mcpUrl}"\nclaude mcp login ${slug}`,
    },
    codex: { code: `codex mcp add ${slug} --url "${mcpUrl}"\ncodex mcp login ${slug}` },
    vscode: {
      hint: o.snippetHintVSCode,
      code: JSON.stringify({ servers: { [slug]: vscodeServer } }, null, 2),
    },
    "grok-build": {
      hint: o.snippetHintGrokBuild,
      code: JSON.stringify({ mcpServers: { [slug]: grokBuildServer } }, null, 2),
    },
    antigravity: { hint: o.snippetHintAntigravity, code: `agy mcp add ${slug} "${mcpUrl}"` },
  };
  const snippet = snippets[selected];

  const select = (client: MCPClientId) => {
    setSelected(client);
    setCopied(null);
  };

  const copy = async (key: string, value: string, label: string) => {
    if (await copyToClipboard(value)) {
      setCopied({ key, label });
      onCopy?.(key, selected);
    }
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const forward = resolvedDir === "rtl" ? "ArrowLeft" : "ArrowRight";
    const backward = resolvedDir === "rtl" ? "ArrowRight" : "ArrowLeft";
    let next = -1;
    if (event.key === forward) next = (index + 1) % MCP_CLIENTS.length;
    else if (event.key === backward) next = (index - 1 + MCP_CLIENTS.length) % MCP_CLIENTS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = MCP_CLIENTS.length - 1;
    if (next >= 0) {
      event.preventDefault();
      select(MCP_CLIENTS[next]);
      document.getElementById(`${id}-tab-${MCP_CLIENTS[next]}`)?.focus();
    }
  };

  return (
    <section
      className="pbauth pbauth-card pbauth-linked pbauth-oauth-setup"
      data-pbauth-theme={theme}
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-linked__header">
        <h2 className="pbauth-card__title" id={`${id}-title`}>
          {title ?? o.mcpSetupTitle}
        </h2>
      </header>

      <div className="pbauth-card__body">
        <div className="pbauth-oauth-urlrow">
          <code className="pbauth-oauth-urlrow__code" translate="no" dir="ltr">
            {mcpUrl}
          </code>
          <button
            type="button"
            className="pbauth-button pbauth-button--secondary pbauth-oauth-copy"
            aria-label={copied?.key === "url" ? undefined : o.copyUrlButton}
            onClick={() => void copy("url", mcpUrl, mcpUrl)}
          >
            {copied?.key === "url" ? o.copiedButton : o.copyButton}
          </button>
        </div>

        <div className="pbauth-oauth-tabs" role="tablist" aria-label={o.mcpClientTabsLabel}>
          {MCP_CLIENTS.map((client, index) => {
            const active = selected === client;
            return (
              <button
                key={client}
                id={`${id}-tab-${client}`}
                type="button"
                role="tab"
                className={`pbauth-oauth-tab${active ? " pbauth-oauth-tab--active" : ""}`}
                aria-selected={active}
                aria-controls={`${id}-panel`}
                tabIndex={active ? 0 : -1}
                translate="no"
                onKeyDown={(e) => onTabKeyDown(e, index)}
                onClick={() => select(client)}
              >
                <ClientLogo kind={client} theme={theme} />
                {CLIENT_LABELS[client]}
              </button>
            );
          })}
        </div>

        <div
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${selected}`}
          className="pbauth-oauth-panel"
        >
          {installLink ? (
            <>
              <a
                className="pbauth-button pbauth-button--primary"
                href={installLink.href}
                {...(website ? { target: "_blank", rel: "noopener noreferrer" } : {})}
              >
                <span className="pbauth-oauth-cta__mark" aria-hidden="true">
                  <ClientLogo kind={selected} theme="light" />
                </span>
                {installLink.label ??
                  formatMessage(o.addToClientButton, { serverName, client: CLIENT_LABELS[selected] })}
              </a>
              {installLink.hint ? <p className="pbauth-note">{installLink.hint}</p> : null}
              {website && localUrl ? <p className="pbauth-note">{o.publicHttpsRequiredNote}</p> : null}
            </>
          ) : null}
          {snippet ? (
            <>
              {snippet.hint ? <p className="pbauth-note">{snippet.hint}</p> : null}
              <div className="pbauth-oauth-snippet">
                <pre translate="no" dir="ltr">
                  <code>{snippet.code}</code>
                </pre>
                <button
                  type="button"
                  className="pbauth-button pbauth-button--secondary pbauth-oauth-copy"
                  aria-label={
                    copied?.key === selected
                      ? undefined
                      : formatMessage(o.copySetupLabel, { client: CLIENT_LABELS[selected] })
                  }
                  onClick={() => void copy(selected, snippet.code, CLIENT_LABELS[selected])}
                >
                  {copied?.key === selected ? o.copiedButton : o.copyButton}
                </button>
              </div>
            </>
          ) : null}
        </div>

        <span className="pbauth-sr-only" role="status" aria-live="polite">
          {copied ? `${o.copiedButton}: ${copied.label}` : ""}
        </span>
      </div>
    </section>
  );
}
