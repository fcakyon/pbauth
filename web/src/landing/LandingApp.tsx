import { Button, Card, Chip, Link, Tabs, buttonVariants } from "@heroui/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AuthCard } from "../AuthCard";
import { formatMessage } from "../i18n";
import { ar, de, en, es, fr, tr } from "../i18n/locales";
import appleDark from "../logos/apple-dark.svg?raw";
import appleLight from "../logos/apple-light.svg?raw";
import chatgptDark from "../logos/chatgpt-dark.svg?raw";
import chatgptLight from "../logos/chatgpt-light.svg?raw";
import githubDark from "../logos/github-dark.svg?raw";
import githubLight from "../logos/github-light.svg?raw";
import googleLogo from "../logos/google.svg?raw";
import huggingfaceLogo from "../logos/huggingface.svg?raw";
import microsoftLogo from "../logos/microsoft.svg?raw";
import { ClientLogo } from "../oauth/ClientLogo";
import { MCPSetupCard } from "../oauth/MCPSetupCard";
import { OAuthConsentCard } from "../oauth/OAuthConsentCard";
import type { VerifiedClientKind } from "../oauth/verifiedClient";
import type { PublicMethods } from "../types";
import type { PBAuthLocalePack } from "../i18n/types";
import { createDemoClient, createDemoOAuthClient, DEMO_OAUTH_REQUESTS, type DemoSettings } from "../demo/fakeClient";
import { BetterAuthLogo, CopyIcon, MoonIcon, PBAuthMark, PocketBaseLogo, SunIcon, SupabaseLogo } from "./BrandMarks";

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

type ProviderChipSpec = {
  id: string;
  label: string;
  lightSvg: string;
  darkSvg?: string;
};

const PROVIDERS: readonly ProviderChipSpec[] = [
  { id: "google", label: "Google", lightSvg: googleLogo },
  { id: "microsoft", label: "Microsoft", lightSvg: microsoftLogo },
  { id: "github", label: "GitHub", lightSvg: githubLight, darkSvg: githubDark },
  { id: "apple", label: "Apple", lightSvg: appleLight, darkSvg: appleDark },
  { id: "huggingface", label: "Hugging Face", lightSvg: huggingfaceLogo },
  { id: "chatgpt", label: "ChatGPT", lightSvg: chatgptLight, darkSvg: chatgptDark },
];

const AI_CLIENTS: readonly {
  id: VerifiedClientKind;
  label: string;
}[] = [
  { id: "claude", label: "Claude" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "codex", label: "Codex" },
  { id: "vscode", label: "VS Code" },
  { id: "cursor", label: "Cursor" },
  { id: "t3-code", label: "T3 Code" },
];

type LocaleCode = "en" | "tr" | "ar" | "es" | "fr" | "de";

const LOCALE_PACKS: Record<LocaleCode, { label: string; pack: PBAuthLocalePack }> = {
  en: { label: "EN", pack: en },
  tr: { label: "TR", pack: tr },
  ar: { label: "AR · RTL", pack: ar },
  es: { label: "ES", pack: es },
  fr: { label: "FR", pack: fr },
  de: { label: "DE", pack: de },
};

const INSTALL_CMDS: Record<"go" | "npm", { cmd: string; note: string }> = {
  go: {
    cmd: "go get github.com/fcakyon/pbauth",
    note: "Go plugin, migrations, OTP, and OAuth 2.1",
  },
  npm: {
    cmd: "npm i pocketbase-auth pocketbase",
    note: "10.8 kB login UI + subpath /oauth components",
  },
};

