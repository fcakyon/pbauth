import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { TARGET_PBAUTH_VERSION, auditRepo, fixRepo } from "./audit-repo.mjs";

const AUDIT_SCRIPT_PATH = fileURLToPath(new URL("./audit-repo.mjs", import.meta.url));

function makeTempRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "pbauth-audit-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function makeTempGoRepo(t, files) {
  return makeTempRepo(t, {
    "go.mod": `module example.com/app

go 1.27.0

require (
\tgithub.com/fcakyon/pbauth v${TARGET_PBAUTH_VERSION}
\tgithub.com/pocketbase/pocketbase v0.40.6
)
`,
    ...files,
  });
}

test("flags repeated direct tests.NewTestApp(t.TempDir()) calls without template cloning", (t) => {
  const repo = makeTempGoRepo(t, {
    "app_test.go": `package app_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func TestOne(t *testing.T) {
\tapp, _ := tests.NewTestApp(t.TempDir())
\tdefer app.Cleanup()
}

func TestTwo(t *testing.T) {
\tapp, _ := tests.NewTestApp(t.TempDir())
\tdefer app.Cleanup()
}

func TestThree(t *testing.T) {
\tapp, _ := tests.NewTestApp(t.TempDir())
\tdefer app.Cleanup()
}
`,
  });

  const report = auditRepo(repo);
  const hits = report.findings.filter((f) => f.id === "untemplated-testapp-tempdir");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "info");
  assert.equal(hits[0].file, "app_test.go");
  assert.deepEqual(hits[0].lines, [9, 14, 19]);
  assert.match(hits[0].fix, /skills\/pbauth\/references\/integration\.md/);
});

test("flags tests.NewTestApp(t.TempDir()) inside a test helper even on single occurrence", (t) => {
  const repo = makeTempGoRepo(t, {
    "helpers_test.go": `package app_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func setupServer(t *testing.T) *tests.TestApp {
\tt.Helper()
\tapp, _ := tests.NewTestApp(t.TempDir())
\tt.Cleanup(app.Cleanup)
\treturn app
}
`,
  });

  const report = auditRepo(repo);
  const hits = report.findings.filter((f) => f.id === "untemplated-testapp-tempdir");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /setupServer\(\)/);
});

test("flags local TempDir variable passed to tests.NewTestApp inside a helper", (t) => {
  const repo = makeTempGoRepo(t, {
    "helpers_test.go": `package app_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func newServer(t *testing.T) *tests.TestApp {
\tdir := t.TempDir()
\tapp, _ := tests.NewTestApp(dir)
\treturn app
}
`,
  });

  const report = auditRepo(repo);
  const hits = report.findings.filter((f) => f.id === "untemplated-testapp-tempdir");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /newServer\(\)/);
});

test("passes cleanly when pre-migrated template cloning is used alongside explicit migration tests", (t) => {
  const repo = makeTempGoRepo(t, {
    "testutil_test.go": `package app_test

import (
\t"os"
\t"sync"
\t"testing"
\t"github.com/pocketbase/pocketbase/core"
\t"github.com/pocketbase/pocketbase/tests"
)

var (
\ttemplateOnce sync.Once
\ttemplateDir  string
)

func TestMain(m *testing.M) {
\tcode := m.Run()
\t_ = os.RemoveAll(templateDir)
\tos.Exit(code)
}

func getTemplateDir(t *testing.T) string {
\ttemplateOnce.Do(func() {
\t\tapp := core.NewBaseApp(core.BaseAppConfig{DataDir: templateDir})
\t\t_ = app.Bootstrap()
\t\t_ = app.RunAllMigrations()
\t\t_, _ = app.DB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute()
\t\t_, _ = app.AuxDB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute()
\t\t_ = app.ClearBootstrap()
\t})
\treturn templateDir
}

func setupServer(t *testing.T) *tests.TestApp {
\tt.Helper()
\tapp, _ := tests.NewTestApp(getTemplateDir(t))
\tt.Cleanup(app.Cleanup)
\treturn app
}
`,
    "migrations_test.go": `package app_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func TestFromScratchMigration(t *testing.T) {
\tapp, _ := tests.NewTestApp(t.TempDir())
\tdefer app.Cleanup()
}
`,
  });

  const report = auditRepo(repo);
  assert.equal(report.findings.length, 0);
});

