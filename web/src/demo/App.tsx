import type { RecordModel } from "pocketbase";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { ar, de, en, es, fr, tr } from "../i18n/locales";
import {
  AuthCard,
  LinkedAccounts,
  PBAuthProvider,
  PROVIDER_IDS,
  PROVIDER_META,
  ProviderLogo,
  type MergeConflict,
  type PBAuthLocalePack,
} from "../index";
import type { EmailVerificationMode, ProviderId, PublicMethods, RememberedLogin, Theme } from "../types";
import { createDemoClient, demoToken, type DemoSettings } from "./fakeClient";

type Preview = "sign-in" | "sign-up" | "forgot" | "verify" | "verify-expired" | "reset";
type Remembered = "inline" | "collapsed" | "first";
type Frame = "desktop" | "mobile";
type LocaleCode = "en" | "tr" | "ar" | "es" | "fr" | "de";
type EmailFlags = Pick<
  PublicMethods,
  "email_password" | "signup" | "email_verification" | "password_reset" | "otp_login"
>;
type Option<T extends string> = { id: T; label: string };

const LOCALE_PACKS: Record<LocaleCode, PBAuthLocalePack> = { en, tr, ar, es, fr, de };

const LOCALES: Option<LocaleCode>[] = [
  { id: "en", label: "EN" },
  { id: "tr", label: "TR" },
  { id: "ar", label: "AR" },
  { id: "es", label: "ES" },
  { id: "fr", label: "FR" },
  { id: "de", label: "DE" },
];

const SCREENS: Option<Preview>[] = [
  { id: "sign-in", label: "Sign in" },
  { id: "sign-up", label: "Sign up" },
  { id: "forgot", label: "Forgot" },
];

const LINKS: Option<Preview>[] = [
  { id: "verify", label: "Verify link" },
  { id: "verify-expired", label: "Expired link" },
  { id: "reset", label: "Reset link" },
];

const REMEMBERED: Option<Remembered>[] = [
  { id: "inline", label: "1-click + others" },
  { id: "collapsed", label: "1-click only" },
  { id: "first", label: "First visit" },
];

const EMAIL_MODES: Option<EmailVerificationMode>[] = [
  { id: "otp", label: "6-digit OTP" },
  { id: "link", label: "Email links" },
];

const COUNTS: Option<string>[] = PROVIDER_IDS.map((_, i) => ({ id: String(i + 1), label: String(i + 1) }));
const LAYOUTS: Option<"icons" | "labels">[] = [
  { id: "icons", label: "Tiles" },
  { id: "labels", label: "Labels" },
];
const FRAMES: Option<Frame>[] = [
  { id: "desktop", label: "Desktop" },
  { id: "mobile", label: "Mobile" },
];
const THEMES: Option<Theme>[] = [
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
  { id: "auto", label: "Auto" },
];

const FLAGS: { id: keyof EmailFlags; label: string }[] = [
  { id: "email_password", label: "Email and password" },
  { id: "signup", label: "Sign up" },
  { id: "email_verification", label: "Email verification" },
  { id: "password_reset", label: "Password reset" },
  { id: "otp_login", label: "Passwordless OTP" },
];

const ADA: RememberedLogin = { email: "ada.lovelace@gmail.com", provider: "google" };

