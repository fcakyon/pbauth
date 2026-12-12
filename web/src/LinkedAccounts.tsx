import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { errorMessage, localizedRedirectError } from "./errors";
import { formatMessage, usePBAuthLocale, type PBAuthLocaleProps } from "./i18n";
import { ProviderLogo } from "./ProviderLogo";
import { PROVIDER_IDS, PROVIDER_META, toProviderId } from "./providers";
import type {
  AccountProof,
  AccountsList,
  ConnectedAccount,
  PBAuthClient,
  ProviderId,
  RedirectResult,
  Theme,
} from "./types";

type Load = { kind: "loading" } | { kind: "ready"; value: AccountsList } | { kind: "failed"; error: unknown };
type Message = { kind: "error" | "success"; text: string } | null;

/** MergeConflict is a provider sign-in that already belongs to another account of the same person. */
export type MergeConflict = {
  proof: AccountProof;
  accounts: ConnectedAccount[];
  /**
   * confirmWith proves one of the current account's own sign-ins and asks the server to combine both accounts.
   * The redirect flow leaves the page and combines them when it returns. In popup mode, call it straight from a press.
   */
  confirmWith: (provider: ProviderId, emailHint?: string) => Promise<void>;
};

const nameOf = (provider: string): string => {
  const id = toProviderId(provider);
  return id ? PROVIDER_META[id].label : provider;
};

const order = (provider: string): number => {
  const id = toProviderId(provider);
  return id ? PROVIDER_IDS.indexOf(id) : PROVIDER_IDS.length;
};

/**
 * LinkedAccounts lists the signed-in user's sign-in accounts and connects more. Connect sends this tab to the
 * provider, and the card finishes the connection when the tab comes back.
 *
 * The last account never offers Unlink, so nobody can lock themselves out. A sign-in owned by another account shows
 * a safe error unless `allowMerge` or `onMergeConflict` lets the app offer combining both accounts.
 */
export type LinkedAccountsProps = {
  client: PBAuthClient;
  theme?: Theme;
  /** Use embedded when the host page supplies the surrounding surface. */
  appearance?: "card" | "embedded";
  allowMultiple?: boolean;
  /** allowMerge shows an inline merge confirmation panel when a provider belongs to another account and onMergeConflict is omitted. */
  allowMerge?: boolean;
  /** Pass false to keep the title available only to screen readers and omit the default description. */
  title?: string | false;
  /** Pass false to omit the subtitle. */
  description?: ReactNode | false;
  onChange?: (accounts: ConnectedAccount[]) => void;
  onMergeConflict?: (conflict: MergeConflict) => void;
} & PBAuthLocaleProps;

