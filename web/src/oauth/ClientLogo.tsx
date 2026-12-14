import type { ReactNode } from "react";
import antigravity from "../logos/antigravity.svg?raw";
import claude from "../logos/claude.svg?raw";
import codexDark from "../logos/codex-dark.svg?raw";
import codexLight from "../logos/codex-light.svg?raw";
import cursorDark from "../logos/cursor-dark.svg?raw";
import cursorLight from "../logos/cursor-light.svg?raw";
import generic from "../logos/generic.svg?raw";
import t3codeDark from "../logos/t3code-dark.svg?raw";
import t3codeLight from "../logos/t3code-light.svg?raw";
import vscode from "../logos/vscode.svg?raw";
import { InlineLogo, PROVIDER_LOGOS, type Logo } from "../ProviderLogo";
import type { Theme } from "../types";
import type { VerifiedClientInfo, VerifiedClientKind } from "./verifiedClient";

/**
 * CLIENT_LOGOS holds the official mark of every OAuth and MCP client kind, plus a neutral mark for other apps.
 * Grok Build kept the Cursor mark when Cursor was renamed.
 */
export const CLIENT_LOGOS: Readonly<Record<VerifiedClientKind, Logo>> = {
  claude: { color: claude },
  "claude-code": { color: claude },
  chatgpt: PROVIDER_LOGOS.chatgpt,
  codex: { light: codexLight, dark: codexDark },
  "grok-build": { light: cursorLight, dark: cursorDark },
  vscode: { color: vscode },
  antigravity: { color: antigravity },
  "t3-code": { light: t3codeLight, dark: t3codeDark },
  generic: { color: generic },
};

/**
 * ClientLogo draws the official mark of an AI client (Claude, ChatGPT, Codex, VS Code, Grok Build, Antigravity,
 * T3 Code) inline, so it needs no network. Unverified and unknown apps get a neutral mark that takes the surrounding
 * text color.
 */
export function ClientLogo({
  kind,
  theme,
  size,
  className,
}: {
  kind: VerifiedClientKind;
  theme?: Theme;
  size?: number;
  className?: string;
}): ReactNode {
  return (
    <InlineLogo
      logo={CLIENT_LOGOS[kind]}
      theme={theme}
      size={size}
      className={`pbauth-client-logo pbauth-client-logo--${kind}${className ? ` ${className}` : ""}`}
    />
  );
}

/** ClientHost names a client's host, led by a quiet check that screen readers announce as `verifiedLabel` when verified. */
export function ClientHost({ info, verifiedLabel }: { info: VerifiedClientInfo; verifiedLabel: string }): ReactNode {
  return (
    <span className={`pbauth-oauth-host${info.verified ? " pbauth-oauth-host--verified" : ""}`} translate="no">
      {info.verified ? (
        <>
          <svg className="pbauth-oauth-host__check" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.25" />
            <path d="m5.5 8.25 1.75 1.75 3.25-3.5" />
          </svg>
          <span className="pbauth-sr-only">{verifiedLabel} </span>
        </>
      ) : null}
      <span dir="ltr">{info.host}</span>
    </span>
  );
}
