import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Theme } from "../types";
import type { MCPClientId } from "./types";
import { safeHttpUrl } from "./verifiedClient";

export type MCPSetupCardProps = {
  mcpUrl: string;
  serverName?: string;
  serverSlug?: string;
  theme?: Theme;
  title?: string;
  description?: ReactNode;
  defaultClient?: MCPClientId;
  onCopy?: (key: string, client: MCPClientId) => void;
  docsHref?: string;
  docsLabel?: string;
};

type ClientTab = {
  id: MCPClientId;
  label: string;
};

const CLIENT_TABS: readonly ClientTab[] = [
  { id: "claude", label: "Claude" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex CLI" },
  { id: "vscode", label: "VS Code" },
  { id: "cursor", label: "Cursor" },
  { id: "gemini", label: "Gemini CLI" },
  { id: "t3-code", label: "T3 Code" },
];

function slugifyServerName(name: string): string {
  const cleaned = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || "mcp-server";
}

function isLocalMcpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return (
      host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host.endsWith(".local")
    );
  } catch {
    return true;
  }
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

function safeDocsHref(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) {
    return trimmed;
  }
  return safeHttpUrl(trimmed)?.href ?? null;
}

/**
 * MCPSetupCard renders a copyable MCP server URL alongside an interactive client switcher
 * for Claude, ChatGPT, Claude Code, Codex CLI, VS Code, Cursor, Gemini CLI, and T3 Code.
 */