export function LinkedAccounts({
  client,
  theme = "auto",
  appearance = "card",
  allowMultiple = true,
  allowMerge = false,
  title,
  description,
  onChange,
  onMergeConflict,
  locale,
  dir,
  messages,
}: LinkedAccountsProps): ReactNode {
  const id = useId();
  const { dir: resolvedDir, messages: m } = usePBAuthLocale({ locale, dir, messages });
  const mRef = useRef(m);
  mRef.current = m;

  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState("");
  const [pendingMerge, setPendingMerge] = useState<MergeConflict | null>(null);
  const [message, setMessage] = useState<Message>(null);
  const [focus, setFocus] = useState<{ find: () => HTMLElement | null | undefined }>();
  const rows = useRef(new Map<string, HTMLLIElement>());
  const connectedHeading = useRef<HTMLHeadingElement>(null);
  const allowMergeRef = useRef(allowMerge);
  allowMergeRef.current = allowMerge;
  const onMergeConflictRef = useRef(onMergeConflict);
  onMergeConflictRef.current = onMergeConflict;

  const redirect = useRef<Promise<RedirectResult>>(null);

  const reload = async (signal?: AbortSignal) => {
    const value = await client.listConnectedAccounts(signal);
    setLoad({ kind: "ready", value });
    onChange?.(value.accounts);
    return [...value.accounts].sort((a, b) => order(a.provider) - order(b.provider));
  };

  // A sign-in owned by another account is refused, unless the app lets the person combine both accounts.
  const conflictOn = (proof: AccountProof, current: ConnectedAccount[]) => {
    const msg = mRef.current;
    const mergeHandler = onMergeConflictRef.current;
    if (!mergeHandler && !allowMergeRef.current) {
      const label = PROVIDER_META[proof.provider].label;
      throw new Error(formatMessage(msg.conflictAlreadyOwned, { provider: label }));
    }
    const conflict: MergeConflict = {
      proof,
      accounts: current,
      confirmWith: async (mine, emailHint) => {
        const own = await client.proveSocialAccount(mine, { emailHint, mergeProof: proof.proof });
        if (!own.owner || own.owner !== client.currentUserId()) throw new Error(mRef.current.conflictWrongAccount);
        await client.connectSocialAccount(proof.proof, { currentProof: own.proof, merge: true });
        await reload();
      },
    };
    if (mergeHandler) {
      mergeHandler(conflict);
    } else {
      setPendingMerge(conflict);
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    reload(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setLoad({ kind: "failed", error });
    });
    return () => controller.abort();
    // A new onChange identity must not refetch, so only the client and an explicit retry reload the list.
  }, [client, attempt]);

  // StrictMode replays effects after the URL lost its ticket, so the first call's promise is kept and read again.
  useEffect(() => {
    redirect.current ??= client.completeRedirect();
    let live = true;
    void redirect.current.then(async (result) => {
      if (!live || (result.kind !== "connect" && result.kind !== "error")) return;
      const msg = mRef.current;
      if (result.kind === "error") return setMessage({ kind: "error", text: localizedRedirectError(result, msg) });
      const { proof } = result;
      const label = PROVIDER_META[proof.provider].label;
      try {
        const current = await reload();
        if (!live) return;
        if (result.conflict) return conflictOn(proof, current);
        setMessage({
          kind: "success",
          text: result.merged
            ? msg.mergedSuccess
            : formatMessage(msg.connectedSuccess, {
                provider: label,
                emailSuffix: proof.email ? ` (${proof.email})` : "",
              }),
        });
      } catch (error) {
        setMessage({
          kind: "error",
          text: formatMessage(msg.providerConnectFailed, { provider: label, error: errorMessage(error, msg) }),
        });
      }
    });
    return () => {
      live = false;
    };
    // A redirect result belongs to this mount, so a new client or callback identity never replays it.
  }, []);

  useEffect(() => focus?.find()?.focus(), [focus]);

  const accounts =
    load.kind === "ready" ? [...load.value.accounts].sort((a, b) => order(a.provider) - order(b.provider)) : [];

  // In popup mode proveSocialAccount opens its popup before awaiting anything, so connect runs straight from the press.
  const connect = (provider: ProviderId) => {
    const label = PROVIDER_META[provider].label;
    setMessage(null);
    setPendingMerge(null);
    setBusy(provider);
    client
      .proveSocialAccount(provider)
      .then(async (proof) => {
        if (proof.owner && proof.owner !== client.currentUserId()) return conflictOn(proof, accounts);
        await client.connectSocialAccount(proof.proof);
        await reload();
        setMessage({
          kind: "success",
          text: formatMessage(m.connectedSuccess, {
            provider: label,
            emailSuffix: proof.email ? ` (${proof.email})` : "",
          }),
        });
      })
      .catch((error) =>
        setMessage({
          kind: "error",
          text: formatMessage(m.providerConnectFailed, { provider: label, error: errorMessage(error, m) }),
        }),
      )
      .finally(() => setBusy(null));
  };

  const confirmMerge = (conflict: MergeConflict, account: ConnectedAccount, providerId: ProviderId) => {
    setMessage(null);
    setBusy(`merge:${account.id}`);
    conflict
      .confirmWith(providerId, account.email || undefined)
      .then(() => {
        setPendingMerge(null);
        setMessage({ kind: "success", text: mRef.current.mergedSuccess });
      })
      .catch((error) =>
        setMessage({
          kind: "error",
          text: errorMessage(error, mRef.current),
        }),
      )
      .finally(() => setBusy(null));
  };

  const unlink = (account: ConnectedAccount) => {
    setMessage(null);
    setPendingMerge(null);
    setBusy(account.id);
    client
      .disconnectSocialAccount(account.id)
      .then(async () => {
        const saved = client.readRememberedLogin();
        const providerId = toProviderId(account.provider);
        if (saved && providerId && saved.provider === providerId) {
          const matchesRemoved = account.email && saved.email.toLowerCase() === account.email.toLowerCase();
          const hasMatchingRemaining = accounts.some(
            (a) =>
              a.id !== account.id &&
              toProviderId(a.provider) === providerId &&
              a.email &&
              a.email.toLowerCase() === saved.email.toLowerCase(),
          );
          if (matchesRemoved || (!account.email && !hasMatchingRemaining)) {
            client.saveRememberedLogin(null);
          }
        }
        setUnlinking("");
        await reload();
        setMessage({
          kind: "success",
          text: formatMessage(m.unlinkedSuccess, {
            provider: nameOf(account.provider),
            emailSuffix: account.email ? ` (${account.email})` : "",
          }),
        });
        setFocus({ find: () => connectedHeading.current });
      })
      .catch((error) =>
        setMessage({
          kind: "error",
          text: formatMessage(m.unlinkFailed, { error: errorMessage(error, m) }),
        }),
      )
      .finally(() => setBusy(null));
  };

  const tile = (provider: string) => (
    <span className="pbauth-list__tile" aria-hidden="true">
      {toProviderId(provider) ? <ProviderLogo provider={provider} /> : provider.slice(0, 1).toUpperCase()}
    </span>
  );

  let body: ReactNode;
  if (load.kind === "loading") {
    body = (
      <p className="pbauth-note pbauth-note--center" role="status">
        {m.loadingAccountsStatus}
      </p>
    );
  } else if (load.kind === "failed") {
    body = (
      <>
        <p className="pbauth-alert pbauth-alert--error" role="alert">
          {formatMessage(m.failedLoadAccounts, { error: errorMessage(load.error, m) })}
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
  } else {
    const { providers, max_per_provider: limits = {} } = load.value;
    const available = PROVIDER_IDS.filter((p) => providers[PROVIDER_META[p].pb]);
    body = (
      <>
        <section className="pbauth-linked__section" aria-labelledby={`${id}-connected`}>
          <h3 className="pbauth-linked__heading" id={`${id}-connected`} ref={connectedHeading} tabIndex={-1}>
            {m.connectedHeading}
          </h3>
          {accounts.length ? (
            <ul className="pbauth-list">
              {accounts.map((account) => {
                const name = nameOf(account.provider);
                const who = `${name}${account.email ? ` ${account.email}` : ""}`;
                const confirming = unlinking === account.id;
                return (
                  <li
                    key={account.id}
                    className="pbauth-list__item"
                    data-account={account.id}
                    ref={(li) => void (li ? rows.current.set(account.id, li) : rows.current.delete(account.id))}
                  >
                    {tile(account.provider)}
                    <span className="pbauth-list__text">
                      <span className="pbauth-list__name">{name}</span>
                      <span className="pbauth-list__detail" translate="no" dir={account.email ? "ltr" : undefined}>
                        {account.email || m.emailNotShared}
                      </span>
                    </span>
                    <span className="pbauth-list__actions">
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            className="pbauth-button pbauth-button--small pbauth-button--danger"
                            disabled={!!busy}
                            aria-label={formatMessage(m.unlinkAria, { who })}
                            aria-describedby={`${id}-unlink-${account.id}`}
                            onClick={() => unlink(account)}
                          >
                            {busy === account.id ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                            {m.unlinkButton}
                          </button>
                          <button
                            type="button"
                            className="pbauth-button pbauth-button--small pbauth-button--secondary"
                            disabled={!!busy}
                            autoFocus
                            onClick={() => {
                              setUnlinking("");
                              setFocus({ find: () => rows.current.get(account.id)?.querySelector("button") });
                            }}
                          >
                            {m.keepButton}
                          </button>
                        </>
                      ) : accounts.length > 1 ? (
                        <button
                          type="button"
                          className="pbauth-button pbauth-button--small pbauth-button--secondary"
                          disabled={!!busy}
                          aria-label={formatMessage(m.unlinkEllipsisAria, { who })}
                          onClick={() => setUnlinking(account.id)}
                        >
                          {m.unlinkEllipsisButton}
                        </button>
                      ) : (
                        <span className="pbauth-badge" title={m.connectedOnlyTooltip}>
                          {m.connectedBadge}
                        </span>
                      )}
                    </span>
                    {confirming ? (
                      <p className="pbauth-list__confirm" id={`${id}-unlink-${account.id}`}>
                        {m.unlinkConfirmNote}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="pbauth-note">{m.noAccountsYet}</p>
          )}
        </section>
        {available.length ? (
          <section className="pbauth-linked__section" aria-labelledby={`${id}-add`}>
            <h3 className="pbauth-linked__heading" id={`${id}-add`}>
              {m.addSignInHeading}
            </h3>
            <ul className="pbauth-list">
              {available.map((provider) => {
                const { label, pb } = PROVIDER_META[provider];
                const count = accounts.filter((a) => toProviderId(a.provider) === provider).length;
                // A limit of 0 blocks the provider, and a missing one allows any number.
                const limit = Math.min(limits[pb] ?? Infinity, allowMultiple ? Infinity : 1);
                const verb = count ? m.connectAnotherButton : m.connectButton;
                return (
                  <li key={provider} className="pbauth-list__item" data-provider={provider}>
                    {tile(provider)}
                    <span className="pbauth-list__text">
                      <span className="pbauth-list__name">{label}</span>
                      <span className="pbauth-list__detail">
                        {count ? formatMessage(m.connectedCount, { count }) : m.notConnected}
                      </span>
                    </span>
                    <span className="pbauth-list__actions">
                      {count < limit ? (
                        <button
                          type="button"
                          className="pbauth-button pbauth-button--small pbauth-button--secondary"
                          disabled={!!busy}
                          aria-busy={busy === provider || undefined}
                          aria-label={formatMessage(m.connectProviderAria, { verb, provider: label })}
                          onClick={() => connect(provider)}
                        >
                          {busy === provider ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                          {verb}
                        </button>
                      ) : (
                        <span className="pbauth-badge">
                          {limit === 0 ? m.notAvailableBadge : allowMultiple ? m.limitReachedBadge : m.connectedBadge}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {pendingMerge ? (
          <div className="pbauth-merge-box" role="region" aria-labelledby={`${id}-merge`}>
            <h3 className="pbauth-merge-box__title" id={`${id}-merge`}>
              {m.mergeConfirmHeading}
            </h3>
            <p className="pbauth-merge-box__prompt">
              {formatMessage(m.mergeConfirmPrompt, {
                provider: PROVIDER_META[pendingMerge.proof.provider].label,
                emailSuffix: pendingMerge.proof.email ? ` (${pendingMerge.proof.email})` : "",
              })}
            </p>
            <div className="pbauth-merge-box__actions">
              {pendingMerge.accounts.map((account) => {
                const pid = toProviderId(account.provider);
                if (!pid) return null;
                const key = `merge:${account.id}`;
                const label = formatMessage(m.mergeConfirmWithButton, {
                  provider: PROVIDER_META[pid].label,
                  emailSuffix: account.email ? ` (${account.email})` : "",
                });
                return (
                  <button
                    key={account.id}
                    type="button"
                    className="pbauth-button pbauth-button--secondary"
                    disabled={!!busy}
                    aria-busy={busy === key || undefined}
                    onClick={() => confirmMerge(pendingMerge, account, pid)}
                  >
                    {busy === key ? (
                      <span className="pbauth-spinner" aria-hidden="true" />
                    ) : (
                      <ProviderLogo provider={pid} />
                    )}
                    <span className="pbauth-merge-box__label" title={label}>
                      {label}
                    </span>
                  </button>
                );
              })}
              <button
                type="button"
                className="pbauth-link pbauth-link--small pbauth-merge-box__cancel"
                disabled={!!busy}
                onClick={() => {
                  setPendingMerge(null);
                  setMessage(null);
                }}
              >
                {m.cancelButton}
              </button>
            </div>
          </div>
        ) : null}
        {message ? (
          <p
            className={`pbauth-alert pbauth-alert--${message.kind}`}
            role={message.kind === "error" ? "alert" : "status"}
          >
            {message.text}
          </p>
        ) : null}
      </>
    );
  }

  const subtitle =
    description === false || description === null
      ? null
      : description !== undefined
        ? description
        : title === false
          ? null
          : m.linkedAccountsDescription;

  return (
    <section
      className={`pbauth pbauth-${appearance} pbauth-linked`}
      data-pbauth-theme={theme}
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-linked__header">
        <h2 className={title === false ? "pbauth-sr-only" : "pbauth-card__title"} id={`${id}-title`}>
          {title === false ? m.linkedAccountsTitle : (title ?? m.linkedAccountsTitle)}
        </h2>
        {subtitle ? <p className="pbauth-card__subtitle">{subtitle}</p> : null}
      </header>
      <div className="pbauth-card__body">{body}</div>
    </section>
  );
}
