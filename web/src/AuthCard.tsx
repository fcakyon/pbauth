import { ClientResponseError, getTokenPayload, type RecordModel } from "pocketbase";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { errorMessage, fieldCode, localizedRedirectError } from "./errors";
import { formatMessage, renderRichMessage, usePBAuthLocale, type PBAuthLocaleProps } from "./i18n";
import { ProviderLogo } from "./ProviderLogo";
import { PROVIDER_IDS, PROVIDER_META, pbKeyed } from "./providers";
import { SocialSignIn } from "./SocialSignIn";
import type { PBAuthClient, ProviderId, PublicMethods, RedirectResult, Theme } from "./types";

export type AuthPhase =
  | "sign-in"
  | "sign-up"
  | "check-email"
  | "verify"
  | "verify-otp"
  | "forgot"
  | "reset-sent"
  | "reset"
  | "reset-otp"
  | "otp-request"
  | "otp-verify";

type Message = { kind: "error" | "success"; text: string } | null;
type Load = { kind: "loading" } | { kind: "ready"; value: PublicMethods } | { kind: "failed"; error: unknown };

const RESEND_COOLDOWN_SECONDS = 30;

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
  initialPhase?: "sign-in" | "sign-up" | "forgot" | "otp-request";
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
} & PBAuthLocaleProps;

// tokenEmail reads the address PocketBase puts in verification and reset tokens, without checking the token.
const tokenEmail = (token?: string): string => {
  const email = token ? getTokenPayload(token).email : "";
  return typeof email === "string" ? email : "";
};

function sanitizeDigits(raw: string, length: number): string {
  return raw.replace(/\D+/g, "").slice(0, length);
}

