import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { auditRepo } from "./audit-repo.mjs";

function makeTempGoRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), "pbauth-audit-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(
    join(dir, "go.mod"),
    `module example.com/app

go 1.27.0

require (
\tgithub.com/fcakyon/pbauth v0.3.0
\tgithub.com/pocketbase/pocketbase v0.40.6
)
`,
  );
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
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

test("reports stock mail links and copy in app code without counting test fixtures", (t) => {
  const repo = makeTempGoRepo(t, {
    "mail.go": 'package app\nconst link = "{APP_URL}/_/#/auth/confirm-password-reset/{TOKEN}"',
    "mail_test.go": 'const want = "/_/#/auth/confirm-verification/{TOKEN}"',
    "mail.html": "Thanks,<br>{APP_NAME} team",
    "mail.json": '{"url":"/_/#/auth/confirm-email-change/{TOKEN}"}',
    "login.ts": 'const link = "/?verify={TOKEN}"',
  });
  const hits = auditRepo(repo).findings.filter((f) => f.id === "stock-pocketbase-template");
  assert.deepEqual(hits.map((f) => [f.file, f.lines]).sort(), [["mail.go", [2]], ["mail.html", [1]], ["mail.json", [1]]]);
});
