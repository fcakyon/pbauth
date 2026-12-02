import type { RecordModel } from "pocketbase";
import { useEffect, useId, useState, type ReactNode } from "react";
import { AuthCard, type AuthCardProps } from "../AuthCard";
import {
  formatMessage,
  renderRichMessage,
  usePBAuthLocale,
  type PBAuthLocaleInput,
  type PBAuthMessages,
  type PBOAuthMessages,
  type TextDirection,
} from "../i18n";
import type { Theme } from "../types";
import { PBOAuthError } from "./client";
import type { AuthorizeRequestInfo, ConsentDecision, PBOAuthClient } from "./types";
import { resolveVerifiedClient, safeHttpUrl } from "./verifiedClient";

export type OAuthConsentSignInContext = {
  info: AuthorizeRequestInfo;
  clientLabel: string;
  onAuthenticated: (record: RecordModel) => void;
};

export type OAuthConsentCardProps = {
  client: PBOAuthClient;
  /** query overrides `window.location.search` when validating the authorization request. */
  query?: string;
  theme?: Theme;
  brand?: ReactNode;
  appName?: string;
  /** scopeLabels maps scope names to custom titles and descriptions on the consent screen. */
  scopeLabels?: Record<string, { title: string; description?: string }>;
  /** authCardProps customizes the inline AuthCard shown while the visitor is signed out. */
  authCardProps?: Omit<Partial<AuthCardProps>, "client" | "onAuthenticated" | "theme">;
  /** renderSignIn replaces the default AuthCard when signed out (useful for custom host login flows). */
  renderSignIn?: (context: OAuthConsentSignInContext) => ReactNode;
  /** onRedirect overrides `window.location.assign` after Allow or Cancel succeeds. */
  onRedirect?: (url: string) => void;
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<PBOAuthMessages & PBAuthMessages>;
};

type RequestLoad =
  | { kind: "loading" }
  | { kind: "ready"; info: AuthorizeRequestInfo }
  | { kind: "error"; message: string; backUrl: URL | null };

function currentQuery(): string {
  return typeof window !== "undefined" ? window.location.search : "";
}