/** AuthCard is a compact drop-in card for social sign-in, 6-digit OTP verification/reset, and PocketBase email flows. */
export function AuthCard({
  client,
  methods,
  theme = "auto",
  brand,
  title,
  description,
  verifyToken,
  resetToken,
  layout,
  initialPhase = "sign-in",
  initialEmail,
  minPasswordLength,
  onAuthenticated,
  legal,
  rememberedStyle = "inline",
  returnTo,
  locale,
  dir,
  messages,
}: AuthCardProps): ReactNode {
  const id = useId();
  const { dir: resolvedDir, messages: m } = usePBAuthLocale({ locale, dir, messages });
  const mRef = useRef(m);
  mRef.current = m;

  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [phase, setPhase] = useState<AuthPhase>(verifyToken ? "verify" : resetToken ? "reset" : initialPhase);
  const [remembered] = useState(() => (rememberedStyle === "off" ? null : client.readRememberedLogin()));
  const [email, setEmail] = useState(
    initialEmail ??
      (tokenEmail(verifyToken || resetToken) || (remembered?.provider === "email" ? remembered.email : "")),
  );
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [otpId, setOtpId] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [cooldown, setCooldown] = useState(0);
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
        if (!controller.signal.aborted) setLoad({ kind: "failed", error });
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
      else if (result.kind === "error")
        setMessage({ kind: "error", text: localizedRedirectError(result, mRef.current) });
    });
    return () => {
      live = false;
    };
    // A redirect result belongs to this mount, so a new client or onAuthenticated identity never replays it.
  }, []);

  // Resend cooldown timer counts down once per second while > 0.
  const cooling = cooldown > 0;
  useEffect(() => {
    if (!cooling) return;
    const timer = setInterval(() => setCooldown((c) => (c <= 1 ? 0 : c - 1)), 1000);
    return () => clearInterval(timer);
  }, [cooling]);

  // A phase change the user caused moves focus to the new heading, so screen readers announce the step.
  useEffect(() => {
    if (!focusHeading.current) return;
    focusHeading.current = false;
    heading.current?.focus();
  }, [phase]);

  const resolved = methods ?? (load.kind === "ready" ? load.value : null);
  const verifyMode = resolved?.verification_mode ?? "otp";
  const resetMode = resolved?.password_reset_mode ?? "otp";
  const otpLength = resolved?.otp_length ?? 6;
  const effectiveMinPasswordLength = minPasswordLength ?? resolved?.min_password_length ?? 8;
  const enabled = pbKeyed(resolved?.providers);
  const social = PROVIDER_IDS.filter((p) => enabled[PROVIDER_META[p].pb]);
  const emailOn = !!resolved?.email_password;
  const otpLoginOn = !!resolved?.otp_login;

  let view: AuthPhase = phase;
  if (phase === "sign-up" && !resolved?.signup) view = "sign-in";
  else if (phase === "forgot" && !resolved?.password_reset) view = "sign-in";
  else if ((phase === "otp-request" || phase === "otp-verify") && !otpLoginOn) view = "sign-in";
  else if (phase === "sign-in" && !emailOn && otpLoginOn) view = "otp-request";

  const move = (next: AuthPhase, note: Message = null) => {
    focusHeading.current = true;
    setPhase(next);
    setPassword("");
    setOtpCode("");
    if (next !== "verify-otp") {
      setSignupPassword("");
    }
    if (next !== "verify-otp" && next !== "reset-otp" && next !== "otp-verify") {
      setOtpId("");
      setCooldown(0);
    }
    setMessage(note);
  };

  const run = async (
    work: () => Promise<void>,
    describe: (error: unknown) => string = (err) => errorMessage(err, m, effectiveMinPasswordLength),
  ) => {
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

  const saved =
    remembered &&
    view === "sign-in" &&
    (remembered.provider === "email" ? emailOn : social.includes(remembered.provider))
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
            text: formatMessage(m.providerNotFinished, {
              provider: PROVIDER_META[next].label,
              error: errorMessage(error, m, effectiveMinPasswordLength),
            }),
          }),
      )
      .finally(() => setProvider(null));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (view === "sign-in") {
      void run(
        async () => {
          try {
            onAuthenticated((await client.signInWithEmail(email, password)).record);
          } catch (error) {
            if (
              error instanceof ClientResponseError &&
              error.status === 403 &&
              resolved?.email_verification &&
              verifyMode === "otp" &&
              String(error.response?.message ?? "")
                .toLowerCase()
                .includes("collection requirements to authenticate")
            ) {
              const res = await client.requestEmailVerificationOTP(email);
              setOtpId(res.otpId);
              setSignupPassword(password);
              setCooldown(RESEND_COOLDOWN_SECONDS);
              move("verify-otp");
              return;
            }
            throw error;
          }
        },
        (error) =>
          error instanceof ClientResponseError &&
          error.status === 400 &&
          !error.response?.message &&
          !Object.keys((error.response?.data as Record<string, unknown>) ?? {}).length
            ? m.wrongEmailOrPassword
            : errorMessage(error, m, effectiveMinPasswordLength),
      );
    } else if (view === "sign-up") {
      void run(
        async () => {
          const verificationOn = !!resolved?.email_verification;
          await client.signUpWithEmail(email, password, name.trim() || undefined, {
            sendVerificationLink: verificationOn && verifyMode === "link",
          });
          if (!verificationOn) {
            onAuthenticated((await client.signInWithEmail(email, password)).record);
          } else if (verifyMode === "link") {
            move("check-email");
          } else {
            const res = await client.requestEmailVerificationOTP(email);
            setOtpId(res.otpId);
            setSignupPassword(password);
            setCooldown(RESEND_COOLDOWN_SECONDS);
            move("verify-otp");
          }
        },
        (error) =>
          fieldCode(error, "email") === "validation_not_unique"
            ? m.emailAlreadyExists
            : errorMessage(error, m, effectiveMinPasswordLength),
      );
    } else if (view === "verify-otp") {
      void run(async () => {
        const pw = signupPassword || password;
        const auth = await client.confirmEmailVerificationOTP(otpId, otpCode, pw);
        setSignupPassword("");
        onAuthenticated(auth.record);
      });
    } else if (view === "forgot") {
      void run(async () => {
        if (resetMode === "link") {
          await client.requestPasswordReset(email);
          move("reset-sent");
        } else {
          const res = await client.requestPasswordResetOTP(email);
          setOtpId(res.otpId);
          setCooldown(RESEND_COOLDOWN_SECONDS);
          move("reset-otp");
        }
      });
    } else if (view === "reset-otp") {
      void run(async () => {
        const auth = await client.confirmPasswordResetOTP(otpId, otpCode, password);
        onAuthenticated(auth.record);
      });
    } else if (view === "reset" && resetToken) {
      void run(async () => {
        await client.confirmPasswordReset(resetToken, password);
        const address = tokenEmail(resetToken);
        const savedMsg: Message = { kind: "success", text: m.passwordSavedStatus };
        if (!address) return move("sign-in", savedMsg);
        setEmail(address);
        const signedIn = await client.signInWithEmail(address, password).catch(() => null);
        if (signedIn) onAuthenticated(signedIn.record);
        else move("sign-in", savedMsg);
      });
    } else if (view === "otp-request") {
      void run(async () => {
        const res = await client.requestOTP(email);
        setOtpId(res.otpId);
        setCooldown(RESEND_COOLDOWN_SECONDS);
        move("otp-verify");
      });
    } else if (view === "otp-verify") {
      void run(async () => {
        const auth = await client.signInWithOTP(otpId, otpCode);
        onAuthenticated(auth.record);
      });
    }
  };

  const resendLink = (work: () => Promise<unknown>, text: string) =>
    run(async () => {
      await work();
      setMessage({ kind: "success", text });
    });

  const resendOTP = (work: () => Promise<{ otpId: string }>) =>
    run(async () => {
      const res = await work();
      setOtpId(res.otpId);
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setMessage({ kind: "success", text: m.resentCodeStatus });
    });

  const resendOTPButton = (work: () => Promise<{ otpId: string }>) => (
    <button
      type="button"
      className="pbauth-link pbauth-link--small"
      disabled={busy || cooldown > 0}
      onClick={() => void resendOTP(work)}
    >
      {cooldown > 0 ? formatMessage(m.resendCodeWaitButton, { seconds: cooldown }) : m.resendCodeButton}
    </button>
  );

  const socialBlock =
    (view === "sign-in" || view === "sign-up" || (view === "otp-request" && !emailOn)) && social.length ? (
      <SocialSignIn
        providers={social}
        layout={layout}
        pending={provider === "remembered" ? null : provider}
        disabled={busy || provider === "remembered"}
        locale={locale}
        dir={dir}
        messages={messages}
        onSelect={(next) => signInWith(next)}
      />
    ) : null;

  const emailField = (
    <div className="pbauth-field">
      <div className="pbauth-field__row">
        <label className="pbauth-label" htmlFor={`${id}-email`}>
          {m.email}
        </label>
        {saved?.provider === "email" && email === saved.email ? (
          <span className="pbauth-badge">{m.lastUsed}</span>
        ) : null}
      </div>
      <input
        id={`${id}-email`}
        className="pbauth-input"
        name="email"
        type="email"
        autoComplete={view === "sign-up" ? "email" : "username"}
        inputMode="email"
        dir="ltr"
        placeholder={m.emailPlaceholder}
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
    </div>
  );

  const passwordField = (labelText: string, trailing?: ReactNode, fieldId = `${id}-password`, autoComp?: string) => (
    <PasswordField
      id={fieldId}
      label={labelText}
      value={password}
      onChange={setPassword}
      autoComplete={autoComp ?? (view === "sign-in" ? "current-password" : "new-password")}
      minLength={view === "sign-in" ? undefined : effectiveMinPasswordLength}
      help={
        view === "sign-in" ? undefined : formatMessage(m.passwordMinLengthHelp, { min: effectiveMinPasswordLength })
      }
      trailing={trailing}
      showLabel={m.showPassword}
      hideLabel={m.hidePassword}
    />
  );

  const otpField = (showLabel = false) => (
    <OTPCodeField
      id={`${id}-otp`}
      label={m.otpCodeLabel}
      showLabel={showLabel}
      invalid={message?.kind === "error"}
      length={otpLength}
      value={otpCode}
      onChange={setOtpCode}
    />
  );

  const alert = message ? (
    <p className={`pbauth-alert pbauth-alert--${message.kind}`} role={message.kind === "error" ? "alert" : "status"}>
      {message.text}
    </p>
  ) : null;

  const rememberedButton =
    saved && savedProvider ? (
      <button
        type="button"
        className="pbauth-remembered"
        aria-label={formatMessage(m.continueWithProviderAs, {
          provider: PROVIDER_META[savedProvider].label,
          email: saved.email,
        })}
        aria-busy={provider === "remembered" || undefined}
        disabled={busy || !!provider}
        onClick={() => signInWith(savedProvider, saved.email)}
      >
        {provider === "remembered" ? (
          <span className="pbauth-spinner" aria-hidden="true" />
        ) : (
          <ProviderLogo provider={savedProvider} />
        )}
        <span className="pbauth-remembered__email" title={saved.email} translate="no" dir="ltr">
          {saved.email}
        </span>
        <span className="pbauth-badge">{m.lastUsed}</span>
      </button>
    ) : null;

  const back = (
    <p className="pbauth-switch">
      <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("sign-in")}>
        {m.backToSignIn}
      </button>
    </p>
  );

  const otpFooter = (work: () => Promise<{ otpId: string }>) => (
    <div className="pbauth-otp-footer">
      {resendOTPButton(work)}
      <span className="pbauth-otp-footer__dot" aria-hidden="true">
        ·
      </span>
      <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("sign-in")}>
        {m.backToSignIn}
      </button>
    </div>
  );

  const emailStrong = (
    <strong translate="no" dir="ltr">
      {email}
    </strong>
  );

  let header: { title: string; subtitle?: ReactNode; icon?: ReactNode };
  let body: ReactNode;

  if (view === "verify") {
    header =
      verified === "pending"
        ? { title: m.confirmingEmailTitle, subtitle: m.confirmingEmailSubtitle, icon: <Badge icon="mail" /> }
        : verified === "done"
          ? {
              title: m.emailConfirmedTitle,
              subtitle: m.emailConfirmedSubtitle,
              icon: <Badge icon="check" tone="success" />,
            }
          : {
              title: m.invalidVerifyLinkTitle,
              subtitle: m.invalidVerifyLinkSubtitle,
              icon: <Badge icon="alert" tone="error" />,
            };
    body =
      verified === "pending" ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          <span className="pbauth-spinner" aria-hidden="true" /> {m.confirmingStatus}
        </p>
      ) : (
        <button
          type="button"
          className={`pbauth-button pbauth-button--${verified === "done" ? "primary" : "secondary"}`}
          onClick={() => move("sign-in")}
        >
          {verified === "done" ? m.continueToSignIn : m.backToSignIn}
        </button>
      );
  } else if (view === "check-email" || view === "reset-sent") {
    const signup = view === "check-email";
    header = {
      title: m.checkEmailTitle,
      subtitle: renderRichMessage(signup ? m.checkEmailVerifySubtitle : m.checkEmailResetSubtitle, {
        email: emailStrong,
      }),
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
              ? resendLink(() => client.requestEmailVerification(email), m.resentConfirmationStatus)
              : resendLink(() => client.requestPasswordReset(email), m.resentResetLinkStatus))
          }
        >
          {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
          {signup ? m.resendConfirmationButton : m.resendResetLinkButton}
        </button>
        {back}
      </>
    );
  } else if (view === "verify-otp" || view === "otp-verify") {
    const isVerify = view === "verify-otp";
    header = {
      title: isVerify ? m.otpVerifyTitle : m.otpLoginVerifyTitle,
      subtitle: renderRichMessage(isVerify ? m.otpVerifySubtitle : m.otpLoginVerifySubtitle, {
        length: otpLength,
        email: emailStrong,
      }),
    };
    body = (
      <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy}>
          {otpField(false)}
          {isVerify && !signupPassword
            ? passwordField(m.password, undefined, `${id}-verify-pw`, "current-password")
            : null}
          {alert}
          <button type="submit" className="pbauth-button pbauth-button--primary">
            {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
            {isVerify ? m.verifyCodeButton : m.signInWithCodeButton}
          </button>
          {otpFooter(() => (isVerify ? client.requestEmailVerificationOTP(email) : client.requestOTP(email)))}
        </fieldset>
      </form>
    );
  } else if (view === "reset-otp") {
    header = {
      title: m.otpResetTitle,
      subtitle: renderRichMessage(m.otpResetSubtitle, { length: otpLength, email: emailStrong }),
    };
    body = (
      <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy}>
          {otpField(true)}
          {passwordField(m.newPassword)}
          {alert}
          <button type="submit" className="pbauth-button pbauth-button--primary">
            {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
            {m.savePasswordButton}
          </button>
          {otpFooter(() => client.requestPasswordResetOTP(email))}
        </fieldset>
      </form>
    );
  } else if (view === "forgot" || view === "reset") {
    const forgot = view === "forgot";
    header = forgot
      ? {
          title: m.forgotPasswordTitle,
          subtitle: resetMode === "link" ? m.forgotPasswordLinkSubtitle : m.forgotPasswordSubtitle,
        }
      : { title: m.resetPasswordTitle, subtitle: m.resetPasswordSubtitle };
    body = (
      <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
        <fieldset disabled={busy}>
          {forgot ? emailField : passwordField(m.newPassword)}
          {alert}
          <button type="submit" className="pbauth-button pbauth-button--primary">
            {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
            {forgot ? (resetMode === "link" ? m.sendResetLinkButton : m.sendResetCodeButton) : m.savePasswordButton}
          </button>
          {forgot ? back : null}
        </fieldset>
      </form>
    );
  } else if (view === "otp-request") {
    header = { title: m.otpSignInTitle, subtitle: m.otpSignInSubtitle };
    body = (
      <>
        {!emailOn ? socialBlock : null}
        {!emailOn && socialBlock ? (
          <div className="pbauth-divider" role="separator">
            {m.or}
          </div>
        ) : null}
        <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
          <fieldset disabled={busy}>
            {emailField}
            {alert}
            <button type="submit" className="pbauth-button pbauth-button--primary">
              {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
              {m.sendSignInCodeButton}
            </button>
            {emailOn ? (
              <p className="pbauth-switch">
                <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("sign-in")}>
                  {m.signInWithPasswordLink}
                </button>
              </p>
            ) : null}
          </fieldset>
        </form>
      </>
    );
  } else {
    const signup = view === "sign-up";
    header = { title: signup ? m.signUpTitle : (title ?? m.signInTitle), subtitle: signup ? undefined : description };
    body =
      load.kind === "failed" && !methods ? (
        <>
          <p className="pbauth-alert pbauth-alert--error" role="alert">
            {formatMessage(m.failedLoadMethods, { error: errorMessage(load.error, m, effectiveMinPasswordLength) })}
          </p>
          <button
            type="button"
            className="pbauth-button pbauth-button--secondary"
            onClick={() => setAttempt((n) => n + 1)}
          >
            {m.tryAgain}
          </button>
        </>
      ) : finishing ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          <span className="pbauth-spinner" aria-hidden="true" /> {m.signingInStatus}
        </p>
      ) : !resolved ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          {m.loadingOptionsStatus}
        </p>
      ) : !social.length && !emailOn && !otpLoginOn ? (
        <p className="pbauth-note pbauth-note--center">{m.noMethodsConfigured}</p>
      ) : collapsed && !others ? (
        <>
          {rememberedButton}
          {alert}
          <p className="pbauth-remembered-switch">
            <button type="button" className="pbauth-link" onClick={() => setOthers(true)}>
              {m.signInWithAnotherAccount}
            </button>
          </p>
        </>
      ) : (
        <>
          {collapsed ? null : rememberedButton}
          {rememberedButton && !collapsed ? (
            <div className="pbauth-divider" role="separator">
              {m.or}
            </div>
          ) : null}
          {socialBlock}
          {socialBlock && emailOn ? (
            <div className="pbauth-divider" role="separator">
              {m.or}
            </div>
          ) : null}
          {emailOn ? (
            <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
              <fieldset disabled={busy || !!provider}>
                {emailField}
                {signup ? (
                  <div className="pbauth-field">
                    <label className="pbauth-label" htmlFor={`${id}-name`}>
                      {m.name} <span className="pbauth-label__hint">{m.optional}</span>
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
                  m.password,
                  !signup && resolved.password_reset ? (
                    <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("forgot")}>
                      {m.forgotPasswordLink}
                    </button>
                  ) : undefined,
                )}
                {alert}
                <button type="submit" className="pbauth-button pbauth-button--primary">
                  {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
                  {signup ? m.createAccountButton : m.signInButton}
                </button>
              </fieldset>
            </form>
          ) : (
            alert
          )}
          {!signup && emailOn && otpLoginOn ? (
            <p className="pbauth-switch">
              <button type="button" className="pbauth-link" onClick={() => move("otp-request")}>
                {m.useOneTimeCodeLink}
              </button>
            </p>
          ) : null}
          {collapsed ? (
            <p className="pbauth-remembered-switch">
              <button type="button" className="pbauth-link" onClick={() => setOthers(false)}>
                {m.useSavedAccount}
              </button>
            </p>
          ) : null}
          {emailOn && resolved.signup ? (
            <p className="pbauth-switch">
              {signup ? `${m.alreadyHaveAccount} ` : `${m.dontHaveAccount} `}
              <button type="button" className="pbauth-link" onClick={() => move(signup ? "sign-in" : "sign-up")}>
                {signup ? m.signInButton : m.createAccountButton}
              </button>
            </p>
          ) : null}
        </>
      );
  }

  const showLegal = !!legal && (view === "sign-in" || view === "sign-up" || view === "otp-request");

  return (
    <section
      className="pbauth pbauth-card"
      data-pbauth-theme={theme}
      data-phase={view}
      dir={resolvedDir}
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
      {showLegal ? <footer className="pbauth-card__legal">{legal}</footer> : null}
    </section>
  );
}

