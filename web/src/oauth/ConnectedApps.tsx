import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  formatMessage,
  usePBAuthLocale,
  type PBAuthLocaleInput,
  type PBAuthMessages,
  type PBOAuthMessages,
  type TextDirection,
} from "../i18n";
import type { Theme } from "../types";
import { ClientHost, ClientLogo } from "./ClientLogo";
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
  onRename?: (id: string, label: string) => void;
  onRevoke?: (id: string) => void;
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<PBOAuthMessages & PBAuthMessages>;
};

type LoadState = { kind: "loading" } | { kind: "ready"; grants: OAuthGrant[] } | { kind: "failed"; message: string };
type StatusMessage = { kind: "error" | "success"; text: string } | null;

function formatDate(raw: string | undefined, localeCode: string): string {
  if (!raw) return "";
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? raw : d.toLocaleDateString(localeCode || undefined);
}

function GrantRenameForm({
  initialLabel,
  defaultName,
  saving,
  saveLabel,
  cancelLabel,
  inputLabel,
  placeholder,
  onSave,
  onCancel,
}: {
  initialLabel: string;
  defaultName: string;
  saving: boolean;
  saveLabel: string;
  cancelLabel: string;
  inputLabel: string;
  placeholder: string;
  onSave: (label: string) => void;
  onCancel: () => void;
}): ReactNode {
  const [draft, setDraft] = useState(initialLabel);
  const inputRef = useRef<HTMLInputElement>(null);
  const wasSavingRef = useRef(false);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  useEffect(() => {
    if (wasSavingRef.current && !saving) {
      inputRef.current?.focus();
    }
    wasSavingRef.current = saving;
  }, [saving]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSave(draft);
  };

  return (
    <form
      className="pbauth-oauth-rename-form"
      aria-label={inputLabel}
      onSubmit={handleSubmit}
      onKeyDownCapture={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        ref={inputRef}
        className="pbauth-input pbauth-oauth-rename-input"
        type="text"
        dir="auto"
        value={draft}
        disabled={saving}
        aria-label={inputLabel}
        placeholder={placeholder || defaultName}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="pbauth-oauth-rename-actions">
        <button
          type="submit"
          className="pbauth-button pbauth-button--primary pbauth-button--small pbauth-oauth-rename-action"
          disabled={saving}
          aria-busy={saving || undefined}
        >
          {saving ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
          {saveLabel}
        </button>
        <button
          type="button"
          className="pbauth-button pbauth-button--secondary pbauth-button--small pbauth-oauth-rename-action"
          disabled={saving}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      </div>
    </form>
  );
}

/**
 * ConnectedApps lists authorized OAuth 2.1 clients and MCP connectors for the signed-in user,
 * showing each client's logo and verified host, granted scopes, last-used dates, inline renaming, and 1-click revocation.
 */
export function ConnectedApps({
  client,
  theme = "auto",
  title,
  description,
  scopeLabels,
  hideWhenEmpty = false,
  onGrantsLoaded,
  onRename,
  onRevoke,
  locale,
  dir,
  messages,
}: ConnectedAppsProps): ReactNode {
  const id = useId();
  const {
    code,
    dir: resolvedDir,
    messages: m,
    oauth: o,
  } = usePBAuthLocale({
    locale,
    dir,
    messages: messages as Partial<PBAuthMessages> | undefined,
    oauth: messages as Partial<PBOAuthMessages> | undefined,
  });
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [editingId, setEditingId] = useState("");
  const [saving, setSaving] = useState(false);
  const [revokingId, setRevokingId] = useState("");
  const [message, setMessage] = useState<StatusMessage>(null);
  const listHeadingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const focusRenameIdRef = useRef("");
  const onGrantsLoadedRef = useRef(onGrantsLoaded);
  onGrantsLoadedRef.current = onGrantsLoaded;

  const canRename = typeof client.renameGrant === "function";
  const busyAny = !!revokingId || saving;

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
          message: error instanceof Error && error.message ? error.message : o.failedLoadConnectedApps,
        });
      },
    );
    return () => controller.abort();
  }, [client, attempt, o.failedLoadConnectedApps]);

  useEffect(() => {
    if (editingId || !focusRenameIdRef.current) return;
    const targetId = focusRenameIdRef.current;
    focusRenameIdRef.current = "";
    const items = listRef.current?.querySelectorAll<HTMLLIElement>("li[data-grant]");
    if (!items) return;
    for (const item of items) {
      if (item.dataset.grant === targetId) {
        item.querySelector<HTMLButtonElement>(".pbauth-oauth-rename")?.focus();
        return;
      }
    }
  }, [editingId]);

  const closeRename = (grantId: string) => {
    focusRenameIdRef.current = grantId;
    setEditingId("");
  };

  const handleRename = async (grant: OAuthGrant, nextLabel: string, currentLabel: string, defaultName: string) => {
    if (nextLabel === currentLabel) {
      closeRename(grant.id);
      return;
    }
    if (!client.renameGrant) return;
    setSaving(true);
    setMessage(null);
    try {
      const saved = await client.renameGrant(grant.id, nextLabel);
      setLoad((current) =>
        current.kind === "ready"
          ? {
              kind: "ready",
              grants: current.grants.map((g) => (g.id === grant.id ? { ...g, label: saved || undefined } : g)),
            }
          : current,
      );
      setMessage({
        kind: "success",
        text: saved
          ? formatMessage(o.renamedStatus, { label: saved })
          : formatMessage(o.resetNameStatus, { client: defaultName }),
      });
      onRename?.(grant.id, saved);
      closeRename(grant.id);
    } catch (error) {
      setMessage({
        kind: "error",
        text:
          error instanceof Error && error.message
            ? error.message
            : formatMessage(o.renameFailedError, { client: currentLabel || defaultName }),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async (grant: OAuthGrant, label: string) => {
    setEditingId("");
    setRevokingId(grant.id);
    setMessage(null);
    try {
      await client.revokeGrant(grant.id);
    } catch (error) {
      if (!(error instanceof PBOAuthError && error.status === 404)) {
        setMessage({
          kind: "error",
          text:
            error instanceof Error && error.message
              ? error.message
              : formatMessage(o.revokeFailedError, { client: label }),
        });
        setRevokingId("");
        return;
      }
    }
    setLoad((current) =>
      current.kind === "ready" ? { kind: "ready", grants: current.grants.filter((g) => g.id !== grant.id) } : current,
    );
    setMessage({ kind: "success", text: formatMessage(o.revokedAccessStatus, { client: label }) });
    setRevokingId("");
    onRevoke?.(grant.id);
    listHeadingRef.current?.focus();
  };

  let body: ReactNode;
  if (load.kind === "loading") {
    body = (
      <p className="pbauth-note pbauth-note--center" role="status">
        {o.loadingConnectedAppsStatus}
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
          {m.tryAgain}
        </button>
      </>
    );
  } else if (load.grants.length === 0) {
    if (hideWhenEmpty && !message) {
      return null;
    }
    body = <p className="pbauth-note">{o.noAppsConnectedYet}</p>;
  } else {
    body = (
      <ul className="pbauth-list" aria-labelledby={`${id}-title`} ref={listRef}>
        {load.grants.map((grant) => {
          const resolved = resolveVerifiedClient(grant);
          const customLabel = grant.label ?? "";
          const displayName = customLabel || resolved.label;
          const isEditing = editingId === grant.id;
          const busy = revokingId === grant.id;
          const dateText = grant.last_used_at
            ? formatMessage(o.lastUsedDate, { date: formatDate(grant.last_used_at, code) })
            : formatMessage(o.connectedDate, { date: formatDate(grant.created, code) });
          return (
            <li key={grant.id} className="pbauth-list__item pbauth-oauth-grant" data-grant={grant.id}>
              <span className="pbauth-list__tile" aria-hidden="true">
                <ClientLogo kind={resolved.kind} theme={theme} />
              </span>
              <span className="pbauth-list__text">
                {isEditing ? (
                  <GrantRenameForm
                    initialLabel={customLabel}
                    defaultName={resolved.label}
                    saving={saving}
                    saveLabel={o.saveButton}
                    cancelLabel={o.cancelButton}
                    inputLabel={formatMessage(o.renameInputLabel, { client: resolved.label })}
                    placeholder={formatMessage(o.renameInputPlaceholder, { client: resolved.label })}
                    onSave={(nextLabel) => void handleRename(grant, nextLabel, customLabel, resolved.label)}
                    onCancel={() => closeRename(grant.id)}
                  />
                ) : (
                  <>
                    <span className="pbauth-oauth-grant__title">
                      <span className="pbauth-list__name" translate="no" dir="auto">
                        {displayName}
                      </span>
                      {resolved.host ? <ClientHost info={resolved} verifiedLabel={o.verifiedLabel} /> : null}
                    </span>
                    <span className="pbauth-list__detail">
                      {customLabel && customLabel !== resolved.label ? (
                        <>
                          <span translate="no">{resolved.label}</span>
                          {" · "}
                        </>
                      ) : null}
                      {dateText}
                    </span>
                  </>
                )}
                {grant.scopes.length > 0 ? (
                  <span className="pbauth-oauth-grant__scopes">
                    {grant.scopes.map((scope) => (
                      <span key={scope} className="pbauth-oauth-grant__scope">
                        {scopeLabels?.[scope]?.title ?? scope}
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
              {isEditing ? null : (
                <span className="pbauth-list__actions">
                  {canRename ? (
                    <button
                      type="button"
                      className="pbauth-button pbauth-button--secondary pbauth-oauth-rename"
                      disabled={busyAny}
                      aria-label={formatMessage(o.renameAria, { client: displayName })}
                      title={o.renameButton}
                      onClick={() => {
                        setMessage(null);
                        setEditingId(grant.id);
                      }}
                    >
                      <svg
                        viewBox="0 0 24 24"
                        width="16"
                        height="16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="pbauth-button pbauth-button--secondary pbauth-oauth-revoke"
                    disabled={busyAny}
                    aria-busy={busy || undefined}
                    aria-label={formatMessage(o.revokeAria, { client: displayName })}
                    onClick={() => void handleRevoke(grant, displayName)}
                  >
                    {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                    {o.revokeButton}
                  </button>
                </span>
              )}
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
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-linked__header">
        <h2 className="pbauth-card__title" id={`${id}-title`} ref={listHeadingRef} tabIndex={-1}>
          {title ?? o.connectedAppsTitle}
        </h2>
        {description !== undefined ? (
          description ? (
            <p className="pbauth-card__subtitle">{description}</p>
          ) : null
        ) : (
          <p className="pbauth-card__subtitle">{o.connectedAppsDescription}</p>
        )}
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