function defaultReturnTo(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * OAuthConsentCard pre-validates the OAuth 2.1 request before authentication, renders AuthCard
 * inline when signed out, and presents verified client metadata, requested scopes, account switcher,
 * collapsible technical details, and Allow/Cancel actions once signed in.
 */
export function OAuthConsentCard({
  client,
  query,
  theme = "auto",
  brand,
  appName,
  scopeLabels,
  authCardProps,
  renderSignIn,
  onRedirect,
  locale,
  dir,
  messages,
}: OAuthConsentCardProps): ReactNode {
  const id = useId();
  const { dir: resolvedDir, oauth: o } = usePBAuthLocale({
    locale,
    dir,
    messages: messages as Partial<PBAuthMessages> | undefined,
    oauth: messages as Partial<PBOAuthMessages> | undefined,
  });
  const effectiveQuery = query ?? currentQuery();
  const [load, setLoad] = useState<RequestLoad>({ kind: "loading" });
  const [user, setUser] = useState<RecordModel | null>(() => client.currentUser());
  const [busyDecision, setBusyDecision] = useState<ConsentDecision | null>(null);
  const [submitError, setSubmitError] = useState("");

  useEffect(() => {
    setUser(client.currentUser());
    return client.subscribeAuth(setUser);
  }, [client]);

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    setSubmitError("");
    client.getAuthorizeRequest(effectiveQuery, controller.signal).then(
      (info) => {
        if (!controller.signal.aborted) setLoad({ kind: "ready", info });
      },
      (error) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error && error.message ? error.message : o.couldNotVerifyError;
        const backRaw = error instanceof PBOAuthError ? error.back : undefined;
        setLoad({ kind: "error", message, backUrl: safeHttpUrl(backRaw) });
      },
    );
    return () => controller.abort();
  }, [client, effectiveQuery, o.couldNotVerifyError]);

  if (load.kind === "loading") {
    return (
      <section
        className="pbauth pbauth-card pbauth-oauth-consent"
        data-pbauth-theme={theme}
        dir={resolvedDir}
        aria-labelledby={`${id}-title`}
      >
        <header className="pbauth-card__header">
          {brand ? <div className="pbauth-card__brand">{brand}</div> : null}
          <h2 id={`${id}-title`} className="pbauth-card__title">
            {o.connectAnAppTitle}
          </h2>
        </header>
        <div className="pbauth-card__body">
          <p className="pbauth-note pbauth-note--center" role="status">
            <span className="pbauth-spinner" aria-hidden="true" /> {o.checkingConnectionStatus}
          </p>
        </div>
      </section>
    );
  }

  if (load.kind === "error") {
    return (
      <section
        className="pbauth pbauth-card pbauth-oauth-consent"
        data-pbauth-theme={theme}
        dir={resolvedDir}
        aria-labelledby={`${id}-title`}
      >
        <header className="pbauth-card__header">
          {brand ? <div className="pbauth-card__brand">{brand}</div> : null}
          <h2 id={`${id}-title`} className="pbauth-card__title">
            {o.connectAnAppTitle}
          </h2>
        </header>
        <div className="pbauth-card__body">
          <p className="pbauth-alert pbauth-alert--error" role="alert">
            {load.message}
          </p>
          {load.backUrl ? (
            <a className="pbauth-button pbauth-button--primary" href={load.backUrl.href}>
              {formatMessage(o.backToHost, { host: load.backUrl.hostname })}
            </a>
          ) : null}
        </div>
      </section>
    );
  }

  const { info } = load;
  const resolved = resolveVerifiedClient(info);

  if (!user) {
    if (renderSignIn) {
      return renderSignIn({
        info,
        clientLabel: resolved.label,
        onAuthenticated: (record) => {
          setUser(record);
        },
      });
    }
    const mergedAuthMessages =
      messages || authCardProps?.messages
        ? { ...(messages as Partial<PBAuthMessages> | undefined), ...authCardProps?.messages }
        : undefined;
    return (
      <AuthCard
        {...authCardProps}
        client={client.pbAuth}
        theme={theme}
        locale={authCardProps?.locale ?? locale}
        dir={authCardProps?.dir ?? dir}
        messages={mergedAuthMessages}
        brand={brand ?? authCardProps?.brand}
        title={authCardProps?.title ?? formatMessage(o.signInToConnectClient, { client: resolved.label })}
        description={
          authCardProps?.description ??
          (appName ? formatMessage(o.signInToAppDescription, { appName }) : o.signInDefaultDescription)
        }
        returnTo={authCardProps?.returnTo ?? defaultReturnTo()}
        onAuthenticated={(record) => {
          setUser(record);
        }}
      />
    );
  }

  const detailByName = new Map((info.scope_details ?? []).map((item) => [item.name, item]));
  const rawScopeParam = new URLSearchParams(effectiveQuery.replace(/^\?/, "")).get("scope") ?? undefined;
  const accountLabel = String(user.email || user.name || user.id);

  const navigateTo = (target: string) => {
    const safe = safeHttpUrl(target);
    if (!safe) {
      setSubmitError(o.unsafeRedirectError);
      return;
    }
    if (onRedirect) onRedirect(safe.href);
    else window.location.assign(safe.href);
  };

  const handleDecision = async (decision: ConsentDecision) => {
    setBusyDecision(decision);
    setSubmitError("");
    try {
      const result = await client.submitConsent({
        decision,
        expected_user_id: user.id,
        client_id: info.client_id,
        redirect_uri: info.redirect_uri,
        code_challenge: info.code_challenge,
        code_challenge_method: info.code_challenge_method,
        resource: info.resource,
        scope: rawScopeParam ?? info.scopes.join(" "),
        state: info.state,
      });
      navigateTo(result.redirect_to);
    } catch (error) {
      if (error instanceof PBOAuthError) {
        if (error.status === 401) {
          client.clearAuth();
          setUser(null);
        } else if (error.status === 403) {
          setUser(client.currentUser());
        }
      }
      setSubmitError(error instanceof Error && error.message ? error.message : o.couldNotCompleteError);
    } finally {
      setBusyDecision(null);
    }
  };

  const targetHost = info.redirect_host || info.redirect_uri;

  return (
    <section
      className="pbauth pbauth-card pbauth-oauth-consent"
      data-pbauth-theme={theme}
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-oauth-consent__header">
        {brand ? <div className="pbauth-card__brand">{brand}</div> : null}
        <h2 id={`${id}-title`} className="pbauth-card__title">
          {renderRichMessage(o.connectClientTitle, {
            client: <span translate="no">{resolved.label}</span>,
          })}
        </h2>
        <div className="pbauth-oauth-client-meta">
          {resolved.verified ? (
            <span className="pbauth-badge pbauth-badge--verified" translate="no">
              {formatMessage(o.verifiedHostBadge, { host: resolved.host })}
            </span>
          ) : resolved.host ? (
            <span className="pbauth-badge" translate="no">
              {resolved.host}
            </span>
          ) : null}
        </div>
        <p className="pbauth-card__subtitle">
          {o.returnsToPrefix}{" "}
          <strong translate="no" dir="ltr">
            {info.local_redirect ? formatMessage(o.onThisDeviceSuffix, { host: targetHost }) : targetHost}
          </strong>
        </p>
      </header>

      <div className="pbauth-card__body">
        <div className="pbauth-oauth-section">
          <h3 className="pbauth-linked__heading" id={`${id}-scopes`}>
            {o.requestedPermissionsHeading}
          </h3>
          <ul className="pbauth-list pbauth-oauth-scopes" aria-labelledby={`${id}-scopes`}>
            {info.scopes.map((scopeName) => {
              const override = scopeLabels?.[scopeName];
              const serverMeta = detailByName.get(scopeName);
              const title = override?.title ?? serverMeta?.title ?? scopeName;
              const desc = override?.description ?? serverMeta?.description;
              return (
                <li key={scopeName} className="pbauth-list__item pbauth-oauth-scope">
                  <span className="pbauth-oauth-scope__icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24">
                      <path d="m5 12.5 4.5 4.5L19 7.5" />
                    </svg>
                  </span>
                  <span className="pbauth-list__text">
                    <span className="pbauth-list__name">{title}</span>
                    {desc ? <span className="pbauth-list__detail pbauth-oauth-scope__desc">{desc}</span> : null}
                  </span>
                  <code className="pbauth-badge pbauth-oauth-scope__code" translate="no" dir="ltr">
                    {scopeName}
                  </code>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="pbauth-oauth-account">
          <div className="pbauth-oauth-account__info">
            <span className="pbauth-note">{o.signedInAs}</span>
            <strong className="pbauth-oauth-account__email" translate="no" dir="ltr">
              {accountLabel}
            </strong>
          </div>
          <button
            type="button"
            className="pbauth-link pbauth-link--small"
            disabled={busyDecision !== null}
            onClick={() => {
              client.clearAuth();
              setUser(null);
            }}
          >
            {o.switchAccount}
          </button>
        </div>

        {submitError ? (
          <p className="pbauth-alert pbauth-alert--error" role="alert">
            {submitError}
          </p>
        ) : null}

        <div className="pbauth-oauth-actions">
          <button
            type="button"
            className="pbauth-button pbauth-button--secondary"
            disabled={busyDecision !== null}
            aria-busy={busyDecision === "deny" || undefined}
            onClick={() => void handleDecision("deny")}
          >
            {busyDecision === "deny" ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
            {o.cancelButton}
          </button>
          <button
            type="button"
            className="pbauth-button pbauth-button--primary"
            disabled={busyDecision !== null}
            aria-busy={busyDecision === "approve" || undefined}
            onClick={() => void handleDecision("approve")}
          >
            {busyDecision === "approve" ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
            {o.allowButton}
          </button>
        </div>

        <details className="pbauth-oauth-details">
          <summary>{o.technicalDetailsSummary}</summary>
          <dl className="pbauth-oauth-tech" translate="no" dir="ltr">
            <div>
              <dt>{o.clientIdLabel}</dt>
              <dd>{info.client_id}</dd>
            </div>
            <div>
              <dt>{o.redirectUriLabel}</dt>
              <dd>{info.redirect_uri}</dd>
            </div>
            <div>
              <dt>{o.resourceLabel}</dt>
              <dd>{info.resource}</dd>
            </div>
            <div>
              <dt>{o.scopesLabel}</dt>
              <dd>{info.scopes.join(" ")}</dd>
            </div>
          </dl>
        </details>
      </div>
    </section>
  );
}
