import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { RecordModel } from "pocketbase";
import { AuthCard } from "../AuthCard";
import { createDemoClient, createDemoOAuthClient, DEMO_OAUTH_REQUESTS, type DemoSettings } from "../demo/fakeClient";
import { ar } from "../i18n/locales";
import { LinkedAccounts } from "../LinkedAccounts";
import { MCPSetupCard } from "../oauth/MCPSetupCard";
import { OAuthConsentCard } from "../oauth/OAuthConsentCard";
import type { AuthorizeRequestInfo } from "../oauth/types";
import type { PublicMethods } from "../types";
import {
  BetterAuthLogo,
  CheckMarkIcon,
  ChevronRightIcon,
  CopyIcon,
  DashMarkIcon,
  MoonIcon,
  PBAuthMark,
  PocketBaseLogo,
  SunIcon,
  SupabaseLogo,
} from "./BrandMarks";

const REPO_URL = "https://github.com/fcakyon/pbauth";
const THEME_KEY = "pbauth-site-theme";

const DEMO_METHODS: PublicMethods = {
  providers: { google: true, microsoft: true, github: true, apple: true, oidc: true, oidc2: true },
  email_password: true,
  signup: true,
  email_verification: true,
  password_reset: true,
  verification_mode: "otp",
  password_reset_mode: "otp",
  otp_login: true,
  otp_length: 6,
  min_password_length: 8,
};

const DEMO_SETTINGS: DemoSettings = {
  methods: DEMO_METHODS,
  conflictNext: () => false,
};

const LANDING_OAUTH_REQUEST: AuthorizeRequestInfo = {
  ...DEMO_OAUTH_REQUESTS.claude,
  scopes: ["notes:read", "notes:write"],
  scope_details: [
    { name: "notes:read", title: "Read notes", description: "Search and read saved notes." },
    { name: "notes:write", title: "Write notes", description: "Create and edit notes." },
  ],
};

const INSTALL_CMDS: Record<"go" | "react", { label: string; cmd: string; note: string }> = {
  go: {
    label: "Go",
    cmd: "go get github.com/fcakyon/pbauth",
    note: "Go module",
  },
  react: {
    label: "React",
    cmd: "npm i pocketbase-auth pocketbase",
    note: "12.0 kB entry + /oauth subpath",
  },
};

type MatrixRow = {
  feature: string;
  pbauth: "check" | string;
  pocketbase: "dash" | string;
};

const FEATURE_MATRIX: readonly MatrixRow[] = [
  { feature: "Sign-in in the same tab", pbauth: "check", pocketbase: "Popup" },
  { feature: "Two Google accounts on one user", pbauth: "check", pocketbase: "One per provider" },
  { feature: "Hugging Face and ChatGPT sign-in", pbauth: "check", pocketbase: "DIY" },
  { feature: "Apple client secret renewal", pbauth: "Automatic", pocketbase: "Manual" },
  { feature: "React sign-in and account screens", pbauth: "check", pocketbase: "dash" },
  { feature: "1-click sign-in with the last account", pbauth: "check", pocketbase: "dash" },
  { feature: "6-digit email OTP verify and reset", pbauth: "check", pocketbase: "Links only" },
  { feature: "Built-in UI and email localization (RTL)", pbauth: "check", pocketbase: "dash" },
  { feature: "OAuth 2.1 and MCP authorization server", pbauth: "check", pocketbase: "dash" },
];

const STAGE_TABS = [
  { id: "sign-in", label: "Sign in" },
  { id: "otp", label: "OTP" },
  { id: "accounts", label: "Accounts" },
  { id: "ar", label: "Arabic" },
  { id: "oauth", label: "Consent" },
  { id: "mcp", label: "MCP" },
] as const;

type StageTabId = (typeof STAGE_TABS)[number]["id"];

