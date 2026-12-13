#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkOAuth } from "./check-oauth.mjs";

const SKIP_DIRS = new Set([
  ".git",
  ".claude",
  ".worktrees",
  ".t3",
  "node_modules",
  "dist",
  "dist-demo",
  "build",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".venv",
  "venv",
  "coverage",
  "vendor",
  "__pycache__",
  "tmp",
  "artifacts",
  "analysis",
]);

const TEMPLATE_EXTS = new Set([".html", ".gohtml", ".tmpl", ".tpl", ".json"]);
const CODE_EXTS = new Set([
  ".go",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".svelte",
  ".vue",
]);

const BLOATED_AUTH_DEPS = [
  { pkg: "@supabase/supabase-js", label: "Supabase JS SDK", ram: "~1.5-3 GB idle self-hosted stack" },
  { pkg: "better-auth", label: "Better Auth", ram: "~130-300 MiB Node + Postgres stack" },
  { pkg: "next-auth", label: "NextAuth / Auth.js", ram: "Node server session runtime" },
  { pkg: "@auth/core", label: "Auth.js Core", ram: "Node server session runtime" },
  { pkg: "@clerk/", label: "Clerk hosted auth SDK", ram: "Third-party lock-in" },
  { pkg: "@auth0/", label: "Auth0 SDK", ram: "Third-party lock-in" },
  { pkg: "keycloak", label: "Keycloak client", ram: "~512 MiB-1.5 GB JVM stack" },
];

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkFiles(join(dir, entry.name), out);
      continue;
    }
    if (!entry.isFile()) continue;
    const ext = extname(entry.name);
    if (
      CODE_EXTS.has(ext) ||
      (TEMPLATE_EXTS.has(ext) && !entry.name.endsWith("-lock.json")) ||
      entry.name === "go.mod" ||
      entry.name === "package.json"
    ) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

function lineHits(text, pattern) {
  const hits = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (pattern.test(lines[i])) hits.push(i + 1);
  }
  return hits;
}

function parseSemverTuple(raw) {
  const m = String(raw || "").match(/v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function versionLessThan(raw, wantTuple) {
  const got = parseSemverTuple(raw);
  if (!got) return false;
  for (let i = 0; i < 3; i++) {
    if (got[i] < wantTuple[i]) return true;
    if (got[i] > wantTuple[i]) return false;
  }
  return false;
}

function stripGoLineComment(line) {
  let quote = "";
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === "`") {
      if (ch === "`") quote = "";
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "/" && line[i + 1] === "/") {
      return line.slice(0, i);
    }
  }
  return line;
}

function extractNewTestAppArgs(codeLine) {
  const args = [];
  const pattern = /\btests\.NewTestApp\s*\(/g;
  let match;
  while ((match = pattern.exec(codeLine)) !== null) {
    let i = match.index + match[0].length;
    let depth = 1;
    let quote = "";
    let escaped = false;
    const start = i;
    for (; i < codeLine.length && depth > 0; i++) {
      const ch = codeLine[i];
      if (quote === "`") {
        if (ch === "`") quote = "";
        continue;
      }
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === quote) {
          quote = "";
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
      }
    }
    if (depth === 0) {
      args.push(codeLine.slice(start, i - 1).trim());
      pattern.lastIndex = i;
    }
  }
  return args;
}

function makeUntemplatedTestAppFinding(file, lines, where) {
  return {
    id: "untemplated-testapp-tempdir",
    severity: "info",
    category: "testing",
    file,
    lines,
    message: `Go tests call tests.NewTestApp(t.TempDir()) ${where} without a pre-migrated templateDir, replaying all PocketBase and app migrations on every test.`,
    fix: "Build one pre-migrated templateDir via sync.Once (Bootstrap, RunAllMigrations, PRAGMA wal_checkpoint(TRUNCATE) on DB() and AuxDB(), ClearBootstrap, remove in TestMain) and pass templateDir to tests.NewTestApp(templateDir) per test; see skills/pbauth/references/integration.md.",
  };
}