function OTPCodeField({
  id,
  label,
  showLabel,
  invalid,
  length,
  value,
  onChange,
}: {
  id: string;
  label: string;
  showLabel: boolean;
  invalid?: boolean;
  length: number;
  value: string;
  onChange: (value: string) => void;
}): ReactNode {
  const [focused, setFocused] = useState(false);
  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    const cleaned = sanitizeDigits(pasted, length);
    if (cleaned) {
      event.preventDefault();
      onChange(cleaned);
    }
  };
  const activeIndex = Math.min(value.length, length - 1);
  return (
    <div className="pbauth-field">
      <label className={showLabel ? "pbauth-label" : "pbauth-sr-only"} htmlFor={id}>
        {label}
      </label>
      <div
        className="pbauth-otp"
        data-length={length}
        data-focused={focused || undefined}
        data-invalid={invalid || undefined}
        dir="ltr"
      >
        <input
          id={id}
          className="pbauth-otp__input"
          name="one-time-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          dir="ltr"
          minLength={length}
          maxLength={length}
          required
          value={value}
          aria-invalid={invalid || undefined}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(event) => onChange(sanitizeDigits(event.target.value, length))}
          onPaste={handlePaste}
        />
        <div className="pbauth-otp__slots" aria-hidden="true">
          {Array.from({ length }, (_, idx) => {
            const digit = value[idx] ?? "";
            const isActive = focused && idx === activeIndex;
            return (
              <Fragment key={idx}>
                {length === 6 && idx === 3 ? <span className="pbauth-otp__sep" /> : null}
                <span
                  className="pbauth-otp__slot"
                  data-filled={digit ? "true" : undefined}
                  data-active={isActive ? "true" : undefined}
                >
                  {digit || (isActive ? <span className="pbauth-otp__caret" /> : null)}
                </span>
              </Fragment>
            );
          })}
        </div>
      </div>
    </div>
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
  showLabel,
  hideLabel,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  minLength?: number;
  help?: string;
  trailing?: ReactNode;
  showLabel: string;
  hideLabel: string;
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
          aria-label={visible ? hideLabel : showLabel}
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
