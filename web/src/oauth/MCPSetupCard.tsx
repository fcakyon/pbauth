import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  formatMessage,
  renderRichMessage,
  usePBAuthLocale,
  type PBAuthLocaleProps,
  type PBOAuthMessages,
} from "../i18n";
import type { Theme } from "../types";
import { ClientLogo } from "./ClientLogo";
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
} & PBAuthLocaleProps<PBOAuthMessages>;

const CLIENT_ORDER: readonly MCPClientId[] = [
  "claude",
  "chatgpt",
  "claude-code",
  "codex",
  "vscode",
  "cursor",
  "gemini",
  "t3-code",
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
 * MCPSetupCard renders a copyable MCP server URL alongside an interactive client switcher with official logos
 * for Claude, ChatGPT, Claude Code, Codex CLI, VS Code, Cursor, Gemini CLI, and T3 Code.
 */
export function MCPSetupCard({
  mcpUrl,
  serverName = "MCP Server",
  serverSlug,
  theme = "auto",
  title,
  description,
  defaultClient = "claude",
  onCopy,
  docsHref,
  docsLabel,
  locale,
  dir,
  messages,
}: MCPSetupCardProps): ReactNode {
  const id = useId();
  const { dir: resolvedDir, oauth: o } = usePBAuthLocale({ locale, dir, oauth: messages });
  const [selected, setSelected] = useState<MCPClientId>(defaultClient);
  const [copiedKey, setCopiedKey] = useState<string>("");

  const clientTabs: readonly { id: MCPClientId; label: string }[] = [
    { id: "claude", label: o.clientClaude },
    { id: "chatgpt", label: o.clientChatGPT },
    { id: "claude-code", label: o.clientClaudeCode },
    { id: "codex", label: o.clientCodex },
    { id: "vscode", label: o.clientVSCode },
    { id: "cursor", label: o.clientCursor },
    { id: "gemini", label: o.clientGemini },
    { id: "t3-code", label: o.clientT3Code },
  ];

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
    const forward = resolvedDir === "rtl" ? "ArrowLeft" : "ArrowRight";
    const backward = resolvedDir === "rtl" ? "ArrowRight" : "ArrowLeft";
    let next = -1;
    if (event.key === forward) next = (index + 1) % CLIENT_ORDER.length;
    else if (event.key === backward) next = (index - 1 + CLIENT_ORDER.length) % CLIENT_ORDER.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = CLIENT_ORDER.length - 1;
    if (next >= 0) {
      event.preventDefault();
      const target = CLIENT_ORDER[next];
      setSelected(target);
      setCopiedKey("");
      document.getElementById(`${id}-tab-${target}`)?.focus();
    }
  };

  const snippetForClient = (): { hint: string; code: string; copyLabel: string } | null => {
    switch (selected) {
      case "claude-code":
        return {
          hint: o.snippetHintClaudeCode,
          code: `claude mcp add --scope user --transport http ${slug} "${mcpUrl}"\nclaude mcp login ${slug}`,
          copyLabel: o.snippetCopyClaudeCode,
        };
      case "codex":
        return {
          hint: o.snippetHintCodex,
          code: `codex mcp add ${slug} --url "${mcpUrl}"\ncodex mcp login ${slug}`,
          copyLabel: o.snippetCopyCodex,
        };
      case "vscode":
        return {
          hint: o.snippetHintVSCode,
          code: JSON.stringify({ servers: { [slug]: { type: "http", url: mcpUrl } } }, null, 2),
          copyLabel: o.snippetCopyVSCode,
        };
      case "cursor":
        return {
          hint: o.snippetHintCursor,
          code: JSON.stringify({ mcpServers: { [slug]: { url: mcpUrl } } }, null, 2),
          copyLabel: o.snippetCopyCursor,
        };
      case "gemini":
        return {
          hint: o.snippetHintGemini,
          code: `gemini mcp add --transport http ${slug} "${mcpUrl}"`,
          copyLabel: o.snippetCopyGemini,
        };
      case "t3-code":
        return {
          hint: o.snippetHintT3Code,
          code: JSON.stringify({ name: slug, server: { url: mcpUrl } }, null, 2),
          copyLabel: o.snippetCopyT3Code,
        };
      default:
        return null;
    }
  };

  const snippet = snippetForClient();
  const effectiveDescription = description !== undefined ? description : o.mcpSetupDescription;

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
        {effectiveDescription || docsUrl ? (
          <p className="pbauth-card__subtitle">
            {effectiveDescription}
            {effectiveDescription && docsUrl ? " " : null}
            {docsUrl ? (
              <a className="pbauth-link pbauth-link--small" href={docsUrl} target="_blank" rel="noopener noreferrer">
                {docsLabel ?? o.mcpDocsLinkLabel}
              </a>
            ) : null}
          </p>
        ) : null}
      </header>

      <div className="pbauth-card__body">
        <div className="pbauth-oauth-urlrow">
          <span className="pbauth-label">{o.mcpServerUrlHeading}</span>
          <div className="pbauth-oauth-urlrow__field">
            <code className="pbauth-oauth-urlrow__code" translate="no" dir="ltr">
              {mcpUrl}
            </code>
            <button
              type="button"
              className="pbauth-button pbauth-button--secondary pbauth-oauth-copy"
              onClick={() => void copy("url", mcpUrl)}
            >
              {copiedKey === "url" ? o.copiedButton : o.copyUrlButton}
            </button>
          </div>
        </div>

        <div className="pbauth-oauth-tabs" role="tablist" aria-label={o.mcpClientTabsLabel}>
          {clientTabs.map((tab, index) => {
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
                <ClientLogo kind={tab.id} theme={theme} />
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
                <span className="pbauth-oauth-cta__mark" aria-hidden="true">
                  <ClientLogo kind="claude" theme="light" />
                </span>
                {formatMessage(o.addToClaudeButton, { serverName })}
              </a>
              <p className="pbauth-note">{o.claudeHint}</p>
              {localUrl ? <p className="pbauth-note">{o.publicHttpsRequiredNote}</p> : null}
            </>
          ) : selected === "chatgpt" ? (
            <>
              <a
                className="pbauth-button pbauth-button--primary"
                href={chatgptPluginsHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="pbauth-oauth-cta__mark" aria-hidden="true">
                  <ClientLogo kind="chatgpt" theme="light" />
                </span>
                {o.openChatGPTPluginsButton}
              </a>
              <p className="pbauth-note">
                {renderRichMessage(o.chatgptHint, { serverName: <strong>{serverName}</strong> })}
              </p>
              {localUrl ? <p className="pbauth-note">{o.publicHttpsRequiredNote}</p> : null}
            </>
          ) : snippet ? (
            <>
              <p className="pbauth-note">{snippet.hint}</p>
              <div className="pbauth-oauth-snippet">
                <pre translate="no" dir="ltr">
                  <code>{snippet.code}</code>
                </pre>
                <button
                  type="button"
                  className="pbauth-button pbauth-button--secondary pbauth-oauth-copy"
                  aria-label={snippet.copyLabel}
                  onClick={() => void copy(selected, snippet.code)}
                >
                  {copiedKey === selected ? o.copiedButton : o.copyButton}
                </button>
              </div>
            </>
          ) : null}
        </div>

        <span className="pbauth-sr-only" role="status" aria-live="polite">
          {copiedKey === "url" ? o.mcpUrlCopiedStatus : copiedKey ? o.mcpSetupCopiedStatus : ""}
        </span>
      </div>
    </section>
  );
}
