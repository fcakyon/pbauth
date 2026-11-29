import { ClientResponseError, getTokenPayload, type RecordModel } from "pocketbase";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, fieldCode } from "./errors";
import { ProviderLogo } from "./ProviderLogo";
import { PROVIDER_IDS, PROVIDER_META, pbKeyed } from "./providers";
import { SocialSignIn } from "./SocialSignIn";
import type { PBAuthClient, ProviderId, PublicMethods, RedirectResult, Theme } from "./types";

export type AuthPhase = "sign-in" | "sign-up" | "check-email" | "verify" | "forgot" | "reset-sent" | "reset";

type Message = { kind: "error" | "success"; text: string } | null;
type Load = { kind: "loading" } | { kind: "ready"; value: PublicMethods } | { kind: "failed"; message: string };

export type AuthCardProps = {
  client: PBAuthClient;
  /** methods skips the `getMethods()` request when the page already knows them. */
  methods?: PublicMethods;
  theme?: Theme;
  /** brand is drawn above the title only when given, so the default card stays a plain title and options. */
  brand?: ReactNode;
  title?: string;
  description?: ReactNode;
  /** verifyToken opens the card on email confirmation, as from a `?verify=` link. */
  verifyToken?: string;
  /** resetToken opens the card on choosing a new password, as from a `?reset=` link. */
  resetToken?: string;
  layout?: "icons" | "labels";
  initialPhase?: "sign-in" | "sign-up" | "forgot";
  initialEmail?: string;
  minPasswordLength?: number;
  onAuthenticated: (record: RecordModel) => void;
  legal?: ReactNode;
  /**
   * rememberedStyle shows the last used sign-in as a 1-click button above the other options ("inline"), alone with
   * a link to the others ("collapsed"), or not at all ("off"). A remembered email login prefills the email field.
   */
  rememberedStyle?: "inline" | "collapsed" | "off";
  /** returnTo is the same-site path a redirect sign-in comes back to. It defaults to the current path and query. */
  returnTo?: string;
};

// tokenEmail reads the address PocketBase puts in verification and reset tokens, without checking the token.
const tokenEmail = (token?: string): string => {
  const email = token ? getTokenPayload(token).email : "";
  return typeof email === "string" ? email : "";
};