test("does not flag a single standalone migration test on empty t.TempDir()", (t) => {
  const repo = makeTempGoRepo(t, {
    "migrations_test.go": `package app_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func TestMigrationUp(t *testing.T) {
\tapp, _ := tests.NewTestApp(t.TempDir())
\tdefer app.Cleanup()
}
`,
  });

  const report = auditRepo(repo);
  assert.equal(report.findings.length, 0);
});

test("does not falsely flag single migration test containing nested t.Helper() assertion closure", (t) => {
  const repo = makeTempGoRepo(t, {
    "migrations/1795000400_catalog_refresh_test.go": `package migrations_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func TestCatalogRefresh(t *testing.T) {
\tapp, err := tests.NewTestApp(t.TempDir())
\tif err != nil {
\t\tt.Fatal(err)
\t}
\tdefer app.Cleanup()

\tcheckPreserved := func() {
\t\tt.Helper()
\t\tif app == nil {
\t\t\tt.Fatal("missing app")
\t\t}
\t}
\tcheckPreserved()
}
`,
  });

  const report = auditRepo(repo);
  const hits = report.findings.filter((f) => f.id === "untemplated-testapp-tempdir");
  assert.equal(hits.length, 0);
});

test("flags nested setup closure calling both t.Helper() and tests.NewTestApp(t.TempDir())", (t) => {
  const repo = makeTempGoRepo(t, {
    "nested_helper_test.go": `package app_test

import (
\t"testing"
\t"github.com/pocketbase/pocketbase/tests"
)

func TestSomething(t *testing.T) {
\tsetup := func(t *testing.T) *tests.TestApp {
\t\tt.Helper()
\t\tapp, _ := tests.NewTestApp(t.TempDir())
\t\treturn app
\t}
\t_ = setup(t)
}
`,
  });

  const report = auditRepo(repo);
  const hits = report.findings.filter((f) => f.id === "untemplated-testapp-tempdir");
  assert.equal(hits.length, 1);
  assert.match(hits[0].message, /setup\(\)/);
});

test("flags pocketbase-auth-outdated and pbauth-version-mismatch cleanly", (t) => {
  const outdatedWebRepo = makeTempRepo(t, {
    "go.mod": `module example.com/app

go 1.27.0

require (
\tgithub.com/fcakyon/pbauth v${TARGET_PBAUTH_VERSION}
\tgithub.com/pocketbase/pocketbase v0.40.6
)
`,
    "web/package.json": JSON.stringify({
      name: "app-web",
      dependencies: {
        pocketbase: "^0.26.0",
        "pocketbase-auth": "^0.4.0",
      },
    }),
  });

  const r1 = auditRepo(outdatedWebRepo);
  assert.equal(r1.findings.filter((f) => f.id === "pocketbase-auth-outdated").length, 1);
  assert.equal(r1.findings.filter((f) => f.id === "pbauth-version-mismatch").length, 1);
  assert.equal(r1.findings.find((f) => f.id === "pocketbase-auth-outdated").severity, "medium");

  const mismatchedHighRepo = makeTempRepo(t, {
    "go.mod": `module example.com/app

go 1.27.0

require (
\tgithub.com/fcakyon/pbauth v${TARGET_PBAUTH_VERSION}
\tgithub.com/pocketbase/pocketbase v0.40.6
)
`,
    "package.json": JSON.stringify({
      name: "app-web",
      dependencies: {
        pocketbase: "^0.26.0",
        "pocketbase-auth": "^99.0.0",
      },
    }),
  });

  const r2 = auditRepo(mismatchedHighRepo);
  assert.equal(r2.findings.filter((f) => f.id === "pocketbase-auth-outdated").length, 0);
  assert.equal(r2.findings.filter((f) => f.id === "pbauth-version-mismatch").length, 1);

  const alignedRepo = makeTempRepo(t, {
    "go.mod": `module example.com/app

go 1.27.0

require (
\tgithub.com/fcakyon/pbauth v${TARGET_PBAUTH_VERSION}
\tgithub.com/pocketbase/pocketbase v0.40.6
)
`,
    "web/package.json": JSON.stringify({
      name: "app-web",
      dependencies: {
        pocketbase: "^0.26.0",
        "pocketbase-auth": `^${TARGET_PBAUTH_VERSION}`,
      },
    }),
  });

  const r3 = auditRepo(alignedRepo);
  assert.equal(r3.findings.filter((f) => f.id === "pocketbase-auth-outdated").length, 0);
  assert.equal(r3.findings.filter((f) => f.id === "pbauth-version-mismatch").length, 0);
});

