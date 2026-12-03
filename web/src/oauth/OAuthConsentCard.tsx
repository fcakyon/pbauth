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
import { ClientHost, ClientLogo } from "./ClientLogo";
import { PBOAuthError } from "./client";
import type { AuthorizeRequestInfo, ConsentDecision, PBOAuthClient } from "./types";
import { resolveVerifiedClient, safeHttpUrl, shouldShowRedirectDestination } from "./verifiedClient";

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
  /** brand sits beside the client logo in the connection header. Pass a mark tile or a full lockup. */
  brand?: ReactNode;
  /** appIcon draws the host app's mark in a tile paired with the client logo. It takes precedence over `brand` there. */
  appIcon?: ReactNode;
  /** clientIcon replaces the detected client logo inside its tile. */
  clientIcon?: ReactNode;
  appName?: string;
  /** showScopeCodes lists raw scope names next to each permission. They always stay in Technical details. */
  showScopeCodes?: boolean;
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
 * OAuthConsentCard pre-validates the OAuth 2.1 request before authentication and renders AuthCard inline when signed
 * out. Signed in, it pairs the client logo with the host app, names the verified client host, lists the requested
 * permissions in plain words and offers the account switcher, Allow and Cancel, and collapsible technical details.
 */
export function OAuthConsentCard({
  client,
  query,
  theme = "auto",
  brand,
  appIcon,
  clientIcon,
  appName,
  showScopeCodes = false,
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

  const headerBrand = appIcon ? <span className="pbauth-oauth-tile">{appIcon}</span> : brand;

  if (load.kind === "loading") {
    return (
      <section
        className="pbauth pbauth-card pbauth-oauth-consent"
        data-pbauth-theme={theme}
        dir={resolvedDir}
        aria-labelledby={`${id}-title`}
      >
        <header className="pbauth-card__header">
          {headerBrand ? <div className="pbauth-card__brand">{headerBrand}</div> : null}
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
          {headerBrand ? <div className="pbauth-card__brand">{headerBrand}</div> : null}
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
        brand={headerBrand ?? authCardProps?.brand}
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


  return (
    <section
      className="pbauth pbauth-card pbauth-oauth-consent"
      data-pbauth-theme={theme}
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-oauth-consent__header">
        <div className="pbauth-oauth-pair">
          <span className="pbauth-oauth-tile" aria-hidden="true">
            {clientIcon ?? <ClientLogo kind={resolved.kind} theme={theme} />}
          </span>
          {headerBrand ? (
            <>
              <span className="pbauth-oauth-pair__link" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="M4 9h16l-4-4M20 15H4l4 4" />
                </svg>
              </span>
              <span className="pbauth-oauth-pair__app">{headerBrand}</span>
            </>
          ) : null}
        </div>
        <h2 id={`${id}-title`} className="pbauth-card__title">
          {renderRichMessage(o.connectClientTitle, {
            client: <span translate="no">{resolved.label}</span>,
          })}
        </h2>
        {resolved.host ? (
          <p className="pbauth-oauth-trust">
            <ClientHost info={resolved} verifiedLabel={o.verifiedLabel} />
          </p>
        ) : null}
        {shouldShowRedirectDestination(info, resolved) ? (
          <p className="pbauth-card__subtitle pbauth-oauth-destination">
            {o.returnsToPrefix}{" "}
            <strong translate="no" dir="ltr">
              {info.redirect_host.toLowerCase()}
            </strong>
          </p>
        ) : null}
      </header>

      <div className="pbauth-card__body">
        <div className="pbauth-oauth-section">
          <h3 className="pbauth-oauth-section__title" id={`${id}-scopes`}>
            {renderRichMessage(o.permissionsIntro, { client: <span translate="no">{resolved.label}</span> })}
          </h3>
          <ul className="pbauth-oauth-scopes" aria-labelledby={`${id}-scopes`}>
            {info.scopes.map((scopeName) => {
              const override = scopeLabels?.[scopeName];
              const serverMeta = detailByName.get(scopeName);
              const title = override?.title ?? serverMeta?.title ?? scopeName;
              const desc = override?.description ?? serverMeta?.description;
              return (
                <li key={scopeName} className="pbauth-oauth-scope">
                  <svg className="pbauth-oauth-scope__check" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m5 12.5 4.5 4.5L19 7.5" />
                  </svg>
                  <span className="pbauth-oauth-scope__text">
                    <span className="pbauth-oauth-scope__title">{title}</span>
                    {desc ? <span className="pbauth-oauth-scope__desc">{desc}</span> : null}
                  </span>
                  {showScopeCodes ? (
                    <code className="pbauth-oauth-scope__code" translate="no" dir="ltr">
                      {scopeName}
                    </code>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="pbauth-oauth-account">
          <p className="pbauth-oauth-account__info">
            {o.signedInAs}{" "}
            <strong className="pbauth-oauth-account__email" translate="no" dir="ltr">
              {accountLabel}
            </strong>
          </p>
          <button
            type="button"
            className="pbauth-oauth-account__switch"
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
          <summary>
            {o.technicalDetailsSummary}
            <svg className="pbauth-oauth-details__chevron" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m7 10 5 5 5-5" />
            </svg>
          </summary>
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