/** AuthCard is a compact drop-in card for social sign-in and every PocketBase email flow. */
export function AuthCard({
  client,
  methods,
  theme = "auto",
  brand,
  title = "Sign in",
  description,
  verifyToken,
  resetToken,
  layout,
  initialPhase = "sign-in",
  initialEmail,
  minPasswordLength = 8,
  onAuthenticated,
  legal,
  rememberedStyle = "inline",
  returnTo,
}: AuthCardProps): ReactNode {
  const id = useId();
  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [phase, setPhase] = useState<AuthPhase>(verifyToken ? "verify" : resetToken ? "reset" : initialPhase);
  const [remembered] = useState(() => (rememberedStyle === "off" ? null : client.readRememberedLogin()));
  const [email, setEmail] = useState(
    initialEmail ?? (tokenEmail(verifyToken || resetToken) || (remembered?.provider === "email" ? remembered.email : "")),
  );
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  // "remembered" marks the 1-click button busy, apart from the provider tiles.
  const [provider, setProvider] = useState<ProviderId | "remembered" | null>(null);
  const [others, setOthers] = useState(false);
  // A provider just sent this tab back with a ticket, so the card says it is signing in instead of offering options.
  const [finishing, setFinishing] = useState(
    () => typeof window !== "undefined" && /[#&]pbauth_ticket=/.test(window.location.hash),
  );
  const redirect = useRef<Promise<RedirectResult>>(null);
  const [message, setMessage] = useState<Message>(null);
  const [verified, setVerified] = useState<"pending" | "done" | "failed">("pending");
  const confirmed = useRef("");
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);

  useEffect(() => {
    if (methods) return;
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    client.getMethods(controller.signal).then(
      (value) => setLoad({ kind: "ready", value }),
      (error) => {
        if (!controller.signal.aborted) setLoad({ kind: "failed", message: errorMessage(error) });
      },
    );
    return () => controller.abort();
  }, [client, methods, attempt]);

  // StrictMode replays effects, and a verification token works once, so each token is confirmed once.
  useEffect(() => {
    if (!verifyToken || confirmed.current === verifyToken) return;
    confirmed.current = verifyToken;
    setVerified("pending");
    client.confirmEmailVerification(verifyToken).then(
      () => setVerified("done"),
      () => setVerified("failed"),
    );
  }, [client, verifyToken]);

  // StrictMode replays effects after the URL lost its ticket, so the first call's promise is kept and read again.
  useEffect(() => {
    redirect.current ??= client.completeRedirect();
    let live = true;
    void redirect.current.then((result) => {
      if (!live) return;
      setFinishing(false);
      if (result.kind === "login") onAuthenticated(result.auth.record);
      else if (result.kind === "error") setMessage({ kind: "error", text: result.message });
    });
    return () => {
      live = false;
    };
    // A redirect result belongs to this mount, so a new client or onAuthenticated identity never replays it.
  }, []);

  // A phase change the user caused moves focus to the new heading, so screen readers announce the step.
  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    heading.current?.focus();
  }, [phase]);

  const move = (next: AuthPhase, note: Message = null) => {
    focusHeading.current = true;
    setPhase(next);
    setPassword("");
    setMessage(note);
  };

  const run = async (work: () => Promise<void>, describe: (error: unknown) => string = errorMessage) => {
    setBusy(true);
    setMessage(null);
    try {
      await work();
    } catch (error) {
      setMessage({ kind: "error", text: describe(error) });
    } finally {
      setBusy(false);
    }
  };

  const resolved = methods ?? (load.kind === "ready" ? load.value : null);
  const enabled = pbKeyed(resolved?.providers);
  const social = PROVIDER_IDS.filter((p) => enabled[PROVIDER_META[p].pb]);
  const view: AuthPhase =
    (phase === "sign-up" && !resolved?.signup) || (phase === "forgot" && !resolved?.password_reset) ? "sign-in" : phase;

  const saved =
    remembered &&
    view === "sign-in" &&
    (remembered.provider === "email" ? !!resolved?.email_password : social.includes(remembered.provider))
      ? remembered
      : null;
  const savedProvider = saved && saved.provider !== "email" ? saved.provider : null;
  const collapsed = !!savedProvider && rememberedStyle === "collapsed";

  // Tiles send no login hint, so the provider shows its account chooser. Only the 1-click button preselects one.
  // In popup mode the popup opens before anything is awaited, so this must run straight from the press.
  const signInWith = (next: ProviderId, emailHint?: string) => {
    setMessage(null);
    setProvider(emailHint ? "remembered" : next);
    client
      .signInWithProvider(next, emailHint ? { emailHint, returnTo } : { returnTo })
      .then(
        ({ record }) => onAuthenticated(record),
        (error) =>
          setMessage({
            kind: "error",
            text: `Sign in with ${PROVIDER_META[next].label} didn’t finish. ${errorMessage(error)}`,
          }),
      )
      .finally(() => setProvider(null));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (view === "sign-in")
      void run(
        async () => onAuthenticated((await client.signInWithEmail(email, password)).record),
        (error) =>
          error instanceof ClientResponseError && error.status === 400
            ? "That email and password don’t match. Try again or reset your password."
            : errorMessage(error),
      );
    else if (view === "sign-up")
      void run(
        async () => {
          await client.signUpWithEmail(email, password, name.trim() || undefined);
          if (resolved?.email_verification) move("check-email");
          else onAuthenticated((await client.signInWithEmail(email, password)).record);
        },
        (error) =>
          fieldCode(error, "email") === "validation_not_unique"
            ? "An account with this email already exists. Sign in instead."
            : errorMessage(error),
      );
    else if (view === "forgot")
      void run(async () => {
        await client.requestPasswordReset(email);
        move("reset-sent");
      });
    else if (view === "reset" && resetToken)
      void run(async () => {
        await client.confirmPasswordReset(resetToken, password);
        const address = tokenEmail(resetToken);
        const saved: Message = { kind: "success", text: "Password saved. Sign in with your new password." };
        if (!address) return move("sign-in", saved);
        setEmail(address);
        const signedIn = await client.signInWithEmail(address, password).catch(() => null);
        if (signedIn) onAuthenticated(signedIn.record);
        else move("sign-in", saved);
      });
  };

  const resend = (work: () => Promise<unknown>, text: string) =>
    run(async () => {
      await work();
      setMessage({ kind: "success", text });
    });

  const socialBlock =
    (view === "sign-in" || view === "sign-up") && social.length ? (
      <SocialSignIn
        providers={social}
        layout={layout}
        pending={provider === "remembered" ? null : provider}
        disabled={busy || provider === "remembered"}
        onSelect={(next) => signInWith(next)}
      />
    ) : null;
  const emailOn = !!resolved?.email_password;

  const emailField = (
    <div className="pbauth-field">
      <div className="pbauth-field__row">
        <label className="pbauth-label" htmlFor={`${id}-email`}>
          Email
        </label>
        {saved?.provider === "email" && email === saved.email ? <span className="pbauth-badge">Last used</span> : null}
      </div>
      <input
        id={`${id}-email`}
        className="pbauth-input"
        name="email"
        type="email"
        autoComplete={view === "sign-up" ? "email" : "username"}
        inputMode="email"
        placeholder="you@example.com"
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
    </div>
  );

  const passwordField = (labelText: string, trailing?: ReactNode) => (
    <PasswordField
      id={`${id}-password`}
      label={labelText}
      value={password}
      onChange={setPassword}
      autoComplete={view === "sign-in" ? "current-password" : "new-password"}
      minLength={view === "sign-in" ? undefined : minPasswordLength}
      help={view === "sign-in" ? undefined : `At least ${minPasswordLength} characters.`}
      trailing={trailing}
    />
  );

  const alert = message ? (
    <p
      className={`pbauth-alert pbauth-alert--${message.kind}`}
      role={message.kind === "error" ? "alert" : "status"}
    >
      {message.text}
    </p>
  ) : null;

  const rememberedButton =
    saved && savedProvider ? (
      <button
        type="button"
        className="pbauth-remembered"
        aria-label={`Continue with ${PROVIDER_META[savedProvider].label} as ${saved.email}`}
        aria-busy={provider === "remembered" || undefined}
        disabled={busy || !!provider}
        onClick={() => signInWith(savedProvider, saved.email)}
      >
        {provider === "remembered" ? (
          <span className="pbauth-spinner" aria-hidden="true" />
        ) : (
          <ProviderLogo provider={savedProvider} />
        )}
        <span className="pbauth-remembered__email" title={saved.email} translate="no">
          {saved.email}
        </span>
        <span className="pbauth-badge">Last used</span>
      </button>
    ) : null;

  const back = (
    <button type="button" className="pbauth-button pbauth-button--secondary" onClick={() => move("sign-in")}>
      Back to sign in
    </button>
  );

  let header: { title: string; subtitle?: ReactNode; icon?: ReactNode };
  let body: ReactNode;

  if (view === "verify") {
    header =
      verified === "pending"
        ? { title: "Confirming your email", subtitle: "One moment…", icon: <Badge icon="mail" /> }
        : verified === "done"
          ? { title: "Email confirmed", subtitle: "You can sign in now.", icon: <Badge icon="check" tone="success" /> }
          : {
              title: "This link didn’t work",
              subtitle: "It may have expired or been used already. Sign in to get a new one.",
              icon: <Badge icon="alert" tone="error" />,
            };
    body =
      verified === "pending" ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          <span className="pbauth-spinner" aria-hidden="true" /> Confirming…
        </p>
      ) : (
        <button
          type="button"
          className={`pbauth-button pbauth-button--${verified === "done" ? "primary" : "secondary"}`}
          onClick={() => move("sign-in")}
        >
          {verified === "done" ? "Continue to sign in" : "Back to sign in"}
        </button>
      );
  } else if (view === "check-email" || view === "reset-sent") {
    const signup = view === "check-email";
    header = {
      title: "Check your email",
      subtitle: signup ? (
        <>
          We sent a confirmation link to <strong translate="no">{email}</strong>. Open it to finish creating your
          account.
        </>
      ) : (
        <>
          If an account exists for <strong translate="no">{email}</strong>, a link to reset your password is on its
          way.
        </>
      ),
      icon: <Badge icon="mail" />,
    };
    body = (
      <>
        {alert}
        <button
          type="button"
          className="pbauth-button pbauth-button--primary"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() =>
            void (signup
              ? resend(() => client.requestEmailVerification(email), "We sent another confirmation email.")
              : resend(() => client.requestPasswordReset(email), "We sent another reset link."))
          }
        >
          {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
          {signup ? "Resend confirmation email" : "Resend reset link"}
        </button>
        {back}
      </>
    );
  } else if (view === "forgot" || view === "reset") {
    const forgot = view === "forgot";
    header = forgot
      ? { title: "Reset your password", subtitle: "Enter your email and we’ll send you a link to choose a new one." }
      : { title: "Choose a new password", subtitle: "Use it the next time you sign in." };
    body = (
      <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy}>
          {forgot ? emailField : passwordField("New password")}
          {alert}
          <button type="submit" className="pbauth-button pbauth-button--primary">
            {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
            {forgot ? "Send reset link" : "Save password"}
          </button>
          {forgot ? back : null}
        </fieldset>
      </form>
    );
  } else {
    const signup = view === "sign-up";
    header = { title: signup ? "Create your account" : title, subtitle: signup ? undefined : description };
    body =
      load.kind === "failed" && !methods ? (
        <>
          <p className="pbauth-alert pbauth-alert--error" role="alert">
            Sign-in options didn’t load. {load.message}
          </p>
          <button
            type="button"
            className="pbauth-button pbauth-button--secondary"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Try again
          </button>
        </>
      ) : finishing ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          <span className="pbauth-spinner" aria-hidden="true" /> Signing you in…
        </p>
      ) : !resolved ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          Loading sign-in options…
        </p>
      ) : !social.length && !emailOn ? (
        <p className="pbauth-note pbauth-note--center">
          No sign-in methods are set up yet.
        </p>
      ) : collapsed && !others ? (
        <>
          {rememberedButton}
          {alert}
          <p className="pbauth-remembered-switch">
            <button type="button" className="pbauth-link" onClick={() => setOthers(true)}>
              Sign in with another account
            </button>
          </p>
        </>
      ) : (
        <>
          {collapsed ? null : rememberedButton}
          {rememberedButton && !collapsed ? (
            <div className="pbauth-divider" role="separator">
              or
            </div>
          ) : null}
          {socialBlock}
          {socialBlock && emailOn ? (
            <div className="pbauth-divider" role="separator">
              or
            </div>
          ) : null}
          {emailOn ? (
            <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
              <fieldset disabled={busy || !!provider}>
                {emailField}
                {signup ? (
                  <div className="pbauth-field">
                    <label className="pbauth-label" htmlFor={`${id}-name`}>
                      Name <span className="pbauth-label__hint">(optional)</span>
                    </label>
                    <input
                      id={`${id}-name`}
                      className="pbauth-input"
                      name="name"
                      autoComplete="name"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                    />
                  </div>
                ) : null}
                {passwordField(
                  "Password",
                  !signup && resolved.password_reset ? (
                    <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("forgot")}>
                      Forgot password?
                    </button>
                  ) : undefined,
                )}
                {alert}
                <button type="submit" className="pbauth-button pbauth-button--primary">
                  {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                  {signup ? "Create account" : "Sign in"}
                </button>
              </fieldset>
            </form>
          ) : (
            alert
          )}
          {collapsed ? (
            <p className="pbauth-remembered-switch">
              <button type="button" className="pbauth-link" onClick={() => setOthers(false)}>
                Use saved account
              </button>
            </p>
          ) : null}
          {emailOn && resolved.signup ? (
            <p className="pbauth-switch">
              {signup ? "Already have an account? " : "Don’t have an account? "}
              <button type="button" className="pbauth-link" onClick={() => move(signup ? "sign-in" : "sign-up")}>
                {signup ? "Sign in" : "Create account"}
              </button>
            </p>
          ) : null}
        </>
      );
  }

  return (
    <section
      className="pbauth pbauth-card"
      data-pbauth-theme={theme}
      data-phase={view}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header">
        {brand ? <div className="pbauth-card__brand">{brand}</div> : null}
        {header.icon}
        <h2 id={`${id}-title`} className="pbauth-card__title" ref={heading} tabIndex={-1}>
          {header.title}
        </h2>
        {header.subtitle ? <p className="pbauth-card__subtitle">{header.subtitle}</p> : null}
      </header>
      <div className="pbauth-card__body">{body}</div>
      {legal ? <footer className="pbauth-card__legal">{legal}</footer> : null}
    </section>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  autoComplete,
  minLength,
  help,
  trailing,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  minLength?: number;
  help?: string;
  trailing?: ReactNode;
}): ReactNode {
  const [visible, setVisible] = useState(false);
  return (
    <div className="pbauth-field">
      <div className="pbauth-field__row">
        <label className="pbauth-label" htmlFor={id}>
          {label}
        </label>
        {trailing}
      </div>
      <span className="pbauth-password">
        <input
          id={id}
          className="pbauth-input"
          name="password"
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          minLength={minLength}
          required
          value={value}
          aria-describedby={help ? `${id}-help` : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="pbauth-password__toggle"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible(!visible)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {visible ? <path d="m3 3 18 18" /> : null}
          </svg>
        </button>
      </span>
      {help ? (
        <p className="pbauth-field__help" id={`${id}-help`}>
          {help}
        </p>
      ) : null}
    </div>
  );
}

const ICONS = {
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.5v.01" />
    </>
  ),
};

function Badge({ icon, tone }: { icon: keyof typeof ICONS; tone?: "success" | "error" }): ReactNode {
  return (
    <span className={`pbauth-icon-badge${tone ? ` pbauth-icon-badge--${tone}` : ""}`} aria-hidden="true">
      <svg viewBox="0 0 24 24">{ICONS[icon]}</svg>
    </span>
  );
}