const QUICKSTART_TABS: readonly {
  id: string;
  label: string;
  lang: string;
  caption: string;
  code: string;
}[] = [
  {
    id: "go",
    label: "Go backend",
    lang: "main.go",
    caption: "Wire providers, 6-digit email OTP, and routes into PocketBase in five lines.",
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
    caption: "Drop in AuthCard for login and LinkedAccounts for connected providers.",
    code: `import PocketBase from "pocketbase";
import "pocketbase-auth/pbauth.css";
import { AuthCard, LinkedAccounts, createPBAuthClient } from "pocketbase-auth";

const client = createPBAuthClient(new PocketBase("/"));

export const SignIn = () => <AuthCard client={client} onAuthenticated={() => location.assign("/")} />;
export const Accounts = () => <LinkedAccounts client={client} />;`,
  },
  {
    id: "oauth",
    label: "OAuth & MCP",
    lang: "server.go",
    caption: "Turn PocketBase into an OAuth 2.1 + MCP server for Claude, ChatGPT, Codex, and T3 Code.",
    code: `srv, _ := oauth.Register(app, oauth.Config{
\tResourceName: "Acme Notes",
\tDefaultScope: "notes:read",
\tAllowDynamicClientRegistration: true,
})
app.OnServe().BindFunc(func(se *core.ServeEvent) error {
\tse.Router.GET("/mcp", srv.RequireScope("notes:read")(mcpHandler))
\treturn se.Next()
})`,
  },
  {
    id: "agent",
    label: "Agent skill",
    lang: "terminal",
    caption: "Install the pbauth skill so coding agents wire OAuth and run offline consent checks.",
    code: `# Works with Codex CLI, Antigravity, and Claude Code
npx skills add fcakyon/pbauth`,
  },
];

type StackMetric = {
  id: string;
  name: string;
  us?: boolean;
  noteOne: string;
  noteFive: string;
  oneLabel: string;
  fiveLabel: string;
  oneSolidPct: number;
  oneRangePct?: number;
  fiveSolidPct: number;
  fiveRangePct?: number;
};

const STACK_METRICS: readonly StackMetric[] = [
  {
    id: "pbauth",
    name: "PocketBase + pbauth",
    us: true,
    oneLabel: "37.2 MiB",
    fiveLabel: "185.6 MiB",
    noteOne: "Measured Linux VmRSS · one 24.2 MiB Go binary + embedded SQLite",
    noteFive: "Measured Linux VmRSS · 5 isolated processes, 5 SQLite DBs",
    oneSolidPct: 3,
    fiveSolidPct: 3.5,
  },
  {
    id: "better-auth",
    name: "Better Auth + Postgres",
    oneLabel: "130–300 MiB",
    fiveLabel: "450–900 MiB",
    noteOne: "Typical estimate · Node.js server + Postgres (80–150 MiB on SQLite)",
    noteFive: "Typical estimate · 5 Node apps + shared Postgres (0.7–1.5 GB isolated)",
    oneSolidPct: 7,
    oneRangePct: 16,
    fiveSolidPct: 7,
    fiveRangePct: 14,
  },
  {
    id: "supabase",
    name: "Supabase self-hosted",
    oneLabel: "1.5–3 GB",
    fiveLabel: "7.5–15+ GB",
    noteOne: "Typical estimate · idle Docker stack (4 GB recommended minimum)",
    noteFive: "Typical estimate · 5 isolated Docker Compose stacks",
    oneSolidPct: 50,
    oneRangePct: 100,
    fiveSolidPct: 50,
    fiveRangePct: 100,
  },
];

const DOC_LINKS: readonly { slug: string; title: string; summary: string }[] = [
  { slug: "providers", title: "Providers", summary: "Env setup for 6 OAuth2 providers and SMTP OTP." },
  { slug: "linking", title: "Account linking", summary: "Proof-verified multi-login mapping and hooks." },
  { slug: "ui", title: "React UI", summary: "AuthCard, 6-digit OTP slots, locales, and themes." },
  { slug: "oauth", title: "OAuth 2.1 & MCP", summary: "Consent screens, CIMD, DCR, and ID-JAG setup." },
  { slug: "benchmarks", title: "Benchmarks", summary: "Measured Linux RAM vs Node and Docker stacks." },
];

function StackLogoPair({ id }: { id: string }): ReactNode {
  if (id === "pbauth") {
    return (
      <span className="inline-flex items-center gap-1.5">
        <PBAuthMark className="size-5 shrink-0" />
        <PocketBaseLogo className="size-4.5 shrink-0 text-foreground" />
      </span>
    );
  }
  if (id === "better-auth") {
    return <BetterAuthLogo className="size-4.5 shrink-0 text-muted" />;
  }
  return <SupabaseLogo className="size-4.5 shrink-0" />;
}

