import type { RecordModel } from "pocketbase";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { ar, de, en, es, fr, tr } from "../i18n/locales";
import {
  AuthCard,
  AuthFeaturePanel,
  AuthPage,
  LinkedAccounts,
  PBAuthProvider,
  PROVIDER_IDS,
  PROVIDER_META,
  ProviderLogo,
  type MergeConflict,
  type PBAuthLocalePack,
} from "../index";
import { ConnectedApps, MCPSetupCard, OAuthConsentCard } from "../oauth";
import type { EmailVerificationMode, ProviderId, PublicMethods, RememberedLogin, Theme } from "../types";
import {
  createDemoClient,
  createDemoOAuthClient,
  DEMO_OAUTH_REQUESTS,
  demoToken,
  type DemoOAuthClientKind,
  type DemoSettings,
} from "./fakeClient";

type View = "auth" | "page" | "oauth";
type AppMark = "icon" | "lockup" | "none";
type Preview = "sign-in" | "sign-up" | "forgot" | "verify" | "verify-expired" | "reset";
type Remembered = "inline" | "email" | "collapsed" | "first";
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
  { id: "email", label: "Email last used" },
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

const VIEWS: Option<View>[] = [
  { id: "auth", label: "Cards" },
  { id: "page", label: "Split page" },
  { id: "oauth", label: "OAuth & MCP" },
];
const OAUTH_CLIENTS: Option<DemoOAuthClientKind>[] = [
  { id: "codex", label: "Codex" },
  { id: "claude", label: "Claude" },
  { id: "generic", label: "Unverified" },
];
const APP_MARKS: Option<AppMark>[] = [
  { id: "icon", label: "Icon" },
  { id: "lockup", label: "Lockup" },
  { id: "none", label: "None" },
];

const DEMO_SCOPE_LABELS = Object.fromEntries(
  (DEMO_OAUTH_REQUESTS.codex.scope_details ?? []).map((detail) => [
    detail.name,
    { title: detail.title ?? detail.name },
  ]),
);