test("flags missing-register-migrations in consumer repos but skips when present or self-repo", (t) => {
  const missingRepo = makeTempGoRepo(t, {
    "main.go": `package main

import (
\t"github.com/fcakyon/pbauth"
\t"github.com/pocketbase/pocketbase"
)

func main() {
\tapp := pocketbase.New()
\tpbauth.Register(app, pbauth.Config{})
\t_ = app.Start()
}
`,
  });
  const missingReport = auditRepo(missingRepo);
  const migHits = missingReport.findings.filter((f) => f.id === "missing-register-migrations");
  assert.equal(migHits.length, 1);
  assert.equal(migHits[0].severity, "medium");
  assert.equal(migHits[0].category, "upgrade");
  assert.equal(migHits[0].file, "main.go");

  const wiredRepo = makeTempGoRepo(t, {
    "main.go": `package main

import (
\t"github.com/fcakyon/pbauth"
\t"github.com/pocketbase/pocketbase"
)

func main() {
\tpbauth.RegisterMigrations()
\tapp := pocketbase.New()
\tpbauth.Register(app, pbauth.Config{})
\t_ = app.Start()
}
`,
  });
  assert.equal(
    auditRepo(wiredRepo).findings.filter((f) => f.id === "missing-register-migrations").length,
    0,
  );

  const selfRepo = makeTempRepo(t, {
    "go.mod": `module github.com/fcakyon/pbauth

go 1.27.0
`,
    "example.go": `package pbauth

import "github.com/fcakyon/pbauth"

func setup(app any) {
\t// even if another package file mentions pbauth.Register(, self repo is skipped
\tpbauth.Register(nil, pbauth.Config{})
}
`,
  });
  assert.equal(
    auditRepo(selfRepo).findings.filter((f) => f.id === "missing-register-migrations").length,
    0,
  );
});

test("detects remembered-login-record-email in OAuth handlers without false positives on email/password auth", (t) => {
  const repo = makeTempGoRepo(t, {
    "main.go": `package main
import "github.com/fcakyon/pbauth"
func main() {
\tpbauth.RegisterMigrations()
\tpbauth.Register(nil, pbauth.Config{})
}
`,
    "web/src/auth.ts": `import { createPBAuthClient } from "pocketbase-auth";

export async function signInEmail(pb: any, email: string, password: string) {
  const auth = await pb.collection("users").authWithPassword(email, password);
  saveLastLogin("email", auth.record.email);
  lastLogin.save({ email: auth.record.email, method: "email" });
  cookies.set(LAST_LOGIN_COOKIE, auth.record.email, { path: "/" });
  return auth;
}

export async function finishOAuthExchange(pb: any, ticket: string, provider: string) {
  const auth = await pb.send("/api/auth/oauth/exchange", { method: "POST", body: { ticket } });
  if (auth.record?.email) {
    saveLastLogin(provider, auth.record.email);
  }
  return auth;
}

export async function handleOAuthCallback(res: Response, provider: string) {
  const { record, meta } = await res.json();
  lastLogin.save({
    email: record.email,
    method: provider,
  });
  cookies.set(LAST_LOGIN_COOKIE, record.email, { path: "/" });
  saveRememberedLogin({ email: record.email, provider });
}

export function alreadySafeOAuth(auth: any, provider: string) {
  const email = (typeof auth.meta?.email === "string" && auth.meta.email.trim()) || auth.record.email;
  saveLastLogin(provider, email);
  saveRememberedLogin({
    email: (typeof auth.meta?.email === "string" && auth.meta.email.trim()) || auth.record.email,
    provider,
  });
}
`,
  });

  const report = auditRepo(repo);
  const hits = report.findings.filter((f) => f.id === "remembered-login-record-email");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "high");
  assert.equal(hits[0].category, "ux");
  assert.equal(hits[0].file, "web/src/auth.ts");
  assert.deepEqual(hits[0].lines, [14, 21, 25, 26]);
});

