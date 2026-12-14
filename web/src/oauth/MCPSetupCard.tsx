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
 * MCPSetupCard renders a copyable MCP server URL above a client switcher with official logos: a one-click link for
 * Claude and ChatGPT, and a copyable command or config for Claude Code, Codex, VS Code, Grok Build, Antigravity and
 * T3 Code.
 */
export function MCPSetupCard({
  mcpUrl,
  serverName = "MCP Server",
  serverSlug,
  theme = "auto",
  title,
  defaultClient = "claude",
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

  const webLinks: Partial<Record<MCPClientId, { href: string; label: string; hint?: string }>> = {
    claude: {
      href: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(serverName)}&connectorUrl=${encodeURIComponent(mcpUrl)}`,
      label: formatMessage(o.addToClaudeButton, { serverName }),
    },
    chatgpt: { href: "https://chatgpt.com/plugins", label: o.openChatGPTPluginsButton, hint: o.chatgptHint },
  };
  const webLink = webLinks[selected];

  const snippets: Partial<Record<MCPClientId, { hint?: string; code: string }>> = {
    "claude-code": {
      code: `claude mcp add --scope user --transport http ${slug} "${mcpUrl}"\nclaude mcp login ${slug}`,
    },
    codex: { code: `codex mcp add ${slug} --url "${mcpUrl}"\ncodex mcp login ${slug}` },
    vscode: {
      hint: o.snippetHintVSCode,
      code: JSON.stringify({ servers: { [slug]: { type: "http", url: mcpUrl } } }, null, 2),
    },
    "grok-build": {
      hint: o.snippetHintGrokBuild,
      code: JSON.stringify({ mcpServers: { [slug]: { url: mcpUrl } } }, null, 2),
    },
    antigravity: { hint: o.snippetHintAntigravity, code: `agy mcp add ${slug} "${mcpUrl}"` },
    "t3-code": {
      hint: o.snippetHintT3Code,
      code: JSON.stringify({ name: slug, server: { url: mcpUrl } }, null, 2),
    },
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
          {webLink ? (
            <>
              <a
                className="pbauth-button pbauth-button--primary"
                href={webLink.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="pbauth-oauth-cta__mark" aria-hidden="true">
                  <ClientLogo kind={selected} theme="light" />
                </span>
                {webLink.label}
              </a>
              {webLink.hint ? <p className="pbauth-note">{webLink.hint}</p> : null}
              {localUrl ? <p className="pbauth-note">{o.publicHttpsRequiredNote}</p> : null}
            </>
          ) : snippet ? (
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
