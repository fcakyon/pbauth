import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { errorMessage, localizedRedirectError } from "./errors";
import { formatMessage, usePBAuthLocale, type PBAuthLocaleProps, type PBAuthMessages } from "./i18n";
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

function LinkedAccountActions({
  account,
  who,
  canUnlink,
  confirming,
  busy,
  confirmId,
  messages: m,
  onAsk,
  onConfirm,
  onKeep,
}: {
  account: ConnectedAccount;
  who: string;
  canUnlink: boolean;
  confirming: boolean;
  busy: string | null;
  confirmId: string;
  messages: PBAuthMessages;
  onAsk: () => void;
  onConfirm: () => void;
  onKeep: () => void;
}): ReactNode {
  if (confirming) {
    return (
      <>
        <button
          type="button"
          className="pbauth-button pbauth-button--small pbauth-button--danger"
          disabled={!!busy}
          aria-label={formatMessage(m.unlinkAria, { who })}
          aria-describedby={confirmId}
          onClick={onConfirm}
        >
          {busy === account.id ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
          {m.unlinkButton}
        </button>
        <button
          type="button"
          className="pbauth-button pbauth-button--small pbauth-button--secondary"
          disabled={!!busy}
          autoFocus
          onClick={onKeep}
        >
          {m.keepButton}
        </button>
      </>
    );
  }
  if (canUnlink) {
    return (
      <button
        type="button"
        className="pbauth-button pbauth-button--small pbauth-button--secondary"
        disabled={!!busy}
        aria-label={formatMessage(m.unlinkEllipsisAria, { who })}
        onClick={onAsk}
      >
        {m.unlinkEllipsisButton}
      </button>
    );
  }
  return (
    <span className="pbauth-badge" title={m.connectedOnlyTooltip}>
      {m.connectedBadge}
    </span>
  );
}

/**
 * LinkedAccounts lists the signed-in user's sign-in accounts and offers a compact + button to connect more.
 * Connect sends this tab to the provider, and the card finishes the connection when the tab comes back.
 *
 * The last account never offers Unlink, so nobody can lock themselves out. A sign-in owned by another account shows
 * a safe error unless `onMergeConflict` lets the app offer combining both accounts.
 */
export function LinkedAccounts({
  client,
  theme = "auto",
  allowMultiple = true,
  title,
  description,
  onChange,
  onMergeConflict,
  locale,
  dir,
  messages,
}: {
  client: PBAuthClient;
  theme?: Theme;
  allowMultiple?: boolean;
  title?: string;
  description?: ReactNode;
  onChange?: (accounts: ConnectedAccount[]) => void;
  onMergeConflict?: (conflict: MergeConflict) => void;
} & PBAuthLocaleProps): ReactNode {
  const id = useId();
  const { dir: resolvedDir, messages: m } = usePBAuthLocale({ locale, dir, messages });
  const mRef = useRef(m);
  mRef.current = m;

  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [focus, setFocus] = useState<{ find: () => HTMLElement | null | undefined }>();
  const rows = useRef(new Map<string, HTMLLIElement>());
  const connectedHeading = useRef<HTMLHeadingElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);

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
    if (!onMergeConflict) {
      const label = PROVIDER_META[proof.provider].label;
      throw new Error(formatMessage(msg.conflictAlreadyOwned, { provider: label }));
    }
    onMergeConflict({
      proof,
      accounts: current,
      confirmWith: async (mine, emailHint) => {
        const own = await client.proveSocialAccount(mine, { emailHint, mergeProof: proof.proof });
        if (own.owner !== client.currentUserId()) throw new Error(mRef.current.conflictWrongAccount);
        await client.connectSocialAccount(proof.proof, { currentProof: own.proof, merge: true });
        setPickerOpen(false);
        await reload();
        setFocus({ find: () => addButtonRef.current ?? connectedHeading.current });
      },
    });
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

  const accounts = useMemo(
    () => (load.kind === "ready" ? [...load.value.accounts].sort((a, b) => order(a.provider) - order(b.provider)) : []),
    [load],
  );

  const providerItems = useMemo(() => {
    if (load.kind !== "ready") return [];
    const counts = new Map<ProviderId, number>();
    for (const account of accounts) {
      const pid = toProviderId(account.provider);
      if (pid) counts.set(pid, (counts.get(pid) ?? 0) + 1);
    }
    const limits = load.value.max_per_provider ?? {};
    return PROVIDER_IDS.filter((p) => load.value.providers[PROVIDER_META[p].pb]).map((provider) => {
      const { label, pb } = PROVIDER_META[provider];
      const count = counts.get(provider) ?? 0;
      // A limit of 0 blocks the provider, and a missing one allows any number.
      const limit = Math.min(limits[pb] ?? Infinity, allowMultiple ? Infinity : 1);
      const canConnect = count < limit;
      const unavailableReason = canConnect
        ? undefined
        : limit === 0
          ? "unavailable"
          : allowMultiple
            ? "limit"
            : "connected";
      const statusText = limit === 0 ? m.notAvailableBadge : allowMultiple ? m.limitReachedBadge : m.connectedBadge;
      return { provider, label, count, canConnect, unavailableReason, statusText };
    });
  }, [load, accounts, allowMultiple, m.notAvailableBadge, m.limitReachedBadge, m.connectedBadge]);

  const hasConnectable = providerItems.some((item) => item.canConnect);
  const showAddToggle = load.kind === "ready" && hasConnectable && accounts.length > 0;
  const showPicker = load.kind === "ready" && hasConnectable && (pickerOpen || accounts.length === 0);

  // In popup mode proveSocialAccount opens its popup before awaiting anything, so connect runs straight from the press.
  const connect = (provider: ProviderId) => {
    const label = PROVIDER_META[provider].label;
    setMessage(null);
    setBusy(provider);
    client
      .proveSocialAccount(provider)
      .then(async (proof) => {
        if (proof.owner && proof.owner !== client.currentUserId()) return conflictOn(proof, accounts);
        await client.connectSocialAccount(proof.proof);
        setPickerOpen(false);
        await reload();
        setFocus({ find: () => addButtonRef.current ?? connectedHeading.current });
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

  const unlink = (account: ConnectedAccount) => {
    setMessage(null);
    setBusy(account.id);
    client
      .disconnectSocialAccount(account.id)
      .then(async () => {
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
    const pickerMode = providerItems.length === 1 ? "labels" : "icons";
    body = (
      <>
        {showPicker ? (
          <div
            id={`${id}-add`}
            className="pbauth-linked__picker pbauth-reveal"
            role="region"
            aria-label={m.addSignInHeading}
            onKeyDown={(event) => {
              if (event.key === "Escape" && accounts.length > 0) {
                event.stopPropagation();
                setPickerOpen(false);
                addButtonRef.current?.focus();
              }
            }}
          >
            <p className="pbauth-linked__picker-label">{m.addSignInHeading}</p>
            <div className={`pbauth-social pbauth-social--${pickerMode}`}>
              <div className="pbauth-social__grid" role="group" aria-label={m.addSignInHeading} data-count={providerItems.length}>
                {providerItems.map(({ provider, label, count, canConnect, unavailableReason, statusText }) => {
                  const verb = count ? m.connectAnotherButton : m.connectButton;
                  const ariaLabel = canConnect
                    ? formatMessage(m.connectProviderAria, { verb, provider: label })
                    : `${label}: ${statusText}`;
                  return (
                    <button
                      key={provider}
                      type="button"
                      className="pbauth-social__button"
                      data-provider={provider}
                      data-unavailable={unavailableReason}
                      disabled={!!busy || !canConnect}
                      aria-busy={busy === provider || undefined}
                      aria-label={ariaLabel}
                      title={ariaLabel}
                      onClick={() => connect(provider)}
                    >
                      {busy === provider ? (
                        <span className="pbauth-spinner" aria-hidden="true" />
                      ) : (
                        <ProviderLogo provider={provider} />
                      )}
                      {providerItems.length <= 3 ? (
                        <span className="pbauth-social__label" aria-hidden="true">
                          {label}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
        {accounts.length ? (
          <ul className="pbauth-list" aria-label={m.connectedHeading}>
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
                    <LinkedAccountActions
                      account={account}
                      who={who}
                      canUnlink={accounts.length > 1}
                      confirming={confirming}
                      busy={busy}
                      confirmId={`${id}-unlink-${account.id}`}
                      messages={m}
                      onAsk={() => setUnlinking(account.id)}
                      onConfirm={() => unlink(account)}
                      onKeep={() => {
                        setUnlinking("");
                        setFocus({ find: () => rows.current.get(account.id)?.querySelector("button") });
                      }}
                    />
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

  return (
    <section
      className="pbauth pbauth-card pbauth-linked"
      data-pbauth-theme={theme}
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header pbauth-linked__header pbauth-linked__header--action">
        <div className="pbauth-linked__title-group">
          <h2 className="pbauth-card__title" id={`${id}-title`} ref={connectedHeading} tabIndex={-1}>
            {title ?? m.linkedAccountsTitle}
          </h2>
          {description !== undefined ? (
            description ? (
              <p className="pbauth-card__subtitle">{description}</p>
            ) : null
          ) : (
            <p className="pbauth-card__subtitle">{m.linkedAccountsDescription}</p>
          )}
        </div>
        {showAddToggle ? (
          <button
            ref={addButtonRef}
            type="button"
            className="pbauth-linked__add-btn"
            aria-label={m.addSignInHeading}
            title={m.addSignInHeading}
            aria-expanded={pickerOpen}
            aria-controls={`${id}-add`}
            disabled={!!busy}
            onClick={() => setPickerOpen((open) => !open)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        ) : null}
      </header>
      <div className="pbauth-card__body">{body}</div>
    </section>
  );
}