function auditGoTestAppTempDir(testGo) {
  if (!testGo.length) return [];

  const byPackage = new Map();
  for (const f of testGo) {
    const pkgDir = dirname(f.rel);
    if (!byPackage.has(pkgDir)) byPackage.set(pkgDir, []);
    byPackage.get(pkgDir).push(f);
  }

  const findings = [];
  const allHits = [];
  let anyPackageHasTemplate = false;

  for (const [, pkgFiles] of byPackage) {
    const hits = [];
    let hasNonTempDirCall = false;

    for (const f of pkgFiles) {
      const lines = f.text.split("\n");
      let currentFunc = null;
      for (let i = 0; i < lines.length; i++) {
        const codeLine = stripGoLineComment(lines[i]);
        const funcMatch = codeLine.match(/^func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*\(/);
        if (funcMatch) {
          const name = funcMatch[1];
          currentFunc = {
            name,
            isTestEntry: /^(Test|Benchmark|Fuzz|Example)[A-Z0-9_]/.test(name) || name === "TestMain",
            hasHelperCall: false,
            tempDirVars: new Set(),
          };
        } else if (/^(?:type|const|var)\b/.test(codeLine)) {
          currentFunc = null;
        }

        if (currentFunc) {
          if (/\b\w+\.Helper\s*\(\s*\)/.test(codeLine)) {
            currentFunc.hasHelperCall = true;
          }
          const varMatch = codeLine.match(/\b([A-Za-z_]\w*)\s*:?=\s*\w+\.TempDir\s*\(\s*\)/);
          if (varMatch) {
            currentFunc.tempDirVars.add(varMatch[1]);
          }
        }

        for (const arg of extractNewTestAppArgs(codeLine)) {
          const isTempDirCall =
            /^\w+\.TempDir\s*\(\s*\)$/.test(arg) ||
            Boolean(currentFunc && currentFunc.tempDirVars.has(arg));
          if (isTempDirCall) {
            hits.push({ file: f.rel, line: i + 1, funcRef: currentFunc });
          } else if (arg !== "") {
            hasNonTempDirCall = true;
          }
        }
      }
    }

    const hasTemplateSync = pkgFiles.some((f) =>
      /\bsync\.Once\b|\bClearBootstrap\s*\(|\bwal_checkpoint\b|\bTempDirClone\b/.test(f.text),
    );
    const hasTemplatePattern = hasNonTempDirCall && hasTemplateSync;
    if (hasTemplatePattern) {
      anyPackageHasTemplate = true;
    }

    for (const hit of hits) {
      hit.inHelper = Boolean(hit.funcRef && (!hit.funcRef.isTestEntry || hit.funcRef.hasHelperCall));
      allHits.push(hit);
    }

    if (!hasTemplatePattern && (hits.length >= 3 || hits.some((h) => h.inHelper))) {
      const helperHit = hits.find((h) => h.inHelper);
      const targetFile = (helperHit || hits[0]).file;
      const linesInFile = hits.filter((h) => h.file === targetFile).map((h) => h.line);
      const where = helperHit
        ? `inside test helper ${helperHit.funcRef.name}()`
        : `${hits.length} times in package tests`;
      findings.push(makeUntemplatedTestAppFinding(targetFile, linesInFile, where));
    }
  }

  if (!findings.length && !anyPackageHasTemplate && allHits.length >= 3) {
    const targetFile = allHits[0].file;
    findings.push(
      makeUntemplatedTestAppFinding(
        targetFile,
        allHits.filter((h) => h.file === targetFile).map((h) => h.line),
        `${allHits.length} times across the repository`,
      ),
    );
  }

  return findings;
}

/**
 * Audit a repository statically for auth UX, cookie/cache, provider security, and stack efficiency
 * gaps compared against github.com/fcakyon/pbauth + PocketBase v0.40.6 best practices.
 */
export function auditRepo(targetDir) {
  const root = resolve(targetDir || ".");
  const files = walkFiles(root);
  const findings = [];

  const goModFiles = [];
  const packageJsonFiles = [];
  const goCode = [];
  const webCode = [];
  const templates = [];

  for (const file of files) {
    const rel = relative(root, file);
    if (rel.includes("mockidp/") || rel.startsWith("skills/")) continue;
    const text = readFileSync(file, "utf8");
    const ext = extname(file);
    if (file.endsWith("/go.mod") || rel === "go.mod") {
      goModFiles.push({ rel, text });
    } else if (file.endsWith("/package.json") || rel === "package.json") {
      packageJsonFiles.push({ rel, text });
    } else if (ext === ".go") {
      goCode.push({ rel, text });
    } else if (TEMPLATE_EXTS.has(ext)) {
      templates.push({ rel, text });
    } else {
      webCode.push({ rel, text });
    }
  }

  const testGo = goCode.filter((f) => f.rel.endsWith("_test.go"));
  const nonTestGo = goCode.filter((f) => !f.rel.endsWith("_test.go"));
  const nonTestWeb = webCode.filter(
    (f) => !/\.(test|spec)\.[jt]sx?$/.test(f.rel) && !f.rel.includes("__tests__"),
  );

  const hasGoPBAuthImport = nonTestGo.some((f) => f.text.includes("github.com/fcakyon/pbauth")) ||
    goModFiles.some((f) => f.text.includes("github.com/fcakyon/pbauth") || f.text.includes("module github.com/fcakyon/pbauth"));
  const usesPocketBaseGo = goModFiles.some((f) => f.text.includes("github.com/pocketbase/pocketbase"));
  const usesPocketBaseJS = packageJsonFiles.some((f) => f.text.includes('"pocketbase"'));

  // 1. Go / PocketBase version & integration checks
  for (const mod of goModFiles) {
    const m = mod.text.match(/github\.com\/pocketbase\/pocketbase\s+(v[\d.]+)/);
    if (m && versionLessThan(m[1], [0, 40, 6])) {
      findings.push({
        id: "pocketbase-outdated",
        severity: "medium",
        category: "runtime",
        file: mod.rel,
        message: `PocketBase ${m[1]} predates v0.40.6 (native Store.Keys, COOP default, backup lock removal, SQLite defensive mode, Security fixes).`,
        fix: "go get github.com/pocketbase/pocketbase@v0.40.6 && go mod tidy",
      });
    }
    const pba = mod.text.match(/github\.com\/fcakyon\/pbauth\s+(v[\d.]+)/);
    if (pba && versionLessThan(pba[1], [0, 1, 2])) {
      findings.push({
        id: "pbauth-outdated",
        severity: "medium",
        category: "upgrade",
        file: mod.rel,
        message: `pbauth ${pba[1]} predates v0.1.2 (callback-scoped state cookie, cache directives, HF jwksURL, Apple cancel/Hide My Email linking fix, unverified pre-seeded login fix).`,
        fix: "go get github.com/fcakyon/pbauth@v0.1.2 && go mod tidy",
      });
    }
  }

  if (usesPocketBaseGo && !hasGoPBAuthImport) {
    findings.push({
      id: "pbauth-not-wired-go",
      severity: "high",
      category: "upgrade",
      file: goModFiles[0]?.rel || "go.mod",
      message: "PocketBase Go backend does not import github.com/fcakyon/pbauth for same-tab PKCE OAuth, remembered login, nOAuth protection, and multi-account linking.",
      fix: "go get github.com/fcakyon/pbauth@v0.1.2 and call pbauth.RegisterMigrations() + pbauth.Register(app, cfg).",
    });
  }

  for (const f of [...nonTestGo, ...nonTestWeb, ...templates]) {
    const lines = lineHits(
      f.text,
      /\/_\/#\/auth\/confirm-(?:verification|password-reset|email-change)\b|Thanks,\s*<br\s*\/?>(?:\s|\\n)*\{APP_NAME\} team|We noticed a login to your \{APP_NAME\} account from a new location/,
    );
    if (lines.length) {
      findings.push({
        id: "stock-pocketbase-template",
        severity: "medium",
        category: "ux",
        file: f.rel,
        lines,
        message: "This source contains a stock PocketBase email or dashboard link. Check the rendered message for each enabled flow.",
        fix: "Use pbauth.Register for mail hooks or customize the template and point links at a route your app serves.",
      });
    }
  }

  // 2. Frontend UX & popup vs same-tab redirect checks
  for (const f of nonTestWeb) {
    const popupHits = lineHits(f.text, /\bauthWithOAuth2\s*\(/);
    const isFallback = /flow\s*===\s*["']popup["']/.test(f.text);
    if (popupHits.length && !isFallback) {
      findings.push({
        id: "popup-oauth-used",
        severity: "high",
        category: "ux",
        file: f.rel,
        lines: popupHits,
        message: "Frontend triggers PocketBase authWithOAuth2() popup directly, which trips mobile/Safari/PWA popup blockers.",
        fix: "Migrate to pbauth createPBAuthClient(pb) default same-tab redirect flow (<AuthCard /> / signInWithProvider).",
      });
    }
    if (/\bwindow\.open\([^)]*(oauth|auth|popup)/i.test(f.text) && !isFallback) {
      findings.push({
        id: "window-open-oauth",
        severity: "medium",
        category: "ux",
        file: f.rel,
        lines: lineHits(f.text, /\bwindow\.open\(/),
        message: "Manual window.open OAuth flow loses same-tab continuity and mobile browser reliability.",
        fix: "Use pbauth GET /api/auth/oauth/{provider}/start same-tab redirect + POST /api/auth/oauth/exchange.",
      });
    }
  }

  if ((usesPocketBaseJS || hasGoPBAuthImport) && nonTestWeb.length > 0) {
    const hasRemembered = nonTestWeb.some((f) => /readRemembered|lastLogin|login_hint|_last_login/.test(f.text));
    const hasSelectAccount = nonTestWeb.some((f) => /select_account|createPBAuthClient|AuthCard/.test(f.text));
    if (!hasRemembered) {
      findings.push({
        id: "missing-remembered-login",
        severity: "medium",
        category: "ux",
        file: nonTestWeb[0].rel,
        message: "No remembered 1-click last login + login_hint flow detected in web source.",
        fix: "Use pbauth <AuthCard /> or readRememberedLogin() + start(..., { emailHint }) to offer 1-click re-login.",
      });
    }
    if (!hasSelectAccount) {
      findings.push({
        id: "missing-prompt-select-account",
        severity: "info",
        category: "ux",
        file: nonTestWeb[0].rel,
        message: "No prompt=select_account support detected on generic social buttons.",
        fix: "Use createPBAuthClient default same-tab start or forward prompt=select_account when not using remembered login_hint.",
      });
    }
  }

  // 3. Cookie & Cache efficiency checks in Go handlers
  for (const f of nonTestGo) {
    if (/Cookie\s*\{/.test(f.text) && /oauth|state/i.test(f.text)) {
      if (/Path:\s*"\/"/.test(f.text) && !/oauthStateCookiePath\s*=\s*"\/api\/oauth2-redirect"/.test(f.text)) {
        findings.push({
          id: "broad-oauth-cookie-path",
          severity: "medium",
          category: "cookie-cache",
          file: f.rel,
          lines: lineHits(f.text, /Path:\s*"\/"/),
          message: "OAuth state cookie uses Path: \"/\" and gets attached to unrelated static asset and API requests.",
          fix: "Scope transient OAuth transaction cookies to Path: \"/api/oauth2-redirect\" (or the exact callback path).",
        });
      }
      if (/HttpOnly:\s*false/.test(f.text) || !/SameSite:/.test(f.text)) {
        findings.push({
          id: "weak-oauth-cookie-flags",
          severity: "high",
          category: "security",
          file: f.rel,
          lines: lineHits(f.text, /Cookie\s*\{/),
          message: "OAuth state cookie missing explicit HttpOnly or SameSite=Lax flags.",
          fix: "Set HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: isHTTPSRequest(r).",
        });
      }
    }

    if (/RegisterAuth|OnRecordAuthWithOAuth2Request|ProviderMicrosoft|auth\.NameMicrosoft/.test(f.text)) {
      if (
        /NameMicrosoft|\"microsoft\"/.test(f.text) &&
        !/any_verified/.test(f.text) &&
        !hasGoPBAuthImport
      ) {
        findings.push({
          id: "microsoft-noauth-missing",
          severity: "high",
          category: "security",
          file: f.rel,
          message: "Microsoft provider configuration omits idTokenEmailClaim: \"any_verified\" (nOAuth pre-hijacking defense).",
          fix: "Let pbauth.ProvidersFromEnv() configure Microsoft or set Extra[\"idTokenEmailClaim\"] = \"any_verified\".",
        });
      }
    }

    if (/\/methods/.test(f.text) && !/max-age=|stale-while-revalidate|Cache-Control/.test(f.text) && !hasGoPBAuthImport) {
      findings.push({
        id: "uncached-methods-endpoint",
        severity: "info",
        category: "cookie-cache",
        file: f.rel,
        lines: lineHits(f.text, /\/methods/),
        message: "Public auth capability endpoint lacks short Cache-Control / stale-while-revalidate headers.",
        fix: "Emit Cache-Control: public, max-age=60, stale-while-revalidate=300 on read-only auth-methods responses.",
      });
    }
  }

  // 4. Heavy auth stack detection
  for (const pkg of packageJsonFiles) {
    for (const dep of BLOATED_AUTH_DEPS) {
      if (pkg.text.includes(`"${dep.pkg}`) || pkg.text.includes(dep.pkg)) {
        findings.push({
          id: "heavy-auth-dependency",
          severity: "info",
          category: "footprint",
          file: pkg.rel,
          message: `Found ${dep.label} (${dep.ram}) instead of single-binary ~37 MiB PocketBase + pbauth.`,
          fix: "Consider consolidating auth + SQLite into PocketBase v0.40.6 + github.com/fcakyon/pbauth@v0.1.2.",
        });
      }
    }
  }

  // 5. Go test template cloning efficiency check
  findings.push(...auditGoTestAppTempDir(testGo));

  const summary = {
    high: findings.filter((f) => f.severity === "high").length,
    medium: findings.filter((f) => f.severity === "medium").length,
    info: findings.filter((f) => f.severity === "info").length,
    total: findings.length,
  };

  return {
    root,
    scannedFiles: files.length,
    usesPbauth: hasGoPBAuthImport,
    usesPocketBaseGo,
    usesPocketBaseJS,
    summary,
    findings,
  };
}

if (process.argv[1] && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        url: { type: "string" },
        start: { type: "string" },
        callback: { type: "string" },
        json: { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) {
      console.log(
        "Usage: node skills/pbauth/scripts/audit-repo.mjs [repo-dir] [--url http://127.0.0.1:8090] [--json] [--strict]",
      );
      process.exit(0);
    }

    const staticAudit = auditRepo(positionals[0] || ".");
    let liveProbes = null;
    if (values.url || (values.start && values.callback)) {
      const origin = values.url ? new URL(values.url).origin : undefined;
      liveProbes = await checkOAuth({
        start: values.start || `${origin}/api/auth/oauth/google/start`,
        callback: values.callback || `${origin}/api/oauth2-redirect`,
        origin,
      });
    }

    const report = liveProbes ? { ...staticAudit, liveProbes } : staticAudit;
    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(
        `pbauth repo audit: ${report.root} (${report.scannedFiles} files) — high=${report.summary.high} medium=${report.summary.medium} info=${report.summary.info}`,
      );
      for (const f of report.findings) {
        const loc = f.lines?.length ? `${f.file}:${f.lines[0]}` : f.file;
        console.log(`  [${f.severity.toUpperCase()}] ${f.id} (${loc}): ${f.message}`);
        console.log(`    fix: ${f.fix}`);
      }
      if (liveProbes) {
        for (const p of liveProbes.probes) {
          console.log(`  [LIVE ${p.ok ? "PASS" : "FAIL"}] ${p.id}`);
          for (const prob of p.problems) console.log(`    - ${prob}`);
        }
      }
      if (!report.findings.length && (!liveProbes || liveProbes.ok)) {
        console.log("  PASS: matches PocketBase v0.40.6 + pbauth v0.1.2 best practices.");
      }
    }

    const failedLive = liveProbes && !liveProbes.ok;
    const failedStrict = values.strict && (report.summary.high > 0 || report.summary.medium > 0);
    process.exitCode = report.summary.high > 0 || failedLive || failedStrict ? 1 : 0;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