/** LandingApp renders the SSR-ready pbauth landing page built on HeroUI v3 components. */
export function LandingApp(): ReactNode {
  const [dark, setDark] = useState(false);
  const [installMode, setInstallMode] = useState<"go" | "npm">("go");
  const [copiedId, setCopiedId] = useState<string>("");
  const [stageTab, setStageTab] = useState<string>("sign-in");
  const [bentoLocale, setBentoLocale] = useState<LocaleCode>("ar");
  const [quickstartTab, setQuickstartTab] = useState<string>("go");
  const [ramApps, setRamApps] = useState<"one" | "five">("one");
  const [authNotice, setAuthNotice] = useState<string>("");

  useEffect(() => {
    const syncTheme = () => {
      const root = document.documentElement;
      const stored = root.dataset.theme;
      const isDarkNow = stored ? stored === "dark" : root.classList.contains("dark");
      setDark(isDarkNow);
    };
    syncTheme();
    const media = matchMedia("(prefers-color-scheme: dark)");
    const onMedia = () => {
      if (!document.documentElement.dataset.theme) {
        const next = media.matches;
        document.documentElement.classList.toggle("dark", next);
        setDark(next);
      }
    };
    media.addEventListener("change", onMedia);
    return () => media.removeEventListener("change", onMedia);
  }, []);

  const toggleTheme = () => {
    const nextDark = !dark;
    const nextTheme = nextDark ? "dark" : "light";
    const root = document.documentElement;
    root.dataset.theme = nextTheme;
    root.classList.toggle("dark", nextDark);
    try {
      localStorage.setItem(THEME_KEY, nextTheme);
    } catch {
      // Storage may be disabled in private browsing sessions.
    }
    setDark(nextDark);
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? "" : prev)), 1600);
    } catch {
      setCopiedId("");
    }
  };

  const demoSettings = useMemo<DemoSettings>(
    () => ({
      methods: DEMO_METHODS,
      conflictNext: () => false,
    }),
    [],
  );
  const pbClient = useMemo(() => {
    const client = createDemoClient(() => demoSettings);
    client.saveRememberedLogin({ email: "ada.lovelace@gmail.com", provider: "google" });
    return client;
  }, [demoSettings]);
  const otpClient = useMemo(() => createDemoClient(() => demoSettings), [demoSettings]);
  const oauthClient = useMemo(() => createDemoOAuthClient(pbClient, () => DEMO_OAUTH_REQUESTS.claude), [pbClient]);

  const activeLocalePack = LOCALE_PACKS[bentoLocale].pack;

  return (
    <div className="min-h-screen flex flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-4 focus:z-50 focus:px-3 focus:py-2 focus:rounded-lg focus:bg-(--accent) focus:text-(--accent-foreground) focus:text-sm focus:font-medium"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-border/80 bg-(--background)/85 backdrop-blur-md">
        <div className="mx-auto flex h-15 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <a href="/" className="inline-flex items-center gap-2.5 font-semibold tracking-tight text-foreground">
            <PBAuthMark className="size-7 shrink-0" />
            <span className="text-[17px]">pbauth</span>
          </a>

          <nav className="ml-auto flex items-center gap-3 sm:gap-6 text-sm text-muted" aria-label="Main">
            <a href="/docs/providers/" className="hover:text-foreground transition-colors">
              Docs
            </a>
            <a href="/docs/benchmarks/" className="hidden sm:inline hover:text-foreground transition-colors">
              Benchmarks
            </a>
            <a href="/demo/" className="hover:text-foreground transition-colors">
              Demo
            </a>
            <a href={REPO_URL} rel="noopener" className="hover:text-foreground transition-colors">
              GitHub
            </a>
          </nav>

          <Button
            isIconOnly
            size="sm"
            variant="outline"
            aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
            onPress={toggleTheme}
          >
            {dark ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
          </Button>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* Hero */}
        <section className="mx-auto max-w-6xl px-4 pt-10 pb-12 sm:px-6 sm:pt-14 lg:py-16">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
            <div className="min-w-0 lg:col-span-6">
              <h1 className="pb-rise-1 text-[2.25rem] font-bold tracking-[-0.035em] leading-[1.06] text-foreground sm:text-5xl lg:text-[3.35rem]">
                PocketBase auth, minus the bloat.
              </h1>

              <p className="pb-rise-2 mt-4 max-w-xl text-base leading-relaxed text-muted sm:text-[17px]">
                OAuth2, 6-digit OTP, 6 locales with Arabic RTL, account linking, and MCP consent compiled into your Go
                binary. Measured at 37.2 MiB idle on Linux.
              </p>

              <div className="pb-rise-3 mt-7 flex flex-wrap items-center gap-3">
                <a href="/demo/" className={buttonVariants({ variant: "primary", size: "lg" })}>
                  Open playground
                </a>
                <a href="/docs/providers/" className={buttonVariants({ variant: "outline", size: "lg" })}>
                  Read the docs
                </a>
              </div>

              <div className="pb-rise-3 mt-6 max-w-lg rounded-xl border border-border bg-surface p-2 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1.5">
                  <div className="flex items-center gap-1">
                    {(["go", "npm"] as const).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setInstallMode(kind)}
                        className={`rounded-md px-2.5 py-0.5 text-xs font-medium transition-colors cursor-pointer ${
                          installMode === kind ? "bg-(--accent)/12 text-(--accent)" : "text-muted hover:text-foreground"
                        }`}
                      >
                        {kind === "go" ? "Go package" : "React package"}
                      </button>
                    ))}
                  </div>
                  <span className="text-[11px] text-muted">{INSTALL_CMDS[installMode].note}</span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-secondary px-2.5 py-2 sm:px-3">
                  <code className="overflow-x-auto whitespace-nowrap font-mono text-[11px] text-foreground sm:text-xs">
                    {INSTALL_CMDS[installMode].cmd}
                  </code>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="shrink-0"
                    aria-label="Copy install command"
                    onPress={() => void copyText("install", INSTALL_CMDS[installMode].cmd)}
                  >
                    <CopyIcon />
                    {copiedId === "install" ? "Copied" : "Copy"}
                  </Button>
                </div>
              </div>

              <ul className="pb-rise-3 mt-6 flex flex-wrap items-center gap-2" aria-label="Built-in OAuth2 providers">
                {PROVIDERS.map((p) => (
                  <li
                    key={p.id}
                    className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs"
                  >
                    {p.darkSvg ? (
                      <>
                        <span
                          className="inline-grid size-4 place-items-center dark:hidden"
                          aria-hidden="true"
                          dangerouslySetInnerHTML={{ __html: p.lightSvg }}
                        />
                        <span
                          className="hidden size-4 place-items-center dark:inline-grid"
                          aria-hidden="true"
                          dangerouslySetInnerHTML={{ __html: p.darkSvg }}
                        />
                      </>
                    ) : (
                      <span
                        className="inline-grid size-4 place-items-center"
                        aria-hidden="true"
                        dangerouslySetInnerHTML={{ __html: p.lightSvg }}
                      />
                    )}
                    <span>{p.label}</span>
                  </li>
                ))}
              </ul>
            </div>

            {/* Interactive UI Stage */}
            <div className="min-w-0 lg:col-span-6">
              <div className="relative rounded-2xl border border-border bg-surface-secondary/70 p-3 sm:p-5">
                <div
                  className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-2xl"
                  aria-hidden="true"
                >
                  <div className="pb-stage-grid absolute inset-0 opacity-65" />
                  <div className="pb-stage-glow absolute -inset-8" />
                </div>

                <Tabs
                  className="pb-stage-tabs"
                  selectedKey={stageTab}
                  onSelectionChange={(key) => {
                    setAuthNotice("");
                    setStageTab(String(key));
                  }}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-label="Interactive pbauth components" className="w-full justify-between">
                      <Tabs.Tab id="sign-in">
                        Sign in
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="otp">
                        OTP
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="ar">
                        Arabic
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="oauth">
                        Consent
                        <Tabs.Indicator />
                      </Tabs.Tab>
                      <Tabs.Tab id="mcp">
                        MCP
                        <Tabs.Indicator />
                      </Tabs.Tab>
                    </Tabs.List>
                  </Tabs.ListContainer>

                  <Tabs.Panel id="sign-in" className="pt-4">
                    <div className="pbauth-stage-slot pb-panel-enter mx-auto max-w-[400px]">
                      <AuthCard
                        client={pbClient}
                        methods={DEMO_METHODS}
                        onAuthenticated={(rec) => setAuthNotice(`Signed in as ${rec.email}`)}
                      />
                    </div>
                  </Tabs.Panel>

                  <Tabs.Panel id="otp" className="pt-4">
                    <div className="pbauth-stage-slot pb-panel-enter mx-auto max-w-[400px]">
                      <AuthCard
                        client={otpClient}
                        methods={DEMO_METHODS}
                        initialPhase="otp-request"
                        rememberedStyle="off"
                        onAuthenticated={(rec) => setAuthNotice(`Verified OTP login for ${rec.email}`)}
                      />
                    </div>
                  </Tabs.Panel>

                  <Tabs.Panel id="ar" className="pt-4">
                    <div className="pbauth-stage-slot pb-panel-enter mx-auto max-w-[400px]">
                      <AuthCard
                        client={pbClient}
                        methods={DEMO_METHODS}
                        locale={ar}
                        dir="rtl"
                        onAuthenticated={(rec) => setAuthNotice(`Signed in as ${rec.email}`)}
                      />
                    </div>
                  </Tabs.Panel>

                  <Tabs.Panel id="oauth" className="pt-4">
                    <div className="pbauth-stage-slot pb-panel-enter mx-auto max-w-[420px]">
                      <OAuthConsentCard
                        client={oauthClient}
                        appName="Acme Notes"
                        appIcon={<PBAuthMark className="size-6" />}
                        query="?client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclient-metadata.json"
                        scopeLabels={{
                          "notes:read": { title: "Read notes", description: "Search and read saved notes." },
                          "notes:write": { title: "Write notes", description: "Create and edit notes." },
                        }}
                        onRedirect={(url) => setAuthNotice(`Approved redirect to ${new URL(url).hostname}`)}
                      />
                    </div>
                  </Tabs.Panel>

                  <Tabs.Panel id="mcp" className="pt-4">
                    <div className="pbauth-stage-slot pb-panel-enter mx-auto max-w-[460px]">
                      <MCPSetupCard
                        mcpUrl="https://api.example.com/mcp"
                        serverName="Acme Notes"
                        defaultClient="claude"
                        docsHref="/docs/oauth/"
                      />
                    </div>
                  </Tabs.Panel>
                </Tabs>

                {authNotice ? (
                  <p className="mt-3 text-center text-xs font-medium text-(--accent)" role="status">
                    {authNotice}
                  </p>
                ) : (
                  <p className="mt-3 text-center text-xs text-muted">
                    Live React components from <code className="font-mono">pocketbase-auth</code> with an in-memory
                    client.
                  </p>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Bento capabilities */}
        <section className="mx-auto max-w-6xl px-4 py-10 sm:px-6" aria-labelledby="capabilities-heading">
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2 id="capabilities-heading" className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                Built to drop into existing PocketBase apps
              </h2>
              <p className="mt-1.5 text-sm text-muted">
                Auth routes, migrations, and isolated React subpaths with zero external databases.
              </p>
            </div>
            <Link href="/docs/oauth/" className="text-sm font-medium text-(--accent)">
              Explore OAuth 2.1 &amp; MCP
              <Link.Icon />
            </Link>
          </div>

          <div className="grid gap-4 md:grid-cols-12">
            <Card className="pb-card-hover min-w-0 md:col-span-7">
              <Card.Header>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Card.Title>Ready for MCP &amp; OAuth 2.1 clients</Card.Title>
                  <Chip color="accent" size="sm" variant="soft">
                    pocketbase-auth/oauth
                  </Chip>
                </div>
                <Card.Description>
                  Issue scoped tokens, verify client metadata via CIMD, and ship branded consent plus one-click client
                  onboarding without bloating your login bundle.
                </Card.Description>
              </Card.Header>
              <Card.Content>
                <div className="mt-2 flex flex-wrap gap-2" data-pbauth-theme="auto">
                  {AI_CLIENTS.map((c) => (
                    <span
                      key={c.id}
                      className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface-secondary px-2.5 py-1.5 text-xs font-medium text-foreground"
                    >
                      <ClientLogo kind={c.id} size={15} />
                      <span>{c.label}</span>
                    </span>
                  ))}
                </div>
              </Card.Content>
            </Card>

            <Card className="pb-card-hover min-w-0 md:col-span-5">
              <Card.Header>
                <Card.Title>Same-tab PKCE by default</Card.Title>
                <Card.Description>
                  Popups fail on mobile Safari and installed PWAs. pbauth redirects in the same tab with PKCE S256, a
                  scoped HttpOnly state cookie, and a 60s single-use ticket.
                </Card.Description>
              </Card.Header>
              <Card.Content>
                <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[11px] text-muted">
                  <span className="rounded-md border border-border px-2 py-1">code_challenge=S256</span>
                  <span className="rounded-md border border-border px-2 py-1">HttpOnly cookie</span>
                  <span className="rounded-md border border-border px-2 py-1">1-use ticket</span>
                </div>
              </Card.Content>
            </Card>

            <Card className="pb-card-hover min-w-0 md:col-span-5">
              <Card.Header>
                <Card.Title>Proof-verified account linking</Card.Title>
                <Card.Description>
                  Connect multiple Google, GitHub, or Apple logins to one PocketBase record using signed ownership
                  proofs and explicit 409 conflict merges.
                </Card.Description>
              </Card.Header>
              <Card.Content>
                <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-muted">OnBeforeOAuthCreate · OnAccountConnect</span>
                  <a href="/docs/linking/" className="font-medium text-(--accent) hover:underline">
                    Read guide
                  </a>
                </div>
              </Card.Content>
            </Card>

            <Card className="pb-card-hover min-w-0 md:col-span-7">
              <Card.Header>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Card.Title>6 locales built in, including Arabic RTL</Card.Title>
                  <div className="flex flex-wrap gap-1">
                    {(Object.keys(LOCALE_PACKS) as LocaleCode[]).map((code) => (
                      <button
                        key={code}
                        type="button"
                        onClick={() => setBentoLocale(code)}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                          bentoLocale === code
                            ? "border-(--accent) bg-(--accent)/12 text-(--accent)"
                            : "border-border text-muted hover:text-foreground"
                        }`}
                      >
                        {LOCALE_PACKS[code].label}
                      </button>
                    ))}
                  </div>
                </div>
                <Card.Description>
                  Click any locale to preview live copy and directionality. Split subpath imports ensure unused
                  languages stay tree-shaken.
                </Card.Description>
              </Card.Header>
              <Card.Content>
                <div
                  dir={activeLocalePack.dir}
                  className="mt-2 rounded-xl border border-border bg-surface-secondary px-4 py-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">
                      {activeLocalePack.messages.signInTitle}
                    </span>
                    <span className="font-mono text-[11px] text-muted">dir="{activeLocalePack.dir}"</span>
                  </div>
                  <p className="mt-1 text-xs text-muted">
                    {formatMessage(activeLocalePack.messages.otpVerifySubtitle, {
                      length: 6,
                      email: "ada@example.com",
                    })}
                  </p>
                </div>
              </Card.Content>
            </Card>
          </div>
        </section>

        {/* Quickstart */}
        <section className="mx-auto max-w-6xl px-4 py-10 sm:px-6" aria-labelledby="quickstart">
          <h2 id="quickstart" className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            Up and running in minutes
          </h2>
          <p className="mt-1.5 text-sm text-muted">
            Switch between server, React UI, OAuth consent, or agent CLI setup.
          </p>

          <div className="mt-5 min-w-0">
            <Tabs
              className="pb-quickstart-tabs"
              selectedKey={quickstartTab}
              onSelectionChange={(key) => setQuickstartTab(String(key))}
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label="Quickstart language tabs">
                  {QUICKSTART_TABS.map((t) => (
                    <Tabs.Tab key={t.id} id={t.id}>
                      {t.label}
                      <Tabs.Indicator />
                    </Tabs.Tab>
                  ))}
                </Tabs.List>
              </Tabs.ListContainer>

              {QUICKSTART_TABS.map((t) => (
                <Tabs.Panel key={t.id} id={t.id} className="pt-4">
                  <p className="mb-3 text-sm text-muted">{t.caption}</p>
                  <div className="overflow-hidden rounded-xl border border-border bg-surface">
                    <div className="flex items-center justify-between border-b border-border bg-surface-secondary px-4 py-2">
                      <span className="font-mono text-xs text-muted">{t.lang}</span>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Copy ${t.label} snippet`}
                        onPress={() => void copyText(`qs-${t.id}`, t.code)}
                      >
                        <CopyIcon />
                        {copiedId === `qs-${t.id}` ? "Copied" : "Copy"}
                      </Button>
                    </div>
                    <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed text-foreground">
                      <code>{t.code}</code>
                    </pre>
                  </div>
                </Tabs.Panel>
              ))}
            </Tabs>
          </div>
        </section>

        {/* Idle RAM comparison with brand logos + brand cobalt accent */}
        <section className="mx-auto max-w-6xl px-4 py-10 sm:px-6" aria-labelledby="footprint">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 id="footprint" className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                Idle memory by stack
              </h2>
              <p className="mt-1 text-sm text-muted">
                Measured Linux VmRSS for PocketBase + pbauth beside typical self-hosted estimates.
              </p>
            </div>
            <div
              className="inline-flex rounded-xl border border-border bg-surface-secondary p-1"
              role="radiogroup"
              aria-label="Number of apps"
            >
              {(["one", "five"] as const).map((count) => (
                <button
                  key={count}
                  type="button"
                  role="radio"
                  aria-checked={ramApps === count}
                  onClick={() => setRamApps(count)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    ramApps === count ? "bg-surface text-foreground shadow-2xs" : "text-muted hover:text-foreground"
                  }`}
                >
                  {count === "one" ? "1 app" : "5 apps"}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 grid gap-3">
            {STACK_METRICS.map((s) => {
              const label = ramApps === "one" ? s.oneLabel : s.fiveLabel;
              const note = ramApps === "one" ? s.noteOne : s.noteFive;
              const solidPct = ramApps === "one" ? s.oneSolidPct : s.fiveSolidPct;
              const rangePct = ramApps === "one" ? s.oneRangePct : s.fiveRangePct;
              return (
                <div
                  key={s.id}
                  className={`rounded-2xl border p-4 sm:p-5 ${
                    s.us ? "border-(--accent)/40 bg-(--accent)/5" : "border-border bg-surface"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <StackLogoPair id={s.id} />
                      <span className="font-semibold text-foreground">{s.name}</span>
                      {s.us ? (
                        <Chip color="accent" size="sm" variant="soft">
                          Measured
                        </Chip>
                      ) : null}
                    </div>
                    <span
                      className={`font-mono text-lg font-bold tabular-nums ${
                        s.us ? "text-(--accent)" : "text-foreground"
                      }`}
                    >
                      {label}
                    </span>
                  </div>

                  <div className="relative mt-3 h-2.5 w-full overflow-hidden rounded-full bg-surface-secondary">
                    {rangePct ? (
                      <div
                        className="pb-bar-fill absolute inset-y-0 left-0 rounded-full bg-foreground/20"
                        style={{ width: `${rangePct}%` }}
                      />
                    ) : null}
                    <div
                      className={`pb-bar-fill relative h-full rounded-full ${
                        s.us ? "bg-(--accent)" : "bg-foreground/45"
                      }`}
                      style={{ width: `${solidPct}%` }}
                    />
                  </div>
                  <p className="mt-2 text-xs text-muted">{note}</p>
                </div>
              );
            })}
          </div>

          <div className="mt-4">
            <Link href="/docs/benchmarks/" className="text-sm font-medium text-(--accent)">
              How the numbers were measured
              <Link.Icon />
            </Link>
          </div>
        </section>

        {/* Docs grid */}
        <section className="mx-auto max-w-6xl px-4 py-10 pb-16 sm:px-6" aria-labelledby="docs-heading">
          <h2 id="docs-heading" className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
            Documentation
          </h2>
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {DOC_LINKS.map((d) => (
              <a
                key={d.slug}
                href={`/docs/${d.slug}/`}
                className="pb-card-hover group rounded-xl border border-border bg-surface p-4"
              >
                <div className="text-sm font-semibold text-foreground group-hover:text-(--accent) transition-colors">
                  {d.title}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{d.summary}</p>
              </a>
            ))}
          </div>
        </section>
      </main>

      <footer className="border-t border-border/80 py-7 text-sm text-muted">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 sm:px-6">
          <span className="inline-flex items-center gap-2">
            <PBAuthMark className="size-4.5" />
            <span>pbauth · MIT License</span>
          </span>
          <nav className="flex flex-wrap gap-5" aria-label="Footer">
            <a href="/docs/providers/" className="hover:text-foreground transition-colors">
              Docs
            </a>
            <a href="/demo/" className="hover:text-foreground transition-colors">
              Demo
            </a>
            <a href="/llms.txt" className="hover:text-foreground transition-colors">
              llms.txt
            </a>
            <a href={REPO_URL} rel="noopener" className="hover:text-foreground transition-colors">
              Source
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