test("fixRepo and --fix update go.mod, package.json, and remembered-login calls while preserving email auth", (t) => {
  const repo = makeTempRepo(t, {
    "go.mod": `module example.com/app

go 1.27.0

require (
\tgithub.com/fcakyon/pbauth v0.4.0
\tgithub.com/pocketbase/pocketbase v0.40.6
)
`,
    "main.go": `package main
import "github.com/fcakyon/pbauth"
func main() {
\tpbauth.RegisterMigrations()
\tpbauth.Register(nil, pbauth.Config{})
}
`,
    "web/package.json": JSON.stringify(
      {
        name: "example-web",
        dependencies: {
          pocketbase: "^0.26.0",
          "pocketbase-auth": "^0.4.0",
        },
      },
      null,
      2,
    ),
    "exact/package.json": JSON.stringify(
      {
        name: "exact-web",
        dependencies: {
          pocketbase: "0.26.0",
          "pocketbase-auth": "0.4.0",
        },
      },
      null,
      2,
    ),
    "web/src/oauth.ts": `import { createPBAuthClient } from "pocketbase-auth";

export async function signInEmail(pb: any, email: string, password: string) {
  const auth = await pb.collection("users").authWithPassword(email, password);
  saveLastLogin("email", auth.record.email);
  return auth;
}

export async function exchangeOAuth(pb: any, ticket: string, provider: string) {
  const auth = await pb.send("/api/auth/oauth/exchange", { method: "POST", body: { ticket } });
  saveLastLogin(provider, auth.record.email);
  return auth;
}

export async function callbackOAuth(res: Response, provider: string) {
  const { record, meta } = await res.json();
  lastLogin.save({ email: record.email, method: provider });
  cookies.set(LAST_LOGIN_COOKIE, record.email, { path: "/" });
  saveRememberedLogin({ email: record.email, provider });
}
`,
  });

  const fixedReport = fixRepo(repo);
  assert.ok(Array.isArray(fixedReport.fixed));
  assert.ok(Array.isArray(fixedReport.agentInstructions));
  assert.ok(fixedReport.fixed.some((f) => f.id === "pbauth-outdated" && f.file === "go.mod"));
  assert.ok(
    fixedReport.fixed.some((f) => f.id === "pocketbase-auth-outdated" && f.file === "web/package.json"),
  );
  assert.ok(
    fixedReport.fixed.some((f) => f.id === "pocketbase-auth-outdated" && f.file === "exact/package.json"),
  );
  assert.ok(
    fixedReport.fixed.some((f) => f.id === "remembered-login-record-email" && f.file === "web/src/oauth.ts"),
  );
  assert.ok(fixedReport.agentInstructions.some((line) => line.includes("go mod tidy")));
  assert.ok(fixedReport.agentInstructions.some((line) => line.includes("npm install")));

  assert.equal(fixedReport.findings.filter((f) => f.id === "pbauth-outdated").length, 0);
  assert.equal(fixedReport.findings.filter((f) => f.id === "pocketbase-auth-outdated").length, 0);
  assert.equal(fixedReport.findings.filter((f) => f.id === "pbauth-version-mismatch").length, 0);
  assert.equal(fixedReport.findings.filter((f) => f.id === "remembered-login-record-email").length, 0);

  const goMod = readFileSync(join(repo, "go.mod"), "utf8");
  assert.match(goMod, new RegExp(`github\\.com/fcakyon/pbauth v${TARGET_PBAUTH_VERSION.replaceAll(".", "\\.")}`));

  const caretPkg = JSON.parse(readFileSync(join(repo, "web/package.json"), "utf8"));
  assert.equal(caretPkg.dependencies["pocketbase-auth"], `^${TARGET_PBAUTH_VERSION}`);

  const exactPkg = JSON.parse(readFileSync(join(repo, "exact/package.json"), "utf8"));
  assert.equal(exactPkg.dependencies["pocketbase-auth"], TARGET_PBAUTH_VERSION);

  const oauthTs = readFileSync(join(repo, "web/src/oauth.ts"), "utf8");
  assert.match(oauthTs, /saveLastLogin\("email", auth\.record\.email\)/);
  assert.match(
    oauthTs,
    /saveLastLogin\(provider, \(typeof auth\.meta\?\.email === "string" && auth\.meta\.email\.trim\(\)\) \|\| auth\.record\.email\)/,
  );
  assert.match(
    oauthTs,
    /lastLogin\.save\(\{ email: \(typeof meta\?\.email === "string" && meta\.email\.trim\(\)\) \|\| record\.email, method: provider \}\)/,
  );
  assert.match(
    oauthTs,
    /cookies\.set\(LAST_LOGIN_COOKIE, \(typeof meta\?\.email === "string" && meta\.email\.trim\(\)\) \|\| record\.email, \{ path: "\/" \}\)/,
  );
  assert.match(
    oauthTs,
    /saveRememberedLogin\(\{ email: \(typeof meta\?\.email === "string" && meta\.email\.trim\(\)\) \|\| record\.email, provider \}\)/,
  );

  // Verify auditRepo(repo, { fix: true }) and CLI --fix --json work identically
  const cliRepo = makeTempRepo(t, {
    "go.mod": `module example.com/cli\ngo 1.27.0\nrequire github.com/fcakyon/pbauth v0.4.0\n`,
    "main.go": `package main\nimport "github.com/fcakyon/pbauth"\nfunc main() {\n\tpbauth.RegisterMigrations()\n\tpbauth.Register(nil, pbauth.Config{})\n}\n`,
    "package.json": JSON.stringify({ dependencies: { pocketbase: "^0.26.0", "pocketbase-auth": "^0.4.0" } }),
    "src/callback.ts": `import { createPBAuthClient } from "pocketbase-auth";\nexport function onOAuth(auth: any, client: ReturnType<typeof createPBAuthClient>) {\n  void client.readRememberedLogin();\n  saveLastLogin("google", auth.record.email);\n}\n`,
  });

  const auditFixed = auditRepo(cliRepo, { fix: true });
  assert.equal(auditFixed.fixed.length, 3);
  assert.equal(auditFixed.summary.high, 0);
  assert.equal(auditFixed.summary.medium, 0);

  const cliRepo2 = makeTempRepo(t, {
    "go.mod": `module example.com/cli2\ngo 1.27.0\nrequire github.com/fcakyon/pbauth v0.4.0\n`,
    "main.go": `package main\nimport "github.com/fcakyon/pbauth"\nfunc main() {\n\tpbauth.RegisterMigrations()\n\tpbauth.Register(nil, pbauth.Config{})\n}\n`,
    "package.json": JSON.stringify({ dependencies: { pocketbase: "^0.26.0", "pocketbase-auth": "^0.4.0" } }),
    "src/callback.ts": `import { createPBAuthClient } from "pocketbase-auth";\nexport function onOAuth(auth: any, client: ReturnType<typeof createPBAuthClient>) {\n  void client.readRememberedLogin();\n  saveLastLogin("google", auth.record.email);\n}\n`,
  });

  const cliOut = execFileSync(process.execPath, [AUDIT_SCRIPT_PATH, cliRepo2, "--fix", "--json"], {
    encoding: "utf8",
  });
  const parsed = JSON.parse(cliOut);
  assert.equal(parsed.summary.high, 0);
  assert.equal(parsed.summary.medium, 0);
  assert.equal(parsed.fixed.length, 3);
  assert.ok(parsed.agentInstructions.length >= 2);
});