export function MCPSetupCard({
  mcpUrl,
  serverName = "MCP Server",
  serverSlug,
  theme = "auto",
  title = "Connect an AI client",
  description = "Copy your MCP server URL or pick a client for setup instructions.",
  defaultClient = "claude",
  onCopy,
  docsHref,
  docsLabel = "MCP guide",
}: MCPSetupCardProps): ReactNode {
  const id = useId();
  const [selected, setSelected] = useState<MCPClientId>(defaultClient);
  const [copiedKey, setCopiedKey] = useState<string>("");

  const slug = serverSlug?.trim() || slugifyServerName(serverName);
  const localUrl = isLocalMcpUrl(mcpUrl);
  const docsUrl = safeDocsHref(docsHref);
  const claudeConnectHref = `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(serverName)}&connectorUrl=${encodeURIComponent(mcpUrl)}`;
  const chatgptPluginsHref = "https://chatgpt.com/plugins";

  const copy = async (key: string, value: string) => {
    if (await copyToClipboard(value)) {
      setCopiedKey(key);
      onCopy?.(key, selected);
    }
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % CLIENT_TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + CLIENT_TABS.length) % CLIENT_TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = CLIENT_TABS.length - 1;
    if (next >= 0) {
      event.preventDefault();
      const target = CLIENT_TABS[next].id;
      setSelected(target);
      setCopiedKey("");
      document.getElementById(`${id}-tab-${target}`)?.focus();
    }
  };

  const snippetForClient = (): { hint: string; code: string; copyLabel: string } | null => {
    switch (selected) {
      case "claude-code":
        return {
          hint: "Run these commands in your terminal, then sign in when your browser opens:",
          code: `claude mcp add --scope user --transport http ${slug} "${mcpUrl}"\nclaude mcp login ${slug}`,
          copyLabel: "Copy Claude Code commands",
        };
      case "codex":
        return {
          hint: "Run these commands in your terminal, then approve sign-in in your browser:",
          code: `codex mcp add ${slug} --url "${mcpUrl}"\ncodex mcp login ${slug}`,
          copyLabel: "Copy Codex CLI commands",
        };
      case "vscode":
        return {
          hint: "Add this entry to .vscode/mcp.json in your workspace:",
          code: JSON.stringify({ servers: { [slug]: { type: "http", url: mcpUrl } } }, null, 2),
          copyLabel: "Copy VS Code config",
        };
      case "cursor":
        return {
          hint: "Add this entry to .cursor/mcp.json in your project or home directory:",
          code: JSON.stringify({ mcpServers: { [slug]: { url: mcpUrl } } }, null, 2),
          copyLabel: "Copy Cursor config",
        };
      case "gemini":
        return {
          hint: "Run this command in your terminal to add the MCP server to Gemini CLI:",
          code: `gemini mcp add --transport http ${slug} "${mcpUrl}"`,
          copyLabel: "Copy Gemini CLI command",
        };
      case "t3-code":
        return {
          hint: "Ask your T3 Code agent to call t3_mcp_server_update with this payload:",
          code: JSON.stringify({ name: slug, server: { url: mcpUrl } }, null, 2),
          copyLabel: "Copy T3 Code payload",
        };
      default:
        return null;
    }
  };

  const snippet = snippetForClient();

  return (
    <section
      className="pbauth pbauth-card pbauth-linked pbauth-oauth-setup"
      data-pbauth-theme={theme}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-linked__header">
        <h2 className="pbauth-card__title" id={`${id}-title`}>
          {title}
        </h2>
        {description || docsUrl ? (
          <p className="pbauth-card__subtitle">
            {description}
            {description && docsUrl ? " " : null}
            {docsUrl ? (
              <a className="pbauth-link pbauth-link--small" href={docsUrl} target="_blank" rel="noopener noreferrer">
                {docsLabel}
              </a>
            ) : null}
          </p>
        ) : null}
      </header>

      <div className="pbauth-card__body">
        <div className="pbauth-oauth-urlrow">
          <div className="pbauth-oauth-urlrow__text">
            <span className="pbauth-linked__heading">MCP server URL</span>
            <code className="pbauth-oauth-urlrow__code" translate="no">
              {mcpUrl}
            </code>
          </div>
          <button
            type="button"
            className="pbauth-button pbauth-button--secondary pbauth-oauth-copy"
            onClick={() => void copy("url", mcpUrl)}
          >
            {copiedKey === "url" ? "Copied" : "Copy URL"}
          </button>
        </div>

        <div className="pbauth-oauth-tabs" role="tablist" aria-label="MCP client">
          {CLIENT_TABS.map((tab, index) => {
            const active = selected === tab.id;
            return (
              <button
                key={tab.id}
                id={`${id}-tab-${tab.id}`}
                type="button"
                role="tab"
                className={`pbauth-oauth-tab${active ? " pbauth-oauth-tab--active" : ""}`}
                aria-selected={active}
                aria-controls={`${id}-panel`}
                tabIndex={active ? 0 : -1}
                onKeyDown={(e) => onTabKeyDown(e, index)}
                onClick={() => {
                  setSelected(tab.id);
                  setCopiedKey("");
                }}
              >
                {tab.label}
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
          {selected === "claude" ? (
            <>
              <a
                className="pbauth-button pbauth-button--primary"
                href={claudeConnectHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                Add {serverName} to Claude
              </a>
              <p className="pbauth-note">
                Or open <strong>Customize → Connectors → + Add → Add custom connector</strong> in Claude and paste the
                MCP URL above.
              </p>
              {localUrl ? <p className="pbauth-note">Web connectors require a publicly reachable HTTPS URL.</p> : null}
            </>
          ) : selected === "chatgpt" ? (
            <>
              <a
                className="pbauth-button pbauth-button--primary"
                href={chatgptPluginsHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open ChatGPT Plugins
              </a>
              <p className="pbauth-note">
                Open <strong>Plugins → + → Add custom MCP server</strong>, name it <strong>{serverName}</strong>, paste
                the MCP URL above, choose OAuth, and select <strong>Create as a plugin</strong>.
              </p>
              {localUrl ? <p className="pbauth-note">Web connectors require a publicly reachable HTTPS URL.</p> : null}
            </>
          ) : snippet ? (
            <>
              <p className="pbauth-note">{snippet.hint}</p>
              <div className="pbauth-oauth-snippet">
                <pre translate="no">
                  <code>{snippet.code}</code>
                </pre>
                <button
                  type="button"
                  className="pbauth-button pbauth-button--secondary pbauth-oauth-copy"
                  aria-label={snippet.copyLabel}
                  onClick={() => void copy(selected, snippet.code)}
                >
                  {copiedKey === selected ? "Copied" : "Copy"}
                </button>
              </div>
            </>
          ) : null}
        </div>

        <span className="pbauth-sr-only" role="status" aria-live="polite">
          {copiedKey === "url" ? "MCP server URL copied." : copiedKey ? "Setup instructions copied." : ""}
        </span>
      </div>
    </section>
  );
}
