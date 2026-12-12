import { ClientResponseError, getTokenPayload, type RecordModel } from "pocketbase";
import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { usePBAuthInheritedTheme } from "./AuthPage";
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
type InvalidTarget = "otp" | "password" | "both" | null;
type Load = { kind: "loading" } | { kind: "ready"; value: PublicMethods } | { kind: "failed"; error: unknown };

const RESEND_COOLDOWN_SECONDS = 30;

export type AuthCardProps = {
  client: PBAuthClient;
  /** methods skips the `getMethods()` request when the page already knows them. */
  methods?: PublicMethods;
  theme?: Theme;
  /** brand is drawn above the title only when given, so the default card stays a plain title and options. */
  brand?: ReactNode;
  /** Use embedded when the host page supplies the surrounding surface. */
  appearance?: "card" | "embedded";
  /** Pass false to keep the sign-in title available only to screen readers. */
  title?: string | false;
  description?: ReactNode;
  /** verifyToken opens the card on email confirmation, as from a `?verify=` link. */
  verifyToken?: string;
  /** resetToken opens the card on choosing a new password, as from a `?reset=` link. */
  resetToken?: string;
  layout?: "icons" | "labels";
  initialPhase?: "sign-in" | "sign-up" | "forgot" | "otp-request";
  initialEmail?: string;
  /** emailFlow chooses identifier-first email entry ("split") or email and password together ("combined"). */
  emailFlow?: "split" | "combined";
  /** Pass false to omit the optional name input in sign-up. */
  nameField?: boolean;
  /** signupTerms renders a required consent checkbox above the sign-up submit button. */
  signupTerms?: ReactNode;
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

function otpErrorTarget(error: unknown, view: AuthPhase, hasSignupPassword: boolean): InvalidTarget {
  if (error instanceof ClientResponseError) {
    if (error.status === 0 || error.status === 429) return null;
    const data = error.response?.data as Record<string, unknown> | undefined;
    if (view === "reset-otp" && data?.password) return "password";
    const msg = String(error.response?.message ?? "").toLowerCase();
    if (msg.includes("too many attempts") || msg.includes("too many requests") || msg.includes("not authorized")) {
      return null;
    }
    if (view === "verify-otp" && !hasSignupPassword && msg.includes("or password")) return "both";
  }
  return "otp";
}

/** AuthCard is a compact drop-in card for social sign-in, 6-digit OTP verification/reset, and PocketBase email flows. */
export function AuthCard({
  client,
  methods,
  theme,
  brand,
  appearance = "card",
  title,
  description,
  verifyToken,
  resetToken,
  layout,
  initialPhase = "sign-in",
  initialEmail,
  emailFlow = "split",
  nameField = true,
  signupTerms,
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
  const inheritedTheme = usePBAuthInheritedTheme();
  const cardTheme = theme ?? (inheritedTheme ? undefined : "auto");
  const { dir: resolvedDir, messages: m } = usePBAuthLocale({ locale, dir, messages });
  const mRef = useRef(m);
  mRef.current = m;

  const [attempt, setAttempt] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [phase, setPhase] = useState<AuthPhase>(verifyToken ? "verify" : resetToken ? "reset" : initialPhase);
  const [remembered, setRemembered] = useState(() => (rememberedStyle === "off" ? null : client.readRememberedLogin()));
  const [email, setEmail] = useState(
    () =>
      initialEmail ??
      (tokenEmail(verifyToken || resetToken) || (remembered?.provider === "email" ? remembered.email : "")),
  );
  const [emailStep, setEmailStep] = useState<1 | 2>(() => (emailFlow === "combined" || email.trim() ? 2 : 1));
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [signupPassword, setSignupPassword] = useState("");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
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
  const [invalidTarget, setInvalidTarget] = useState<InvalidTarget>(null);
  const [verified, setVerified] = useState<"pending" | "done" | "failed">("pending");
  const confirmed = useRef("");
  const handledReset = useRef(resetToken);
  const syncedClientRemembered = useRef({ client, rememberedStyle });
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const focusPassword = useRef(false);

  useEffect(() => {
    const prev = syncedClientRemembered.current;
    if (prev.client === client && prev.rememberedStyle === rememberedStyle) return;
    const sameActiveClient = prev.client === client && (prev.rememberedStyle === "off") === (rememberedStyle === "off");
    syncedClientRemembered.current = { client, rememberedStyle };
    setOthers(false);
    if (sameActiveClient) return;
    const next = rememberedStyle === "off" ? null : client.readRememberedLogin();
    setRemembered((cur) => (cur?.email === next?.email && cur?.provider === next?.provider ? cur : next));
    if (next?.provider === "email") {
      setEmail((current) => (current.trim() ? current : next.email));
      setEmailStep(2);
    }
  }, [client, rememberedStyle]);

  useEffect(() => {
    if (methods || finishing) return;
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    client.getMethods(controller.signal).then(
      (value) => setLoad({ kind: "ready", value }),
      (error) => {
        if (!controller.signal.aborted) setLoad({ kind: "failed", error });
      },
    );
    return () => controller.abort();
  }, [client, methods, attempt, finishing]);

  // StrictMode replays effects, and a verification token works once, so each token is confirmed once.
  useEffect(() => {
    if (!verifyToken || confirmed.current === verifyToken) return;
    confirmed.current = verifyToken;
    const address = tokenEmail(verifyToken);
    if (address) setEmail(address);
    setPhase("verify");
    setVerified("pending");
    client.confirmEmailVerification(verifyToken).then(
      () => setVerified("done"),
      () => setVerified("failed"),
    );
  }, [client, verifyToken]);

  useEffect(() => {
    if (!resetToken || handledReset.current === resetToken) return;
    handledReset.current = resetToken;
    const address = tokenEmail(resetToken);
    if (address) setEmail(address);
    setPhase("reset");
    setPassword("");
    setMessage(null);
  }, [resetToken]);

  // StrictMode replays effects after the URL lost its ticket, so the first call's promise is kept and read again.
  useEffect(() => {
    redirect.current ??= client.completeRedirect();
    let live = true;
    void redirect.current.then((result) => {
      if (!live) return;
      // Navigation may still be loading after the host accepts the session.
      if (result.kind === "login") return onAuthenticated(result.auth.record);
      setFinishing(false);
      if (result.kind === "error") setMessage({ kind: "error", text: localizedRedirectError(result, mRef.current) });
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
  const otpLength = Math.max(1, resolved?.otp_length ?? 6);
  const currentOtp = otpCode.slice(0, otpLength);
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

  useEffect(() => {
    setOtpCode((prev) => (prev.length > otpLength ? prev.slice(0, otpLength) : prev));
  }, [otpLength]);

  useEffect(() => {
    if (emailFlow === "combined") setEmailStep(2);
  }, [emailFlow]);

  useEffect(() => {
    if (!focusPassword.current || view !== "sign-in" || emailStep !== 2) return;
    focusPassword.current = false;
    passwordInputRef.current?.focus();
  }, [view, emailStep]);

  if (finishing) {
    return (
      <p
        className="pbauth pbauth-note pbauth-note--center"
        data-pbauth-theme={cardTheme}
        dir={resolvedDir}
        role="status"
      >
        <span className="pbauth-spinner" aria-hidden="true" /> {m.signingInStatus}
      </p>
    );
  }

  const move = (next: AuthPhase, note: Message = null, nextEmailStep?: 1 | 2) => {
    focusHeading.current = true;
    setPhase(next);
    if (next === "sign-in") {
      setEmailStep(nextEmailStep ?? (emailFlow === "combined" || email.trim() ? 2 : 1));
    }
    setPassword("");
    setAcceptedTerms(false);
    setOtpCode("");
    setInvalidTarget(null);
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
    onError?: (error: unknown) => void,
  ) => {
    setBusy(true);
    setMessage(null);
    setInvalidTarget(null);
    try {
      await work();
    } catch (error) {
      onError?.(error);
      setMessage({ kind: "error", text: describe(error) });
    } finally {
      setBusy(false);
    }
  };

  const saved =
    rememberedStyle !== "off" &&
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
      if (emailStep === 1) {
        if (!email.trim()) return;
        setMessage(null);
        focusPassword.current = true;
        setEmailStep(2);
        return;
      }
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
          await client.signUpWithEmail(email, password, nameField ? name.trim() || undefined : undefined, {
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
      void run(
        async () => {
          const pw = signupPassword || password;
          const auth = await client.confirmEmailVerificationOTP(otpId, currentOtp, pw);
          setSignupPassword("");
          onAuthenticated(auth.record);
        },
        undefined,
        (error) => setInvalidTarget(otpErrorTarget(error, "verify-otp", !!signupPassword)),
      );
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
      void run(
        async () => {
          const auth = await client.confirmPasswordResetOTP(otpId, currentOtp, password);
          onAuthenticated(auth.record);
        },
        undefined,
        (error) => setInvalidTarget(otpErrorTarget(error, "reset-otp", false)),
      );
    } else if (view === "reset" && resetToken) {
      void run(async () => {
        await client.confirmPasswordReset(resetToken, password);
        const address = tokenEmail(resetToken);
        const savedMsg: Message = { kind: "success", text: m.passwordSavedStatus };
        if (!address) return move("sign-in", savedMsg);
        setEmail(address);
        const signedIn = await client.signInWithEmail(address, password).catch(() => null);
        if (signedIn) onAuthenticated(signedIn.record);
        else move("sign-in", savedMsg, 2);
      });
    } else if (view === "otp-request") {
      void run(async () => {
        const res = await client.requestOTP(email);
        setOtpId(res.otpId);
        setCooldown(RESEND_COOLDOWN_SECONDS);
        move("otp-verify");
      });
    } else if (view === "otp-verify") {
      void run(
        async () => {
          const auth = await client.signInWithOTP(otpId, currentOtp);
          onAuthenticated(auth.record);
        },
        undefined,
        (error) => setInvalidTarget(otpErrorTarget(error, "otp-verify", false)),
      );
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
      setOtpCode("");
      setCooldown(RESEND_COOLDOWN_SECONDS);
      setMessage({ kind: "success", text: m.resentCodeStatus });
    });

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

  const orDivider = (
    <div className="pbauth-divider" role="separator">
      {m.or}
    </div>
  );

  const showEmailLastUsed = saved?.provider === "email" && email === saved.email;
  const emailLastUsedId = `${id}-email-last-used`;

  const emailField = (
    <div className="pbauth-field">
      <label className="pbauth-label" htmlFor={`${id}-email`}>
        {m.email}
      </label>
      <div className="pbauth-input-wrap">
        <input
          id={`${id}-email`}
          className="pbauth-input"
          name="email"
          type="email"
          autoComplete={view === "sign-up" ? "email" : "username"}
          inputMode="email"
          dir="ltr"
          spellCheck={false}
          placeholder={m.emailPlaceholder}
          required
          value={email}
          aria-describedby={showEmailLastUsed ? emailLastUsedId : undefined}
          onChange={(event) => setEmail(event.target.value)}
        />
        {showEmailLastUsed ? (
          <span id={emailLastUsedId} className="pbauth-badge pbauth-badge--corner">
            {m.lastUsed}
          </span>
        ) : null}
      </div>
    </div>
  );

  const errorId = message?.kind === "error" ? `${id}-error` : undefined;
  const otpInvalid = invalidTarget === "otp" || invalidTarget === "both";
  const passwordInvalid = invalidTarget === "password" || invalidTarget === "both";

  const passwordField = (
    labelText: string,
    trailing?: ReactNode,
    fieldId = `${id}-password`,
    autoComp?: string,
    inputRef?: Ref<HTMLInputElement>,
  ) => (
    <PasswordField
      id={fieldId}
      inputRef={inputRef}
      label={labelText}
      value={password}
      invalid={passwordInvalid}
      errorId={errorId}
      onChange={(next) => {
        setPassword(next);
        setInvalidTarget((prev) => (prev === "both" ? "otp" : prev === "password" ? null : prev));
      }}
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
      invalid={otpInvalid}
      help={formatMessage(m.otpCodeHelp, { length: otpLength })}
      describedBy={otpInvalid ? errorId : undefined}
      length={otpLength}
      value={currentOtp}
      onChange={(next) => {
        setOtpCode(next);
        setInvalidTarget((prev) => (prev === "both" ? "password" : prev === "otp" ? null : prev));
      }}
    />
  );

  const alert = message ? (
    <p
      id={errorId}
      className={`pbauth-alert pbauth-alert--${message.kind}`}
      role={message.kind === "error" ? "alert" : "status"}
    >
      {message.text}
    </p>
  ) : null;

  const switchAccount = () => {
    const nextProvider = savedProvider;
    client.saveRememberedLogin(null);
    setRemembered(null);
    if (nextProvider && PROVIDER_META[nextProvider].selectAccount) {
      signInWith(nextProvider);
      return;
    }
    heading.current?.focus();
  };

  const toggleOthers = (next: boolean) => {
    setOthers(next);
    heading.current?.focus();
  };

  const directSwitch =
    !collapsed ||
    (social.length === 1 && !emailOn && !otpLoginOn && !!savedProvider && PROVIDER_META[savedProvider].selectAccount);

  const lastUsedHeroId = `${id}-hero-last-used`;
  const rememberedBlock =
    saved && savedProvider && !(collapsed && others) ? (
      <div className="pbauth-remembered-group">
        <button
          type="button"
          className="pbauth-remembered pbauth-remembered--hero"
          aria-label={formatMessage(m.continueWithProviderAs, {
            provider: PROVIDER_META[savedProvider].label,
            email: saved.email,
          })}
          aria-describedby={lastUsedHeroId}
          aria-busy={provider === "remembered" || undefined}
          disabled={busy || !!provider}
          onClick={() => signInWith(savedProvider, saved.email)}
        >
          {provider === "remembered" ? (
            <span className="pbauth-spinner" aria-hidden="true" />
          ) : (
            <ProviderLogo provider={savedProvider} />
          )}
          <span className="pbauth-remembered__text" aria-hidden="true">
            {renderRichMessage(m.continueAs, {
              email: (
                <span className="pbauth-remembered__email" title={saved.email} translate="no" dir="ltr">
                  {saved.email}
                </span>
              ),
            })}
          </span>
          <span id={lastUsedHeroId} className="pbauth-badge pbauth-badge--corner">
            {m.lastUsed}
          </span>
        </button>
        <p className="pbauth-remembered-switch">
          <button
            type="button"
            className="pbauth-link"
            disabled={busy || !!provider}
            onClick={directSwitch ? switchAccount : () => toggleOthers(true)}
          >
            {collapsed ? m.signInWithAnotherAccount : m.useAnotherAccount}
          </button>
        </p>
      </div>
    ) : null;

  const backButton = (
    <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("sign-in")}>
      {m.backToSignIn}
    </button>
  );

  const back = <p className="pbauth-switch">{backButton}</p>;

  const otpFooter = (work: () => Promise<{ otpId: string }>) => (
    <div className="pbauth-otp-footer">
      <button
        type="button"
        className="pbauth-link pbauth-link--small"
        disabled={busy || cooldown > 0}
        onClick={() => void resendOTP(work)}
      >
        {cooldown > 0 ? formatMessage(m.resendCodeWaitButton, { seconds: cooldown }) : m.resendCodeButton}
      </button>
      <span className="pbauth-otp-footer__dot" aria-hidden="true">
        ·
      </span>
      {backButton}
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
        {!emailOn && socialBlock ? orDivider : null}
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
    const hasHero = !!rememberedBlock && !collapsed;
    const renderEmailForm = () => {
      if (!emailOn) return alert;
      const forgotButton =
        !signup && resolved?.password_reset ? (
          <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("forgot")}>
            {m.forgotPasswordLink}
          </button>
        ) : undefined;
      return (
        <form className="pbauth-form" onSubmit={submit} aria-busy={busy}>
          <fieldset disabled={busy || !!provider}>
            {emailField}
            {signup ? (
              <>
                {nameField ? (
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
                {passwordField(m.password)}
                {signupTerms ? (
                  <label className="pbauth-terms">
                    <input
                      type="checkbox"
                      className="pbauth-terms__input"
                      required
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                    />
                    <span className="pbauth-terms__text">{signupTerms}</span>
                  </label>
                ) : null}
              </>
            ) : emailStep === 2 ? (
              <div className="pbauth-reveal">
                {passwordField(m.password, forgotButton, `${id}-password`, "current-password", passwordInputRef)}
              </div>
            ) : null}
            {alert}
            <button
              type="submit"
              className={`pbauth-button pbauth-button--${!signup && emailStep === 1 && hasHero ? "secondary" : "primary"}`}
            >
              {busy ? <span className="pbauth-spinner" aria-hidden="true" /> : null}
              {signup ? m.createAccountButton : emailStep === 2 ? m.signInButton : m.continueButton}
            </button>
            {!signup && emailStep === 2 && otpLoginOn ? (
              <p className="pbauth-switch">
                <button type="button" className="pbauth-link pbauth-link--small" onClick={() => move("otp-request")}>
                  {m.useOneTimeCodeLink}
                </button>
              </p>
            ) : null}
          </fieldset>
        </form>
      );
    };

    header = {
      title: signup ? m.signUpTitle : title === false ? m.signInTitle : (title ?? m.signInTitle),
      subtitle: signup ? undefined : description,
    };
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
      ) : !resolved ? (
        <p className="pbauth-note pbauth-note--center" role="status">
          {m.loadingOptionsStatus}
        </p>
      ) : !social.length && !emailOn && !otpLoginOn ? (
        <p className="pbauth-note pbauth-note--center">{m.noMethodsConfigured}</p>
      ) : collapsed && !others ? (
        <>
          {rememberedBlock}
          {alert}
        </>
      ) : saved?.provider === "email" ? (
        <>
          {renderEmailForm()}
          {socialBlock ? orDivider : null}
          {socialBlock}
        </>
      ) : hasHero ? (
        <>
          {rememberedBlock}
          {orDivider}
          {socialBlock}
          {renderEmailForm()}
        </>
      ) : (
        <>
          {socialBlock}
          {socialBlock && emailOn ? orDivider : null}
          {renderEmailForm()}
          {collapsed ? (
            <p className="pbauth-remembered-switch">
              <button
                type="button"
                className="pbauth-link"
                disabled={busy || !!provider}
                onClick={() => toggleOthers(false)}
              >
                {m.useSavedAccount}
              </button>
            </p>
          ) : null}
        </>
      );
  }

  const isSignUp = view === "sign-up";
  const showFooterSwitch = (view === "sign-in" || isSignUp) && emailOn && !!resolved?.signup && !(collapsed && !others);
  const showLegal = !!legal && (view === "sign-in" || isSignUp || view === "otp-request");
  const hasFooter = showFooterSwitch || showLegal;

  return (
    <section
      className={`pbauth pbauth-${appearance}${appearance === "card" && hasFooter ? " pbauth-card--banded" : ""}`}
      data-pbauth-theme={cardTheme}
      data-phase={view}
      dir={resolvedDir}
      aria-labelledby={`${id}-title`}
    >
      <header className="pbauth-card__header">
        {brand ? <div className="pbauth-card__brand">{brand}</div> : null}
        {header.icon}
        <h2
          id={`${id}-title`}
          className={view === "sign-in" && title === false ? "pbauth-sr-only" : "pbauth-card__title"}
          ref={heading}
          tabIndex={-1}
        >
          {header.title}
        </h2>
        {header.subtitle ? <p className="pbauth-card__subtitle">{header.subtitle}</p> : null}
      </header>
      <div className="pbauth-card__body">{body}</div>
      {hasFooter ? (
        <footer className="pbauth-card__footer">
          {showFooterSwitch ? (
            <p className="pbauth-switch">
              {isSignUp ? `${m.alreadyHaveAccount} ` : `${m.dontHaveAccount} `}
              <button type="button" className="pbauth-link" onClick={() => move(isSignUp ? "sign-in" : "sign-up")}>
                {isSignUp ? m.signInButton : m.createAccountButton}
              </button>
            </p>
          ) : null}
          {showLegal ? <div className="pbauth-card__legal">{legal}</div> : null}
        </footer>
      ) : null}
    </section>
  );
}

function OTPCodeField({
  id,
  label,
  showLabel,
  invalid,
  help,
  describedBy,
  length,
  value,
  onChange,
}: {
  id: string;
  label: string;
  showLabel: boolean;
  invalid?: boolean;
  help?: string;
  describedBy?: string;
  length: number;
  value: string;
  onChange: (value: string) => void;
}): ReactNode {
  const inputRef = useRef<HTMLInputElement>(null);
  const slotsRef = useRef<HTMLDivElement>(null);
  const pointerFocusRef = useRef(false);
  const pendingCaretRef = useRef<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [selection, setSelection] = useState<[number, number]>([0, 0]);

  const updateSelection = (start: number, end = start) =>
    setSelection((prev) => (prev[0] === start && prev[1] === end ? prev : [start, end]));

  const syncSelection = () => {
    const input = inputRef.current;
    if (!input) return;
    const rawStart = input.selectionStart ?? value.length;
    const rawEnd = input.selectionEnd ?? rawStart;
    const start = Math.max(0, Math.min(rawStart, value.length));
    const end = Math.max(start, Math.min(rawEnd, value.length));
    updateSelection(start, end);
  };

  useEffect(() => {
    const pending = pendingCaretRef.current;
    const input = inputRef.current;
    if (pending === null || !input) return;
    pendingCaretRef.current = null;
    const pos = Math.max(0, Math.min(pending, value.length));
    if (typeof input.setSelectionRange === "function") {
      input.setSelectionRange(pos, pos);
    }
  }, [value]);

  const commit = (next: string, nextCaret: number) => {
    const clamped = Math.max(0, Math.min(nextCaret, next.length));
    pendingCaretRef.current = clamped;
    updateSelection(clamped);
    onChange(next);
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    const rawCaret = event.target.selectionStart ?? raw.length;
    if (
      value.length === length &&
      raw.length === value.length + 1 &&
      rawCaret >= 1 &&
      rawCaret <= length &&
      /^\d$/.test(raw[rawCaret - 1]) &&
      raw.slice(0, rawCaret - 1) + raw.slice(rawCaret) === value
    ) {
      const pos = rawCaret - 1;
      commit(value.slice(0, pos) + raw[pos] + value.slice(pos + 1), pos + 1);
      return;
    }
    const next = sanitizeDigits(raw, length);
    const caret = sanitizeDigits(raw.slice(0, rawCaret), length).length;
    commit(next, caret);
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    const cleaned = sanitizeDigits(pasted, length);
    if (cleaned) {
      event.preventDefault();
      commit(cleaned, cleaned.length);
    }
  };

  const handleClick = (event: MouseEvent<HTMLInputElement>) => {
    const input = inputRef.current;
    const slotsEl = slotsRef.current;
    const pointer = pointerFocusRef.current;
    pointerFocusRef.current = false;
    if (!input || !slotsEl || (!pointer && event.detail === 0)) {
      syncSelection();
      return;
    }
    const selLen = Math.abs((input.selectionEnd ?? 0) - (input.selectionStart ?? 0));
    if (selLen > 0 && !(pointer && selLen === value.length)) {
      syncSelection();
      return;
    }
    const cells = slotsEl.querySelectorAll<HTMLElement>(".pbauth-otp__slot");
    let target = value.length;
    for (let i = 0; i < cells.length; i++) {
      const rect = cells[i].getBoundingClientRect();
      if (rect.width > 0 && event.clientX <= rect.right) {
        target = Math.min(i, value.length);
        break;
      }
    }
    if (typeof input.setSelectionRange === "function") {
      input.setSelectionRange(target, target);
    }
    updateSelection(target);
  };

  const rawStart = Math.max(0, Math.min(selection[0], value.length));
  const rawEnd = Math.max(rawStart, Math.min(selection[1], value.length));
  const hasRange = focused && rawEnd > rawStart;
  const activeIndex = !hasRange ? Math.min(rawStart, length - 1) : -1;
  const helpId = help ? `${id}-help` : "";
  const ariaDescribedBy = [helpId, describedBy].filter(Boolean).join(" ") || undefined;

  return (
    <div className="pbauth-field">
      <label className={showLabel ? "pbauth-label" : "pbauth-sr-only"} htmlFor={id}>
        {label}
      </label>
      {help ? (
        <span id={helpId} className="pbauth-sr-only">
          {help}
        </span>
      ) : null}
      <div className="pbauth-otp" data-length={length} data-invalid={invalid || undefined} dir="ltr">
        <input
          ref={inputRef}
          id={id}
          className="pbauth-otp__input"
          name="one-time-code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]*"
          dir="ltr"
          minLength={length}
          required
          value={value}
          aria-invalid={invalid || undefined}
          aria-describedby={ariaDescribedBy}
          onMouseDown={() => {
            pointerFocusRef.current = true;
          }}
          onFocus={() => {
            setFocused(true);
            syncSelection();
            if (!pointerFocusRef.current) {
              queueMicrotask(() => {
                if (document.activeElement === inputRef.current) syncSelection();
              });
            }
          }}
          onBlur={() => {
            pointerFocusRef.current = false;
            setFocused(false);
          }}
          onSelect={syncSelection}
          onKeyUp={syncSelection}
          onClick={handleClick}
          onChange={handleChange}
          onPaste={handlePaste}
        />
        <div ref={slotsRef} className="pbauth-otp__slots" aria-hidden="true">
          {Array.from({ length }, (_, idx) => {
            const digit = value[idx] ?? "";
            const isSelected = hasRange && idx >= rawStart && idx < rawEnd;
            const isActive = focused && !hasRange && idx === activeIndex;
            return (
              <Fragment key={idx}>
                {length === 6 && idx === 3 ? <span className="pbauth-otp__sep" /> : null}
                <span
                  className="pbauth-otp__slot"
                  data-filled={digit ? "true" : undefined}
                  data-selected={isSelected ? "true" : undefined}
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
  inputRef,
  label,
  value,
  invalid,
  errorId,
  onChange,
  autoComplete,
  minLength,
  help,
  trailing,
  showLabel,
  hideLabel,
}: {
  id: string;
  inputRef?: Ref<HTMLInputElement>;
  label: string;
  value: string;
  invalid?: boolean;
  errorId?: string;
  onChange: (value: string) => void;
  autoComplete: string;
  minLength?: number;
  help?: string;
  trailing?: ReactNode;
  showLabel: string;
  hideLabel: string;
}): ReactNode {
  const [visible, setVisible] = useState(false);
  const describedBy =
    [help ? `${id}-help` : "", invalid && errorId ? errorId : ""].filter(Boolean).join(" ") || undefined;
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
          ref={inputRef}
          id={id}
          className="pbauth-input"
          name="password"
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          minLength={minLength}
          required
          value={value}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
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