test("fixRepo handles destructured { record }, operator precedence, TS object return types, and non-oauth window.open", (t) => {
  const repo = makeTempRepo(t, {
    "go.mod": `module example.com/edgecases\n\ngo 1.27.0\n\nrequire (\n\tgithub.com/fcakyon/pbauth v0.7.0\n\tgithub.com/pocketbase/pocketbase v0.40.6\n)\n`,
    "main.go": `package main\n\nimport (\n\t"github.com/fcakyon/pbauth"\n\t"github.com/pocketbase/pocketbase"\n)\n\nfunc main() {\n\tpbauth.RegisterMigrations()\n\tapp := pocketbase.New()\n\tpbauth.Register(app, pbauth.Config{})\n}\n`,
    "web/package.json": JSON.stringify(
      {
        name: "edge-web",
        dependencies: {
          pocketbase: "^0.26.0",
          "pocketbase-auth": `^${TARGET_PBAUTH_VERSION}`,
        },
      },
      null,
      2,
    ),
    "web/src/auth.tsx": `import { createPBAuthClient } from "pocketbase-auth";

export function useStandardClient(pb: any) {
  return createPBAuthClient(pb);
}

export async function completeLogin(pb: any, code: string, verifier: string): Promise<{ to: string; error?: string }> {
  const { record } = await pb.collection("users").authWithOAuth2Code("google", code, verifier, "/oauth");
  lastLogin.save({ email: record.email, method: "google" });
  return { to: "/" };
}

export async function signInEmail(pb: any, email: string, password: string): Promise<{ ok: boolean }> {
  const { record } = await pb.collection("users").authWithPassword(email, password);
  lastLogin.save({ email: record.email, method: "email" });
  return { ok: true };
}

export function rememberWithFallback(hint: string | null, auth: any) {
  saveLastLogin("google", hint ?? auth.record.email);
}

export function openCanvaImport(url: string) {
  window.open(url, "_blank", "popup,width=520,height=720");
}
`,
  });

  const before = auditRepo(repo);
  assert.equal(before.findings.filter((f) => f.id === "window-open-oauth").length, 0);
  assert.equal(before.findings.filter((f) => f.id === "missing-remembered-login").length, 0);
  const recHits = before.findings.find((f) => f.id === "remembered-login-record-email");
  assert.ok(recHits);
  assert.deepEqual(recHits.lines, [9, 20]);

  const fixed = fixRepo(repo);
  assert.equal(fixed.findings.filter((f) => f.id === "remembered-login-record-email").length, 0);

  // Never downgrade newer go.mod version (v0.7.0 > TARGET_PBAUTH_VERSION)
  const goModAfter = readFileSync(join(repo, "go.mod"), "utf8");
  assert.match(goModAfter, /github\.com\/fcakyon\/pbauth v0\.7\.0/);

  const authTsx = readFileSync(join(repo, "web/src/auth.tsx"), "utf8");
  assert.match(authTsx, /const \{ record, meta \} = await pb\.collection\("users"\)\.authWithOAuth2Code/);
  assert.match(authTsx, /lastLogin\.save\(\{ email: \(typeof meta\?\.email === "string" && meta\.email\.trim\(\)\) \|\| record\.email, method: "google" \}\)/);
  assert.match(authTsx, /saveLastLogin\("google", hint \?\? \(\(typeof auth\.meta\?\.email === "string" && auth\.meta\.email\.trim\(\)\) \|\| auth\.record\.email\)\)/);
  // Password helper in same file stays untouched despite `): Promise<{ ok: boolean }> {` return type
  assert.match(authTsx, /lastLogin\.save\(\{ email: record\.email, method: "email" \}\)/);
});