const QUICKSTART_TABS: readonly {
  id: string;
  label: string;
  lang: string;
  href: string;
  linkLabel: string;
  code: string;
}[] = [
  {
    id: "go",
    label: "Go backend",
    lang: "main.go",
    href: "/docs/providers/",
    linkLabel: "Provider setup",
    code: `app := pocketbase.New()
pbauth.RegisterMigrations()
pbauth.Register(app, pbauth.Config{
\tEmailAuth:          pbauth.EmailAuthFromEnv(),
\tExposeMethodsRoute: true,
})
log.Fatal(app.Start())`,
  },
  {
    id: "react",
    label: "React UI",
    lang: "SignIn.tsx",
    href: "/docs/ui/",
    linkLabel: "React UI docs",
    code: `import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { AuthCard, LinkedAccounts, createPBAuthClient } from "pocketbase-auth";

const client = createPBAuthClient(new PocketBase("/"));

export const SignIn = () => <AuthCard client={client} onAuthenticated={() => location.assign("/")} />;
export const Accounts = () => <LinkedAccounts client={client} />;`,
  },
  {
    id: "oauth",
    label: "OAuth 2.1 & MCP",
    lang: "server.go",
    href: "/docs/oauth/",
    linkLabel: "OAuth 2.1 docs",
    code: `oauth.RegisterMigrations()
oauthSrv := oauth.NewServer(app, oauth.Config{
\tAuth:         pbCfg,
\tResourceName: "Acme Notes",
\tScopes:       []oauth.Scope{{Name: "notes:read", Default: true}},
})
app.OnServe().BindFunc(func(se *core.ServeEvent) error {
\tif err := oauthSrv.Mount(se); err != nil {
\t\treturn err
\t}
\toauthSrv.MountProtectedHTTP(se.Router, "/mcp", mcpHandler, oauth.WithRequiredScopes("notes:read"))
\treturn se.Next()
})`,
  },
  {
    id: "agent",
    label: "Agent skill",
    lang: "terminal",
    href: "https://github.com/fcakyon/pbauth/blob/main/skills/pbauth/SKILL.md",
    linkLabel: "Skill checklist",
    code: `# Works with Codex CLI, Antigravity, and Claude Code
npx skills add fcakyon/pbauth`,
  },
];

type StackKey = "pbauth" | "better-auth" | "supabase";

type CostRow = {
  id: StackKey;
  label: string;
  ratio?: number;
  solidPct?: number;
  units?: number;
};

type CostMetric = {
  id: string;
  title: string;
  gain: string;
  rows: readonly CostRow[];
};

const COST_LEGEND: readonly { id: StackKey; name: string }[] = [
  { id: "pbauth", name: "PocketBase + pbauth" },
  { id: "better-auth", name: "Better Auth + Postgres" },
  { id: "supabase", name: "Supabase, self-hosted" },
];

const STACK_NAMES: Record<StackKey, string> = Object.fromEntries(
  COST_LEGEND.map((item) => [item.id, item.name]),
) as Record<StackKey, string>;

const COST_METRICS: readonly CostMetric[] = [
  {
    id: "ram-1",
    title: "Idle RAM, 1 app",
    gain: "40–80× less than Supabase",
    rows: [
      { id: "pbauth", label: "37 MiB", ratio: 0.012 },
      { id: "better-auth", label: "130–300 MiB", ratio: 0.098, solidPct: 43.3 },
      { id: "supabase", label: "1.5–3 GB", ratio: 1, solidPct: 50 },
    ],
  },
  {
    id: "ram-5",
    title: "Idle RAM, 5 apps",
    gain: "2.4–4.8× less than Better Auth",
    rows: [
      { id: "pbauth", label: "186 MiB", ratio: 0.012 },
      { id: "better-auth", label: "450–900 MiB", ratio: 0.06, solidPct: 50 },
      { id: "supabase", label: "7.5–15 GB", ratio: 1, solidPct: 50 },
    ],
  },
  {
    id: "services",
    title: "Services to run",
    gain: "No database server",
    rows: [
      { id: "pbauth", label: "1 process", units: 1 },
      { id: "better-auth", label: "Node.js + Postgres", units: 2 },
      { id: "supabase", label: "7+ containers", units: 7 },
    ],
  },
];

