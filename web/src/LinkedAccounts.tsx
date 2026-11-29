import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { errorMessage } from "./errors";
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

type Load = { kind: "loading" } | { kind: "ready"; value: AccountsList } | { kind: "failed"; message: string };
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
 * a safe error unless `onMergeConflict` lets the app offer combining both accounts.
 */
export function LinkedAccounts({
  client,
  theme = "auto",
  allowMultiple = true,
  title = "Sign-in accounts",
  description = "Use any of these to sign in to the same account.",
  onChange,
  onMergeConflict,
}: {
  client: PBAuthClient;
  theme?: Theme;
  allowMultiple?: boolean;
  title?: string;
  description?: ReactNode;
  onChange?: (accounts: ConnectedAccount[]) => void;
  onMergeConflict?: (conflict: MergeConflict) => void;
}): ReactNode {
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [unlinking, setUnlinking] = useState("");
  const [message, setMessage] = useState<Message>(null);
  const [focus, setFocus] = useState<{ find: () => HTMLElement | null | undefined }>();
  const rows = useRef(new Map<string, HTMLLIElement>());
  const connectedHeading = useRef<HTMLHeadingElement>(null);

  const redirect = useRef<Promise<RedirectResult>>(null);

  const reload = async (signal?: AbortSignal) => {
    const value = await client.listConnectedAccounts(signal);
    setLoad({ kind: "ready", value });
    onChange?.(value.accounts);
    return [...value.accounts].sort((a, b) => order(a.provider) - order(b.provider));
  };

  // A sign-in owned by another account is refused, unless the app lets the person combine both accounts.
  const conflictOn = (proof: AccountProof, current: ConnectedAccount[]) => {
    if (!onMergeConflict) {
      const label = PROVIDER_META[proof.provider].label;
      throw new Error(`This ${label} account already belongs to another account. Sign in with it to use that one.`);
    }
    onMergeConflict({
      proof,
      accounts: current,
      confirmWith: async (mine, emailHint) => {
        const own = await client.proveSocialAccount(mine, { emailHint, mergeProof: proof.proof });
        if (own.owner !== client.currentUserId())
          throw new Error("Choose a sign-in connected to your current account. Nothing changed.");
        await client.connectSocialAccount(proof.proof, { currentProof: own.proof, merge: true });
        await reload();
      },
    });
  };

  useEffect(() => {
    const controller = new AbortController();
    reload(controller.signal).catch((error) => {
      if (!controller.signal.aborted) setLoad({ kind: "failed", message: errorMessage(error) });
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
      if (result.kind === "error") return setMessage({ kind: "error", text: result.message });
      const { proof } = result;
      const label = PROVIDER_META[proof.provider].label;
      try {
        const current = await reload();
        if (!live) return;
        if (result.conflict) return conflictOn(proof, current);
        setMessage({
          kind: "success",
          text: result.merged ? "Combined both accounts." : `Connected ${label}${proof.email ? ` (${proof.email})` : ""}.`,
        });
      } catch (error) {
        setMessage({ kind: "error", text: `${label} didn’t connect. ${errorMessage(error)}` });
      }
    });
    return () => {
      live = false;
    };
    // A redirect result belongs to this mount, so a new client or callback identity never replays it.
  }, []);

  useEffect(() => focus?.find()?.focus(), [focus]);

  const accounts = load.kind === "ready" ? [...load.value.accounts].sort((a, b) => order(a.provider) - order(b.provider)) : [];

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
        await reload();
        setMessage({ kind: "success", text: `Connected ${label}${proof.email ? ` (${proof.email})` : ""}.` });
      })
      .catch((error) => setMessage({ kind: "error", text: `${label} didn’t connect. ${errorMessage(error)}` }))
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
        setMessage({ kind: "success", text: `Unlinked ${nameOf(account.provider)}${account.email ? ` (${account.email})` : ""}.` });
        setFocus({ find: () => connectedHeading.current });
      })
      .catch((error) => setMessage({ kind: "error", text: `That account stayed linked. ${errorMessage(error)}` }))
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
        Loading accounts…
      </p>
    );
  } else if (load.kind === "failed") {
    body = (
      <>
        <p className="pbauth-alert pbauth-alert--error" role="alert">
          Your sign-in accounts didn’t load. {load.message}
        </p>
        <button type="button" className="pbauth-button pbauth-button--secondary" onClick={() => setAttempt((n) => n + 1)}>
          Try again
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
            Connected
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
                      <span className="pbauth-list__detail" translate="no">
                        {account.email || "Email not shared"}
                      </span>
                    </span>
                    <span className="pbauth-list__actions">
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            className="pbauth-button pbauth-button--small pbauth-button--danger"
                            disabled={!!busy}
                            aria-label={`Unlink ${who}`}
                            aria-describedby={`${id}-unlink-${account.id}`}
                            onClick={() => unlink(account)}
                          >
                            {busy === account.id ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                            Unlink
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
                            Keep
                          </button>
                        </>
                      ) : accounts.length > 1 ? (
                        <button
                          type="button"
                          className="pbauth-button pbauth-button--small pbauth-button--secondary"
                          disabled={!!busy}
                          aria-label={`Unlink ${who}…`}
                          onClick={() => setUnlinking(account.id)}
                        >
                          Unlink…
                        </button>
                      ) : (
                        <span className="pbauth-badge" title="Your only sign-in. Connect another before unlinking it.">
                          Connected
                        </span>
                      )}
                    </span>
                    {confirming ? (
                      <p className="pbauth-list__confirm" id={`${id}-unlink-${account.id}`}>
                        You can still sign in with your other accounts.
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="pbauth-note">No sign-in accounts yet.</p>
          )}
        </section>
        {available.length ? (
          <section className="pbauth-linked__section" aria-labelledby={`${id}-add`}>
            <h3 className="pbauth-linked__heading" id={`${id}-add`}>
              Add a sign-in
            </h3>
            <ul className="pbauth-list">
              {available.map((provider) => {
                const { label, pb } = PROVIDER_META[provider];
                const count = accounts.filter((a) => toProviderId(a.provider) === provider).length;
                // A limit of 0 blocks the provider, and a missing one allows any number.
                const limit = Math.min(limits[pb] ?? Infinity, allowMultiple ? Infinity : 1);
                const verb = count ? "Connect another" : "Connect";
                return (
                  <li key={provider} className="pbauth-list__item" data-provider={provider}>
                    {tile(provider)}
                    <span className="pbauth-list__text">
                      <span className="pbauth-list__name">{label}</span>
                      <span className="pbauth-list__detail">{count ? `${count} connected` : "Not connected"}</span>
                    </span>
                    <span className="pbauth-list__actions">
                      {count < limit ? (
                        <button
                          type="button"
                          className="pbauth-button pbauth-button--small pbauth-button--secondary"
                          disabled={!!busy}
                          aria-busy={busy === provider || undefined}
                          aria-label={`${verb} ${label} account`}
                          onClick={() => connect(provider)}
                        >
                          {busy === provider ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                          {verb}
                        </button>
                      ) : (
                        <span className="pbauth-badge">
                          {limit === 0 ? "Not available" : allowMultiple ? "Limit reached" : "Connected"}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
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

  return (
    <section className="pbauth pbauth-card pbauth-linked" data-pbauth-theme={theme} aria-labelledby={`${id}-title`}>
      <header className="pbauth-card__header pbauth-linked__header">
        <h2 className="pbauth-card__title" id={`${id}-title`}>
          {title}
        </h2>
        {description ? <p className="pbauth-card__subtitle">{description}</p> : null}
      </header>
      <div className="pbauth-card__body">{body}</div>
    </section>
  );
}