// Query parameters open the playground on one state, so it can be linked or screenshotted:
// ?theme= &preview= &remembered= &providers= &layout= &frame= &locale=
const query = new URLSearchParams(location.search);
const pick = <T extends string>(key: string, options: readonly Option<T>[], fallback: T): T =>
  options.find((option) => option.id === query.get(key))?.id ?? fallback;

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly Option<T>[];
  value: string;
  onChange: (value: T) => void;
}): ReactNode {
  return (
    <div className="demo__group">
      <span className="demo__group-label" aria-hidden="true">
        {label}
      </span>
      <div className="demo__segmented" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={value === option.id}
            onClick={() => onChange(option.id)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function App(): ReactNode {
  const [theme, setTheme] = useState<Theme>(() => pick("theme", THEMES, "light"));
  const [locale, setLocale] = useState<LocaleCode>(() => pick("locale", LOCALES, "en"));
  const [layout, setLayout] = useState<"icons" | "labels">(() => pick("layout", LAYOUTS, "icons"));
  const [frame, setFrame] = useState<Frame>(() => pick("frame", FRAMES, "desktop"));
  const [emailMode, setEmailMode] = useState<EmailVerificationMode>(() => pick("mode", EMAIL_MODES, "otp"));
  const [enabled, setEnabled] = useState<ReadonlySet<ProviderId>>(
    () => new Set(PROVIDER_IDS.slice(0, Number(pick("providers", COUNTS, "6")))),
  );
  const [flags, setFlags] = useState<EmailFlags>({
    email_password: true,
    signup: true,
    email_verification: true,
    password_reset: true,
    otp_login: true,
  });
  const [preview, setPreview] = useState<Preview>(() => pick("preview", [...SCREENS, ...LINKS], "sign-in"));
  const [remembered, setRemembered] = useState<Remembered>(() => pick("remembered", REMEMBERED, "inline"));
  const [conflictNext, setConflictNext] = useState(false);
  const [signedIn, setSignedIn] = useState<RecordModel | null>(null);
  const [visit, setVisit] = useState(0);
  const [conflict, setConflict] = useState<MergeConflict | null>(null);
  const [conflictError, setConflictError] = useState("");

  const methods = useMemo<PublicMethods>(
    () => ({
      ...flags,
      verification_mode: emailMode,
      password_reset_mode: emailMode,
      otp_length: 6,
      min_password_length: 8,
      providers: Object.fromEntries(PROVIDER_IDS.map((id) => [PROVIDER_META[id].pb, enabled.has(id)])),
      max_per_provider: { google: 3 },
    }),
    [enabled, flags, emailMode],
  );
  const settings = useRef<DemoSettings>({ methods, conflictNext: () => false });
  settings.current = {
    methods,
    conflictNext: () => {
      const next = conflictNext;
      setConflictNext(false);
      return next;
    },
  };
  const [client] = useState(() => {
    const demo = createDemoClient(() => settings.current);
    demo.saveRememberedLogin(remembered === "first" ? null : ADA);
    return demo;
  });

  const show = (next: Preview) => {
    setSignedIn(null);
    setPreview(next);
  };
  const rememberAs = (next: Remembered) => {
    client.saveRememberedLogin(next === "first" ? null : ADA);
    setSignedIn(null);
    setRemembered(next);
  };
  const toggle = (id: ProviderId) =>
    setEnabled((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <div className="pbauth demo" data-pbauth-theme={theme}>
      <header className="demo__bar">
        <div className="demo__title">
          <strong>pbauth</strong> playground
        </div>
        <div className="demo__toolbar">
          <Segmented
            label="Providers"
            options={COUNTS}
            value={String(enabled.size)}
            onChange={(n) => setEnabled(new Set(PROVIDER_IDS.slice(0, Number(n))))}
          />
          <Segmented label="Remembered" options={REMEMBERED} value={remembered} onChange={rememberAs} />
          <Segmented label="Screen" options={SCREENS} value={preview} onChange={show} />
          <Segmented label="Buttons" options={LAYOUTS} value={layout} onChange={setLayout} />
          <Segmented label="Frame" options={FRAMES} value={frame} onChange={setFrame} />
          <Segmented label="Locale" options={LOCALES} value={locale} onChange={setLocale} />
          <Segmented label="Theme" options={THEMES} value={theme} onChange={setTheme} />
        </div>
      </header>

      <main className="demo__main">
        <aside className="demo__controls" aria-label="Playground settings">
          <fieldset>
            <legend>Providers</legend>
            {PROVIDER_IDS.map((id) => (
              <label key={id} className="demo__check">
                <input type="checkbox" checked={enabled.has(id)} onChange={() => toggle(id)} />
                <ProviderLogo provider={id} />
                {PROVIDER_META[id].label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Email auth</legend>
            {FLAGS.map((f) => (
              <label key={f.id} className="demo__check">
                <input
                  type="checkbox"
                  checked={!!flags[f.id]}
                  onChange={(event) => setFlags({ ...flags, [f.id]: event.target.checked })}
                />
                {f.label}
              </label>
            ))}
            <div className="demo__chips">
              {EMAIL_MODES.map((m) => (
                <button key={m.id} type="button" aria-pressed={emailMode === m.id} onClick={() => setEmailMode(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend>Email links</legend>
            <div className="demo__chips">
              {LINKS.map((p) => (
                <button key={p.id} type="button" aria-pressed={preview === p.id} onClick={() => show(p.id)}>
                  {p.label}
                </button>
              ))}
            </div>
            <p className="demo__hint">Use any 6 digits (except 000000) and any 8+ char password.</p>
          </fieldset>
          <fieldset>
            <legend>Linked accounts</legend>
            <label className="demo__check">
              <input type="checkbox" checked={conflictNext} onChange={(e) => setConflictNext(e.target.checked)} />
              Next connect belongs to another account
            </label>
            <p className="demo__hint">Google allows up to 3 accounts here.</p>
          </fieldset>
        </aside>

        <PBAuthProvider locale={LOCALE_PACKS[locale]}>
          <section className="demo__stage">
            <div className="demo__col">
              <h2 className="demo__label">AuthCard</h2>
              <div className="demo__frame" data-frame={frame}>
                {signedIn ? (
                  <div className="pbauth pbauth-card" data-pbauth-theme={theme}>
                    <header className="pbauth-card__header">
                      <h2 className="pbauth-card__title">Signed in</h2>
                      <p className="pbauth-card__subtitle">
                        as <strong translate="no">{String(signedIn.email)}</strong>
                      </p>
                    </header>
                    <button
                      type="button"
                      className="pbauth-button pbauth-button--secondary"
                      onClick={() => {
                        setSignedIn(null);
                        setVisit((n) => n + 1);
                      }}
                    >
                      Sign out
                    </button>
                  </div>
                ) : (
                  <AuthCard
                    key={`${preview}:${remembered}:${visit}`}
                    client={client}
                    methods={methods}
                    theme={theme}
                    layout={layout}
                    rememberedStyle={remembered === "collapsed" ? "collapsed" : "inline"}
                    initialPhase={preview === "sign-up" || preview === "forgot" ? preview : "sign-in"}
                    verifyToken={
                      preview === "verify" || preview === "verify-expired"
                        ? demoToken({ email: "ada@example.com", expired: preview === "verify-expired" })
                        : undefined
                    }
                    resetToken={preview === "reset" ? demoToken({ email: "ada@example.com" }) : undefined}
                    onAuthenticated={setSignedIn}
                    legal={
                      <>
                        By continuing you agree to the <a href="#terms">Terms</a> and{" "}
                        <a href="#privacy">Privacy Policy</a>.
                      </>
                    }
                  />
                )}
              </div>
            </div>
            <div className="demo__col">
              <h2 className="demo__label">LinkedAccounts</h2>
              <div className="demo__frame" data-frame={frame}>
                <LinkedAccounts
                  key={[...enabled].join()}
                  client={client}
                  theme={theme}
                  onMergeConflict={(next) => {
                    setConflictError("");
                    setConflict(next);
                  }}
                />
                {conflict ? (
                  <div
                    className="pbauth pbauth-card demo__conflict"
                    data-pbauth-theme={theme}
                    role="dialog"
                    aria-label="Combine accounts"
                  >
                    <header className="pbauth-card__header pbauth-linked__header">
                      <h2 className="pbauth-card__title">Combine accounts?</h2>
                      <p className="pbauth-card__subtitle">
                        <strong translate="no">{conflict.proof.email}</strong> already signs in to another account.
                        Confirm one of your current sign-ins to combine them.
                      </p>
                    </header>
                    {conflict.accounts.slice(0, 3).map((account) => {
                      const id = PROVIDER_IDS.find((p) => PROVIDER_META[p].pb === account.provider);
                      return id ? (
                        <button
                          key={account.id}
                          type="button"
                          className="pbauth-button pbauth-button--secondary"
                          onClick={() =>
                            conflict
                              .confirmWith(id, account.email)
                              .then(() => setConflict(null))
                              .catch((error: Error) => setConflictError(error.message))
                          }
                        >
                          <ProviderLogo provider={id} /> Confirm with {account.email}
                        </button>
                      ) : null;
                    })}
                    {conflictError ? (
                      <p className="pbauth-alert pbauth-alert--error" role="alert">
                        {conflictError}
                      </p>
                    ) : null}
                    <button type="button" className="pbauth-link" onClick={() => setConflict(null)}>
                      Keep accounts separate
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </section>
        </PBAuthProvider>
      </main>
    </div>
  );
}