const DOC_LINKS: readonly { slug: string; title: string; summary: string }[] = [
  { slug: "providers", title: "Providers", summary: "6 OAuth2 providers and SMTP OTP setup." },
  { slug: "linking", title: "Account linking", summary: "Multi-login mapping, ownership proofs, and merges." },
  { slug: "ui", title: "React UI", summary: "AuthCard, OTP slots, LinkedAccounts, and RTL." },
  { slug: "oauth", title: "OAuth 2.1 & MCP", summary: "Consent cards, CIMD, DCR, and SEP-990." },
  { slug: "benchmarks", title: "Benchmarks", summary: "Idle RAM methodology and host measurements." },
];

type TabOption = { id: string; label: string };

function TabStrip({
  idPrefix,
  ariaLabel,
  tabs,
  selectedId,
  onSelect,
}: {
  idPrefix: string;
  ariaLabel: string;
  tabs: readonly TabOption[];
  selectedId: string;
  onSelect: (id: string) => void;
}): ReactNode {
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    if (next >= 0) {
      event.preventDefault();
      const target = tabs[next];
      onSelect(target.id);
      document.getElementById(`${idPrefix}-tab-${target.id}`)?.focus();
    }
  };

  return (
    <div className="pb-tablist" role="tablist" aria-label={ariaLabel}>
      {tabs.map((tab, index) => {
        const selected = tab.id === selectedId;
        return (
          <button
            key={tab.id}
            id={`${idPrefix}-tab-${tab.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            className="pb-tab"
            onKeyDown={(event) => onKeyDown(event, index)}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

function StackIcon({ id }: { id: StackKey }): ReactNode {
  if (id === "pbauth") return <PocketBaseLogo className="size-4.5 shrink-0 text-(--ink)" />;
  if (id === "better-auth") return <BetterAuthLogo className="size-4.5 shrink-0 text-(--ink)" />;
  return <SupabaseLogo className="size-4.5 shrink-0" />;
}

const STACK_BAR_VAR: Record<StackKey, string> = {
  pbauth: "var(--bar-us)",
  "better-auth": "var(--bar-ba)",
  supabase: "var(--bar-sb)",
};

function CopyButton({ value, label }: { value: string; label: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => void handleCopy()}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-(--border) bg-(--surface) px-2.5 py-1 text-[13px] font-medium text-(--ink) transition-colors hover:bg-(--surface-raised) cursor-pointer"
    >
      <CopyIcon className="size-3.5" />
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function InstallCommandBox(): ReactNode {
  const [installMode, setInstallMode] = useState<"go" | "react">("go");
  return (
    <div className="mt-7 rounded-xl border border-(--border) bg-(--surface) p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-2">
        <div className="inline-flex items-center gap-1" role="group" aria-label="Install package">
          {(["go", "react"] as const).map((kind) => {
            const active = installMode === kind;
            return (
              <button
                key={kind}
                type="button"
                aria-pressed={active}
                onClick={() => setInstallMode(kind)}
                className={`rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors cursor-pointer ${
                  active ? "bg-(--surface-raised) text-(--ink)" : "text-(--muted) hover:text-(--ink)"
                }`}
              >
                {INSTALL_CMDS[kind].label}
              </button>
            );
          })}
        </div>
        <span className="text-[13px] text-(--muted)">{INSTALL_CMDS[installMode].note}</span>
      </div>
      <div className="flex items-center justify-between gap-2 rounded-lg border border-(--border) bg-(--bg-subtle) px-3 py-2">
        <code className="overflow-x-auto whitespace-nowrap font-mono text-[13px] text-(--ink)">
          {INSTALL_CMDS[installMode].cmd}
        </code>
        <CopyButton value={INSTALL_CMDS[installMode].cmd} label="Copy install command" />
      </div>
    </div>
  );
}

function ComponentStage(): ReactNode {
  const [stageTab, setStageTab] = useState<StageTabId>("sign-in");
  const [authNotice, setAuthNotice] = useState<string>("");

  const pbClient = useMemo(() => {
    const client = createDemoClient(() => DEMO_SETTINGS, { delayMs: 0 });
    client.saveRememberedLogin({ email: "ada.lovelace@gmail.com", provider: "google" });
    return client;
  }, []);
  const otpClient = useMemo(() => createDemoClient(() => DEMO_SETTINGS, { delayMs: 0 }), []);
  const accountsClient = useMemo(() => createDemoClient(() => DEMO_SETTINGS, { delayMs: 0 }), []);
  const oauthClient = useMemo(
    () => createDemoOAuthClient(pbClient, () => LANDING_OAUTH_REQUEST, { delayMs: 0 }),
    [pbClient],
  );

  const onSignIn = useCallback((rec: RecordModel) => setAuthNotice(`Signed in as ${rec.email}`), []);
  const onOtpVerify = useCallback((rec: RecordModel) => setAuthNotice(`Verified OTP login for ${rec.email}`), []);
  const onRedirect = useCallback((url: string) => {
    const parsed = new URL(url);
    const denied = parsed.searchParams.get("error");
    setAuthNotice(`${denied ? "Denied" : "Approved"} redirect to ${parsed.hostname}`);
  }, []);

  return (
    <div className="rounded-[14px] border border-(--border) bg-(--bg-subtle) p-3 sm:p-5">
      <TabStrip
        idPrefix="stage"
        ariaLabel="Interactive pbauth components"
        tabs={STAGE_TABS}
        selectedId={stageTab}
        onSelect={(id) => {
          setStageTab(id as StageTabId);
          setAuthNotice("");
        }}
      />

      <div className="mt-4 flex flex-col items-center sm:min-h-[496px]">
        <div
          id="stage-panel-sign-in"
          role="tabpanel"
          aria-labelledby="stage-tab-sign-in"
          hidden={stageTab !== "sign-in"}
          className="pbauth-stage-slot w-full max-w-[400px]"
        >
          <AuthCard client={pbClient} methods={DEMO_METHODS} theme="auto" onAuthenticated={onSignIn} />
        </div>

        <div
          id="stage-panel-otp"
          role="tabpanel"
          aria-labelledby="stage-tab-otp"
          hidden={stageTab !== "otp"}
          className="pbauth-stage-slot w-full max-w-[400px]"
        >
          <AuthCard
            client={otpClient}
            methods={DEMO_METHODS}
            theme="auto"
            initialPhase="otp-request"
            rememberedStyle="off"
            onAuthenticated={onOtpVerify}
          />
        </div>

        <div
          id="stage-panel-accounts"
          role="tabpanel"
          aria-labelledby="stage-tab-accounts"
          hidden={stageTab !== "accounts"}
          className="pbauth-stage-slot w-full max-w-[400px]"
        >
          <LinkedAccounts client={accountsClient} theme="auto" />
        </div>

        <div
          id="stage-panel-ar"
          role="tabpanel"
          aria-labelledby="stage-tab-ar"
          hidden={stageTab !== "ar"}
          className="pbauth-stage-slot w-full max-w-[400px]"
        >
          <AuthCard
            client={pbClient}
            methods={DEMO_METHODS}
            theme="auto"
            locale={ar}
            dir="rtl"
            onAuthenticated={onSignIn}
          />
        </div>

        <div
          id="stage-panel-oauth"
          role="tabpanel"
          aria-labelledby="stage-tab-oauth"
          hidden={stageTab !== "oauth"}
          className="pbauth-stage-slot w-full max-w-[420px]"
        >
          <OAuthConsentCard
            client={oauthClient}
            theme="auto"
            appName="Acme Notes"
            appIcon={<PBAuthMark className="size-6" />}
            query="?client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclient-metadata.json"
            scopeLabels={{
              "notes:read": { title: "Read notes", description: "Search and read saved notes." },
              "notes:write": { title: "Write notes", description: "Create and edit notes." },
            }}
            onRedirect={onRedirect}
          />
        </div>

        <div
          id="stage-panel-mcp"
          role="tabpanel"
          aria-labelledby="stage-tab-mcp"
          hidden={stageTab !== "mcp"}
          className="pbauth-stage-slot w-full max-w-[460px]"
        >
          <MCPSetupCard mcpUrl="https://api.example.com/mcp" serverName="Acme Notes" theme="auto" defaultClient="claude" />
        </div>
      </div>

      {authNotice ? (
        <p className="mt-3 text-center text-[13px] font-medium text-(--accent-link)" role="status">
          {authNotice}
        </p>
      ) : (
        <p className="mt-3 text-center text-[13px] text-(--muted)">
          Live <code className="font-mono text-(--ink)">pocketbase-auth</code> components with an in-memory client.
        </p>
      )}
    </div>
  );
}

function QuickstartSection(): ReactNode {
  const [quickstartTab, setQuickstartTab] = useState<string>("go");
  return (
    <div className="mt-5">
      <TabStrip
        idPrefix="qs"
        ariaLabel="Setup examples"
        tabs={QUICKSTART_TABS}
        selectedId={quickstartTab}
        onSelect={setQuickstartTab}
      />

      {QUICKSTART_TABS.map((t) => (
        <div
          key={t.id}
          id={`qs-panel-${t.id}`}
          role="tabpanel"
          aria-labelledby={`qs-tab-${t.id}`}
          hidden={quickstartTab !== t.id}
          className="pt-4"
        >
          <div className="overflow-hidden rounded-xl border border-(--border) bg-(--surface)">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--border) bg-(--bg-subtle) px-4 py-2">
              <span className="font-mono text-[13px] text-(--muted)">{t.lang}</span>
              <div className="flex items-center gap-3">
                <a
                  href={t.href}
                  rel={t.href.startsWith("http") ? "noopener" : undefined}
                  className="text-[13px] font-medium text-(--accent-link) hover:underline"
                >
                  {t.linkLabel}
                </a>
                <CopyButton value={t.code} label={`Copy ${t.label} snippet`} />
              </div>
            </div>
            <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-[1.6] text-(--ink)">
              <code>{t.code}</code>
            </pre>
          </div>
        </div>
      ))}
    </div>
  );
}

/** LandingApp renders the SSR-ready pbauth landing page with a stable interactive component stage. */
export function LandingApp(): ReactNode {
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const syncTheme = () => {
      const root = document.documentElement;
      let stored = root.dataset.theme;
      if (!stored) {
        try {
          stored = localStorage.getItem(THEME_KEY) ?? undefined;
        } catch {
          // Storage may be disabled in private browsing sessions.
        }
        if (stored === "light" || stored === "dark") root.dataset.theme = stored;
      }
      const isDarkNow = stored ? stored === "dark" : root.classList.contains("dark") || media.matches;
      root.classList.toggle("dark", isDarkNow);
    };
    syncTheme();
    const onMedia = () => {
      if (!document.documentElement.dataset.theme) {
        document.documentElement.classList.toggle("dark", media.matches);
      }
    };
    media.addEventListener("change", onMedia);
    return () => media.removeEventListener("change", onMedia);
  }, []);

  const toggleTheme = () => {
    const root = document.documentElement;
    const nextDark = !root.classList.contains("dark");
    const nextTheme = nextDark ? "dark" : "light";
    root.dataset.theme = nextTheme;
    root.classList.toggle("dark", nextDark);
    try {
      localStorage.setItem(THEME_KEY, nextTheme);
    } catch {
      // Storage may be disabled in private browsing sessions.
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-(--bg) text-(--ink)">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-4 focus:z-50 focus:rounded-lg focus:bg-(--accent) focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-(--accent-ink)"
      >
        Skip to content
      </a>

      <header className="pb-site-header sticky top-0 z-30 border-b border-(--border)">
        <div className="mx-auto flex h-15 max-w-[1140px] items-center gap-4 px-4 sm:px-6">
          <a href="/" className="inline-flex items-center gap-2.5 text-[16px] font-semibold tracking-[-0.02em] text-(--ink)">
            <PBAuthMark className="size-7 shrink-0" />
            <span>pbauth</span>
          </a>

          <nav className="ml-auto flex items-center gap-4 sm:gap-6 text-sm text-(--muted)" aria-label="Main">
            <a href="/docs/providers/" className="transition-colors hover:text-(--ink)">
              Docs
            </a>
            <a href="/docs/benchmarks/" className="hidden sm:inline transition-colors hover:text-(--ink)">
              Benchmarks
            </a>
            <a href="/demo/" className="transition-colors hover:text-(--ink)">
              Demo
            </a>
            <a href={REPO_URL} rel="noopener" className="hidden sm:inline transition-colors hover:text-(--ink)">
              GitHub
            </a>
          </nav>

          <button type="button" className="pb-theme-btn" aria-label="Toggle color theme" onClick={toggleTheme}>
            <SunIcon className="pb-icon-sun size-4" />
            <MoonIcon className="pb-icon-moon size-4" />
          </button>
        </div>
      </header>

      <main id="main" className="flex-1">
        <section className="mx-auto max-w-[1140px] px-4 pt-10 pb-12 sm:px-6 sm:pt-14 lg:py-16">
          <div className="grid items-start gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="min-w-0 lg:col-span-5 lg:pt-2">
              <h1 className="text-4xl font-bold leading-[1.08] tracking-[-0.03em] text-balance text-(--ink) sm:text-5xl">
                PocketBase auth, minus the bloat.
              </h1>

              <p className="mt-4 max-w-[44ch] text-[17px] leading-[1.55] text-(--body) text-pretty">
                Same-tab OAuth2, 6-digit OTP, account linking, and MCP auth compiled into your PocketBase binary.
              </p>

              <div className="mt-7 flex flex-wrap items-center gap-3">
                <a
                  href="/demo/"
                  className="pb-control-btn rounded-lg bg-(--accent) px-4 text-sm font-medium text-(--accent-ink) hover:bg-(--accent-hover)"
                >
                  Open playground
                </a>
                <a
                  href="/docs/providers/"
                  className="pb-control-btn rounded-lg border border-(--border-strong) bg-(--surface) px-4 text-sm font-medium text-(--ink) hover:bg-(--surface-raised)"
                >
                  Read the docs
                </a>
              </div>

              <InstallCommandBox />

              <dl className="mt-7 grid grid-cols-3 items-end gap-4 border-t border-(--border) pt-5">
                <div>
                  <dt className="text-[13px] text-(--muted)">Idle RAM</dt>
                  <dd className="mt-1 text-xl font-semibold tracking-[-0.02em] tabular-nums text-(--ink)">
                    37.2 MiB
                  </dd>
                </div>
                <div>
                  <dt className="text-[13px] text-(--muted)">Providers</dt>
                  <dd className="mt-1 text-xl font-semibold tracking-[-0.02em] tabular-nums text-(--ink)">6 OAuth2</dd>
                </div>
                <div>
                  <dt className="text-[13px] text-(--muted)">Runtime</dt>
                  <dd className="mt-1 text-xl font-semibold tracking-[-0.02em] text-(--ink)">1 binary</dd>
                </div>
              </dl>
            </div>

            <div className="min-w-0 lg:col-span-7">
              <ComponentStage />
            </div>
          </div>
        </section>

        <section
          className="mx-auto max-w-[1140px] border-t border-(--border) px-4 py-12 sm:px-6"
          aria-labelledby="capabilities-heading"
        >
          <h2 id="capabilities-heading" className="text-2xl font-semibold tracking-[-0.025em] text-(--ink) sm:text-[1.75rem]">
            What pbauth adds to PocketBase
          </h2>

          <div className="relative mt-6 overflow-x-auto rounded-2xl border border-(--border) bg-(--surface) p-2 sm:p-3">
            <table className="pb-matrix">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">Feature</span>
                  </th>
                  <th scope="col" className="pb-matrix__us">
                    <span className="inline-flex items-center justify-center gap-2">
                      <PBAuthMark className="size-6 shrink-0" />
                      <span>pbauth</span>
                    </span>
                  </th>
                  <th scope="col" className="pb-matrix__other">
                    <span className="inline-flex items-center justify-center gap-2 text-(--ink)">
                      <PocketBaseLogo className="size-5 shrink-0" />
                      <span>PocketBase alone</span>
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {FEATURE_MATRIX.map((row) => (
                  <tr key={row.feature}>
                    <th scope="row">{row.feature}</th>
                    <td className="pb-matrix__us">
                      {row.pbauth === "check" ? (
                        <span className="relative inline-flex items-center justify-center">
                          <span className="sr-only">Included</span>
                          <CheckMarkIcon className="pb-matrix__check size-5" />
                        </span>
                      ) : (
                        row.pbauth
                      )}
                    </td>
                    <td className="pb-matrix__other">
                      {row.pocketbase === "dash" ? (
                        <span className="relative inline-flex items-center justify-center">
                          <span className="sr-only">Not included</span>
                          <DashMarkIcon className="pb-matrix__dash h-1 w-5" />
                        </span>
                      ) : (
                        row.pocketbase
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section
          className="mx-auto max-w-[1140px] border-t border-(--border) px-4 py-12 sm:px-6"
          aria-labelledby="quickstart-heading"
        >
          <h2 id="quickstart-heading" className="text-2xl font-semibold tracking-[-0.025em] text-(--ink) sm:text-[1.75rem]">
            Add to your PocketBase app
          </h2>

          <QuickstartSection />
        </section>

        <section
          className="mx-auto max-w-[1140px] border-t border-(--border) px-4 py-12 sm:px-6"
          aria-labelledby="footprint-heading"
        >
          <div className="pb-cost-card rounded-2xl border border-(--border) bg-(--surface) p-5 sm:p-8">
            <h2 id="footprint-heading" className="text-2xl font-semibold tracking-[-0.025em] text-(--ink) sm:text-[1.75rem]">
              What it costs to self-host auth
            </h2>
            <p className="mt-1.5 text-[15px] text-(--muted)">Lower is better. Each metric has its own scale.</p>

            <ul className="mt-5 flex flex-wrap items-center gap-x-8 gap-y-2.5 text-sm font-medium text-(--body)" aria-label="Compared stacks">
              {COST_LEGEND.map((item) => (
                <li key={item.id} className="inline-flex items-center gap-2">
                  <StackIcon id={item.id} />
                  <span>{item.name}</span>
                </li>
              ))}
            </ul>

            <div className="mt-6 divide-y divide-(--matrix-rule)">
              {COST_METRICS.map((metric) => (
                <div
                  key={metric.id}
                  className="grid grid-cols-1 gap-4 py-6 first:pt-2 last:pb-2 md:grid-cols-[260px_1fr] md:items-center md:gap-8"
                >
                  <div>
                    <h3 className="text-lg font-semibold tracking-[-0.015em] text-(--ink)">{metric.title}</h3>
                    <p className="mt-1 text-sm font-medium text-(--accent-link)">{metric.gain}</p>
                  </div>

                  <div className="flex min-w-0 flex-col gap-3">
                    {metric.rows.map((row) => {
                      const barColor = STACK_BAR_VAR[row.id];
                      const isUs = row.id === "pbauth";
                      return (
                        <div key={row.id} className="relative flex min-w-0 items-center gap-3">
                          <StackIcon id={row.id} />
                          <span className="sr-only">{STACK_NAMES[row.id]}: </span>
                          {row.units ? (
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1.5">
                              <span
                                className="inline-flex flex-wrap items-center gap-1.5"
                                style={{ ["--bar-color" as string]: barColor }}
                                aria-hidden="true"
                              >
                                {Array.from({ length: row.units }, (_, index) => (
                                  <span key={index} className="pb-cost-unit" />
                                ))}
                              </span>
                              <span
                                className={`text-sm font-semibold tabular-nums ${
                                  isUs ? "text-(--accent-link)" : "text-(--ink)"
                                }`}
                              >
                                {row.label}
                              </span>
                            </div>
                          ) : (
                            <div className="flex min-w-0 flex-1 items-center gap-3">
                              <span
                                className="pb-cost-bar"
                                style={{
                                  ["--bar-color" as string]: barColor,
                                  ["--ratio" as string]: String(row.ratio ?? 0),
                                }}
                                aria-hidden="true"
                              >
                                <span className="pb-cost-bar__fill" style={{ width: `${row.solidPct ?? 100}%` }} />
                              </span>
                              <span
                                className={`shrink-0 whitespace-nowrap text-sm font-semibold tabular-nums ${
                                  isUs ? "text-(--accent-link)" : "text-(--ink)"
                                }`}
                              >
                                {row.label}
                              </span>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <p className="mt-6 text-[13px] leading-[1.5] text-(--muted)">
              pbauth measured on Linux x86_64 with Go 1.27 and PocketBase v0.40.6. Better Auth and Supabase are typical
              self-hosted footprints, the faded bar shows the range.{" "}
              <a href="/docs/benchmarks/" className="font-medium text-(--accent-link) hover:underline">
                Read methodology
              </a>
            </p>
          </div>
        </section>

        <section
          className="mx-auto max-w-[1140px] border-t border-(--border) px-4 py-12 pb-16 sm:px-6"
          aria-labelledby="docs-heading"
        >
          <h2 id="docs-heading" className="text-2xl font-semibold tracking-[-0.025em] text-(--ink) sm:text-[1.75rem]">
            Documentation
          </h2>
          <ul className="mt-5 divide-y divide-(--border) border-y border-(--border)">
            {DOC_LINKS.map((d) => (
              <li key={d.slug}>
                <a
                  href={`/docs/${d.slug}/`}
                  className="group flex items-center justify-between gap-4 py-4 transition-colors"
                >
                  <span className="min-w-0">
                    <span className="text-[15px] font-medium text-(--ink) group-hover:text-(--accent-link)">
                      {d.title}
                    </span>
                    <span className="block text-sm text-(--body) sm:mt-0.5">{d.summary}</span>
                  </span>
                  <ChevronRightIcon className="size-4 shrink-0 text-(--muted) transition-colors group-hover:text-(--accent-link)" />
                </a>
              </li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="border-t border-(--border) py-7 text-sm text-(--muted)">
        <div className="mx-auto flex max-w-[1140px] flex-wrap items-center justify-between gap-4 px-4 sm:px-6">
          <span className="inline-flex items-center gap-2">
            <PBAuthMark className="size-4.5 shrink-0" />
            <span>pbauth (MIT License)</span>
          </span>
          <nav className="flex flex-wrap gap-5" aria-label="Footer">
            <a href="/docs/providers/" className="transition-colors hover:text-(--ink)">
              Docs
            </a>
            <a href="/demo/" className="transition-colors hover:text-(--ink)">
              Demo
            </a>
            <a href="/llms.txt" className="transition-colors hover:text-(--ink)">
              llms.txt
            </a>
            <a href={REPO_URL} rel="noopener" className="transition-colors hover:text-(--ink)">
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