/** DemoAppMark is the sample host app's mark in the OAuth and split-page previews. */
function DemoAppMark({ large = false }: { large?: boolean }): ReactNode {
  return (
    <svg className={large ? "demo__pagemark" : "demo__appmark"} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#2563eb" />
      <path d="M7.5 8h9M7.5 12h9M7.5 16h5.5" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

const DEMO_VERIFY_TOKEN = demoToken({ email: "ada@example.com" });
const DEMO_VERIFY_EXPIRED_TOKEN = demoToken({ email: "ada@example.com", expired: true });
const DEMO_RESET_TOKEN = DEMO_VERIFY_TOKEN;

const DEMO_LEGAL: Record<"en" | "ar", ReactNode> = {
  en: (
    <>
      By continuing you agree to the <a href="#terms">Terms</a> and <a href="#privacy">Privacy Policy</a>.
    </>
  ),
  ar: (
    <>
      بالمتابعة، فإنك توافق على <a href="#terms">الشروط</a> و<a href="#privacy">سياسة الخصوصية</a>.
    </>
  ),
};

const panelSvgProps = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
};

const DEMO_PANEL_ICONS: readonly ReactNode[] = [
  <svg key="sync" {...panelSvgProps}>
    <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
    <path d="M4 4v4h4" />
    <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
    <path d="M20 20v-4h-4" />
  </svg>,
  <svg key="offline" {...panelSvgProps}>
    <path d="M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5z" />
  </svg>,
  <svg key="share" {...panelSvgProps}>
    <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
  </svg>,
  <svg key="export" {...panelSvgProps}>
    <path d="M12 4v11" />
    <path d="m7 10 5 5 5-5" />
    <path d="M5 20h14" />
  </svg>,
];

const withPanelIcons = (texts: readonly [string, string, string, string]) =>
  texts.map((text, index) => ({ icon: DEMO_PANEL_ICONS[index], text }));

const DEMO_PANEL_CONTENT = {
  en: {
    title: "Every note,",
    accentTitle: "always in sync.",
    badge: "Free for personal use",
    features: withPanelIcons([
      "Sync across phone, laptop and web",
      "Write offline, sync when you are back",
      "Share any page with one link",
      "Export to Markdown at any time",
    ]),
    trust: "Encrypted in transit and at rest. No ads, no tracking.",
    description: "Welcome back. Pick up where you left off.",
  },
  ar: {
    title: "كل ملاحظة،",
    accentTitle: "متزامنة دائماً.",
    badge: "مجاني للاستخدام الشخصي",
    features: withPanelIcons([
      "المزامنة عبر الهاتف والحاسوب والويب",
      "اكتب دون اتصال، وتتم المزامنة تلقائياً عند العودة",
      "شارك أي صفحة برابط واحد",
      "صدّر إلى Markdown في أي وقت",
    ]),
    trust: "مشفّرة أثناء النقل والتخزين. بلا إعلانات، بلا تتبّع.",
    description: "مرحباً بعودتك. أكمل من حيث توقفت.",
  },
} as const;

const FLAGS: { id: keyof EmailFlags; label: string }[] = [
  { id: "email_password", label: "Email and password" },
  { id: "signup", label: "Sign up" },
  { id: "email_verification", label: "Email verification" },
  { id: "password_reset", label: "Password reset" },
  { id: "otp_login", label: "Passwordless OTP" },
];

const ADA: RememberedLogin = { email: "ada.lovelace@gmail.com", provider: "google" };
const ADA_EMAIL: RememberedLogin = { email: "ada.lovelace@gmail.com", provider: "email" };
const rememberedFor = (kind: Remembered): RememberedLogin | null =>
  kind === "first" ? null : kind === "email" ? ADA_EMAIL : ADA;

// Query parameters open the playground on one state, so it can be linked or screenshotted:
// ?theme= &preview= &remembered= &providers= &layout= &frame= &locale= &view= &client= &mark= &chrome=off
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
  const [view, setView] = useState<View>(() => pick("view", VIEWS, "auth"));
  const [oauthClient, setOAuthClient] = useState<DemoOAuthClientKind>(() => pick("client", OAUTH_CLIENTS, "codex"));
  const [appMark, setAppMark] = useState<AppMark>(() => pick("mark", APP_MARKS, "icon"));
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
    demo.saveRememberedLogin(rememberedFor(remembered));
    return demo;
  });

  const oauthRequest = useRef(DEMO_OAUTH_REQUESTS[oauthClient]);
  oauthRequest.current = DEMO_OAUTH_REQUESTS[oauthClient];
  const [oauth] = useState(() => createDemoOAuthClient(client, () => oauthRequest.current));

  const show = (next: Preview) => {
    setSignedIn(null);
    setPreview(next);
  };
  const rememberAs = (next: Remembered) => {
    client.saveRememberedLogin(rememberedFor(next));
    setSignedIn(null);
    setRemembered(next);
  };
  const toggle = (id: ProviderId) =>
    setEnabled((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const panelCopy = locale === "ar" ? DEMO_PANEL_CONTENT.ar : DEMO_PANEL_CONTENT.en;
  const demoLegal = locale === "ar" ? DEMO_LEGAL.ar : DEMO_LEGAL.en;

  const cardKey = `${preview}:${remembered}:${visit}`;
  const authCardProps =
    view === "oauth" || signedIn
      ? null
      : {
          client,
          methods,
          theme,
          layout,
          rememberedStyle: (remembered === "collapsed" ? "collapsed" : "inline") as "collapsed" | "inline",
          initialPhase: (preview === "sign-up" || preview === "forgot" ? preview : "sign-in") as
            "sign-in" | "sign-up" | "forgot",
          verifyToken:
            preview === "verify"
              ? DEMO_VERIFY_TOKEN
              : preview === "verify-expired"
                ? DEMO_VERIFY_EXPIRED_TOKEN
                : undefined,
          resetToken: preview === "reset" ? DEMO_RESET_TOKEN : undefined,
          onAuthenticated: setSignedIn,
        };

  const signedInCard = signedIn ? (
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
  ) : null;

  return (
    <div
      className="pbauth demo"
      data-pbauth-theme={theme}
      data-view={view}
      data-chrome={query.get("chrome") === "off" ? "off" : undefined}
    >
      <header className="demo__bar">
        <div className="demo__title">
          <strong>pbauth</strong> playground
        </div>
        <div className="demo__toolbar">
          <Segmented label="View" options={VIEWS} value={view} onChange={setView} />
          {view === "oauth" ? (
            <>
              <Segmented label="Client" options={OAUTH_CLIENTS} value={oauthClient} onChange={setOAuthClient} />
              <Segmented label="App mark" options={APP_MARKS} value={appMark} onChange={setAppMark} />
            </>
          ) : null}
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

      <div
        className={`demo__main${view === "page" ? " demo__main--page" : ""}`}
        role={view === "page" ? undefined : "main"}
      >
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
          {view === "page" ? (
            <section className="demo__page-frame" data-frame={frame}>
              <AuthPage
                theme={theme}
                legal={demoLegal}
                aside={
                  <AuthFeaturePanel
                    title={panelCopy.title}
                    accentTitle={panelCopy.accentTitle}
                    badge={panelCopy.badge}
                    features={panelCopy.features}
                    trust={panelCopy.trust}
                  />
                }
              >
                {signedInCard ??
                  (authCardProps ? (
                    <AuthCard
                      key={cardKey}
                      {...authCardProps}
                      brand={<DemoAppMark large />}
                      title={locale === "en" ? "Sign in to Acme Notes" : undefined}
                      description={
                        remembered !== "first" && (locale === "en" || locale === "ar")
                          ? panelCopy.description
                          : undefined
                      }
                    />
                  ) : null)}
              </AuthPage>
            </section>
          ) : view === "oauth" ? (
            <section className="demo__stage">
              <div className="demo__col">
                <h2 className="demo__label">OAuthConsentCard</h2>
                <div className="demo__frame demo__frame--wide" data-frame={frame}>
                  <OAuthConsentCard
                    key={oauthClient}
                    client={oauth}
                    theme={theme}
                    appName="Acme Notes"
                    appIcon={appMark === "icon" ? <DemoAppMark /> : undefined}
                    brand={
                      appMark === "lockup" ? (
                        <span className="demo__lockup">
                          <DemoAppMark /> Acme Notes
                        </span>
                      ) : undefined
                    }
                    onRedirect={() => undefined}
                  />
                </div>
              </div>
              <div className="demo__col">
                <h2 className="demo__label">MCPSetupCard</h2>
                <div className="demo__frame demo__frame--wide" data-frame={frame}>
                  <MCPSetupCard
                    mcpUrl="https://notes.example.com/mcp"
                    serverName="Acme Notes"
                    theme={theme}
                    defaultClient={oauthClient === "claude" ? "claude" : "codex"}
                  />
                </div>
                <h2 className="demo__label">ConnectedApps</h2>
                <div className="demo__frame demo__frame--wide" data-frame={frame}>
                  <ConnectedApps client={oauth} theme={theme} scopeLabels={DEMO_SCOPE_LABELS} />
                </div>
              </div>
            </section>
          ) : (
            <section className="demo__stage">
              <div className="demo__col">
                <h2 className="demo__label">AuthCard</h2>
                <div className="demo__frame" data-frame={frame}>
                  {signedInCard ??
                    (authCardProps ? <AuthCard key={cardKey} {...authCardProps} legal={demoLegal} /> : null)}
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
          )}
        </PBAuthProvider>
      </div>
    </div>
  );
}
