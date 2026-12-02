import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Theme } from "../types";
import { PBOAuthError } from "./client";
import type { OAuthGrant, PBOAuthClient } from "./types";
import { resolveVerifiedClient } from "./verifiedClient";

export type ConnectedAppsProps = {
  client: PBOAuthClient;
  theme?: Theme;
  title?: string;
  description?: ReactNode;
  scopeLabels?: Record<string, { title: string; description?: string }>;
  hideWhenEmpty?: boolean;
  onGrantsLoaded?: (grants: OAuthGrant[]) => void;
  onRevoke?: (id: string) => void;
};

type LoadState = { kind: "loading" } | { kind: "ready"; grants: OAuthGrant[] } | { kind: "failed"; message: string };
type StatusMessage = { kind: "error" | "success"; text: string } | null;

function formatDate(raw?: string): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString();
}

/**
 * ConnectedApps lists authorized OAuth 2.1 clients and MCP connectors for the signed-in user,
 * showing verified host badges, granted scopes, last-used dates, and 1-click revocation.
 */
export function ConnectedApps({
  client,
  theme = "auto",
  title = "Connected apps",
  description = "Apps and AI assistants authorized to access your account.",
  scopeLabels,
  hideWhenEmpty = false,
  onGrantsLoaded,
  onRevoke,
}: ConnectedAppsProps): ReactNode {
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [revokingId, setRevokingId] = useState("");
  const [message, setMessage] = useState<StatusMessage>(null);
  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const onGrantsLoadedRef = useRef(onGrantsLoaded);
  onGrantsLoadedRef.current = onGrantsLoaded;

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    client.listGrants(controller.signal).then(
      (grants) => {
        if (!controller.signal.aborted) {
          setLoad({ kind: "ready", grants });
          onGrantsLoadedRef.current?.(grants);
        }
      },
      (error) => {
        if (controller.signal.aborted) return;
        setLoad({
          kind: "failed",
          message: error instanceof Error ? error.message : "Could not load connected apps.",
        });
      },
    );
    return () => controller.abort();
  }, [client, attempt]);

  const handleRevoke = async (grant: OAuthGrant, label: string) => {
    setRevokingId(grant.id);
    setMessage(null);
    try {
      await client.revokeGrant(grant.id);
    } catch (error) {
      if (!(error instanceof PBOAuthError && error.status === 404)) {
        setMessage({
          kind: "error",
          text: error instanceof Error ? error.message : `Could not revoke ${label}.`,
        });
        setRevokingId("");
        return;
      }
    }
    setLoad((current) =>
      current.kind === "ready" ? { kind: "ready", grants: current.grants.filter((g) => g.id !== grant.id) } : current,
    );
    setMessage({ kind: "success", text: `Revoked access for ${label}.` });
    setRevokingId("");
    onRevoke?.(grant.id);
    listHeadingRef.current?.focus();
  };

  let body: ReactNode;
  if (load.kind === "loading") {
    body = (
      <p className="pbauth-note pbauth-note--center" role="status">
        Loading connected apps…
      </p>
    );
  } else if (load.kind === "failed") {
    body = (
      <>
        <p className="pbauth-alert pbauth-alert--error" role="alert">
          {load.message}
        </p>
        <button
          type="button"
          className="pbauth-button pbauth-button--secondary"
          onClick={() => setAttempt((n) => n + 1)}
        >
          Try again
        </button>
      </>
    );
  } else if (load.grants.length === 0) {
    if (hideWhenEmpty && !message) {
      return null;
    }
    body = <p className="pbauth-note">No apps connected yet.</p>;
  } else {
    body = (
      <ul className="pbauth-list" aria-labelledby={`${id}-title`}>
        {load.grants.map((grant) => {
          const resolved = resolveVerifiedClient(grant);
          const busy = revokingId === grant.id;
          const dateText = grant.last_used_at
            ? `Last used ${formatDate(grant.last_used_at)}`
            : `Connected ${formatDate(grant.created)}`;
          return (
            <li key={grant.id} className="pbauth-list__item pbauth-oauth-grant" data-grant={grant.id}>
              <span className="pbauth-list__text">
                <span className="pbauth-oauth-grant__title">
                  <span className="pbauth-list__name" translate="no">
                    {resolved.label}
                  </span>
                  {resolved.verified ? (
                    <span className="pbauth-badge pbauth-badge--verified" translate="no">
                      Verified · {resolved.host}
                    </span>
                  ) : resolved.host ? (
                    <span className="pbauth-badge" translate="no">
                      {resolved.host}
                    </span>
                  ) : null}
                </span>
                <span className="pbauth-list__detail">{dateText}</span>
                {grant.scopes.length > 0 ? (
                  <span className="pbauth-oauth-grant__scopes">
                    {grant.scopes.map((scope) => (
                      <span key={scope} className="pbauth-badge">
                        {scopeLabels?.[scope]?.title ?? scope}
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
              <span className="pbauth-list__actions">
                <button
                  type="button"
                  className="pbauth-button pbauth-button--secondary pbauth-oauth-revoke"
                  disabled={!!revokingId}
                  aria-busy={busy || undefined}
                  aria-label={`Revoke ${resolved.label}`}
                  onClick={() => void handleRevoke(grant, resolved.label)}
                >
                  {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                  Revoke
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <section
      className="pbauth pbauth-card pbauth-linked pbauth-oauth-apps"
      data-pbauth-theme={theme}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-linked__header">
        <h2 className="pbauth-card__title" id={`${id}-title`} ref={listHeadingRef} tabIndex={-1}>
          {title}
        </h2>
        {description ? <p className="pbauth-card__subtitle">{description}</p> : null}
      </header>
      <div className="pbauth-card__body">
        {body}
        {message ? (
          <p
            className={`pbauth-alert pbauth-alert--${message.kind}`}
            role={message.kind === "error" ? "alert" : "status"}
          >
            {message.text}
          </p>
        ) : null}
      </div>
    </section>
  );
}
