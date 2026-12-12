#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkOAuth } from "./check-oauth.mjs";

const WEB_PACKAGE_JSON_PATH = fileURLToPath(new URL("../../../web/package.json", import.meta.url));
export const TARGET_PBAUTH_VERSION = String(
  JSON.parse(readFileSync(WEB_PACKAGE_JSON_PATH, "utf8")).version || "",
).trim();
const TARGET_PBAUTH_TUPLE = parseSemverTuple(TARGET_PBAUTH_VERSION);
if (!TARGET_PBAUTH_TUPLE) {
  throw new Error(`Invalid target pbauth version in ${WEB_PACKAGE_JSON_PATH}: ${TARGET_PBAUTH_VERSION}`);
}

const SKIP_DIRS = new Set([
  ".git",
  ".agents",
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

function sameSemverTuple(a, b) {
  return Boolean(a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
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

function scanGoStructuralLine(line, state) {
  let out = "";
  let quote = state.inRawString ? "`" : "";
  let escaped = false;
  let openBraces = 0;
  let closeBraces = 0;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (state.inBlockComment) {
      if (ch === "*" && line[i + 1] === "/") {
        state.inBlockComment = false;
        i++;
      }
      out += " ";
      continue;
    }
    if (quote === "`") {
      if (ch === "`") {
        quote = "";
        state.inRawString = false;
      }
      out += " ";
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
      out += " ";
      continue;
    }
    if (ch === "/" && line[i + 1] === "/") {
      break;
    }
    if (ch === "/" && line[i + 1] === "*") {
      state.inBlockComment = true;
      i++;
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      if (ch === "`") state.inRawString = true;
      out += " ";
      continue;
    }
    if (ch === "{") openBraces++;
    else if (ch === "}") closeBraces++;
    out += ch;
  }

  return { structural: out, openBraces, closeBraces };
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
      const scanState = { inBlockComment: false, inRawString: false };
      let braceDepth = 0;
      let scopeStack = [];

      for (let i = 0; i < lines.length; i++) {
        const codeLine = stripGoLineComment(lines[i]);
        const { structural, openBraces, closeBraces } = scanGoStructuralLine(lines[i], scanState);

        if (braceDepth === 0) {
          const funcMatch = structural.match(/^func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*\(/);
          if (funcMatch) {
            const name = funcMatch[1];
            scopeStack = [
              {
                name,
                isTestEntry: /^(Test|Benchmark|Fuzz|Example)[A-Z0-9_]/.test(name) || name === "TestMain",
                hasHelperCall: false,
                tempDirVars: new Set(),
                entryDepth: 0,
              },
            ];
          } else if (/^(?:type|const|var)\b/.test(structural)) {
            scopeStack = [];
          }
        } else if (scopeStack.length > 0 && openBraces > closeBraces && /\bfunc\s*\(/.test(structural)) {
          const parent = scopeStack[scopeStack.length - 1];
          const assignedMatch = structural.match(/\b([A-Za-z_]\w*)\s*:?=\s*func\s*\(/);
          scopeStack.push({
            name: assignedMatch ? assignedMatch[1] : parent.name,
            isTestEntry: parent.isTestEntry,
            hasHelperCall: false,
            tempDirVars: new Set(),
            entryDepth: braceDepth,
          });
        }

        const currentScope = scopeStack[scopeStack.length - 1] || null;
        const isOneLineClosure =
          braceDepth >= 1 && openBraces > 0 && openBraces === closeBraces && /\bfunc\s*\(/.test(structural);
        if (currentScope) {
          if (!isOneLineClosure && /\b\w+\.Helper\s*\(\s*\)/.test(structural)) {
            currentScope.hasHelperCall = true;
          }
          const varMatch = codeLine.match(/\b([A-Za-z_]\w*)\s*:?=\s*\w+\.TempDir\s*\(\s*\)/);
          if (varMatch) {
            currentScope.tempDirVars.add(varMatch[1]);
          }
        }

        for (const arg of extractNewTestAppArgs(codeLine)) {
          const isTempDirCall =
            /^\w+\.TempDir\s*\(\s*\)$/.test(arg) ||
            scopeStack.some((scope) => scope.tempDirVars.has(arg));
          if (isTempDirCall) {
            hits.push({ file: f.rel, line: i + 1, funcRef: currentScope });
          } else if (arg !== "") {
            hasNonTempDirCall = true;
          }
        }

        braceDepth = Math.max(0, braceDepth + openBraces - closeBraces);
        while (scopeStack.length > 0 && braceDepth <= scopeStack[scopeStack.length - 1].entryDepth) {
          scopeStack.pop();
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

const WEB_REMEMBERED_EXTS = new Set([".ts", ".tsx", ".js", ".jsx"]);
const OAUTH_PROVIDER_LITERALS =
  /["'](?:google|microsoft|github|apple|huggingface|chatgpt|oidc|oidc2)["']/;
const PASSWORD_AUTH_CTX_RE =
  /\bauthWithPassword\s*\(|\bauthWithOTP\s*\(|\/otp\/(?:verify|reset)\/confirm\b|\bconfirm(?:EmailVerification|PasswordReset)OTP\b/;
const OAUTH_CTX_RE =
  /oauth|authWithOAuth2|completeRedirect|pbauth_ticket|signInWithProvider/i;
const META_EMAIL_CHECK_RE =
  /\b(?:[A-Za-z_$][\w$]*\s*(?:\?\.)?\.\s*)?meta\s*(?:\?\.|\.)\s*email\b|\b(?:[A-Za-z_$][\w$]*\s*(?:\?\.)?\.\s*)?meta\s*\[\s*["']email["']\s*\]/;
const EXPLICIT_EMAIL_PROVIDER_RE =
  /(?:^|[(,:]\s*)["'](?:email|password)["']\s*(?=[,)}])/;

function buildMaskedWebText(text) {
  const chars = text.split("");
  const bracePairs = [];
  const braceStack = [];
  let inLineComment = false;
  let inBlockComment = false;
  let quote = "";
  let inRegex = false;
  let inRegexClass = false;
  let escaped = false;
  const tplBraceStack = [];

  const prevNonSpace = (idx) => {
    for (let j = idx - 1; j >= 0; j--) {
      if (!/\s/.test(chars[j])) return { ch: chars[j], idx: j };
    }
    return { ch: "", idx: -1 };
  };

  const canStartRegex = (idx) => {
    const prev = prevNonSpace(idx);
    if (!prev.ch) return true;
    if ("(=,:!&|?{};[~+-*%^<".includes(prev.ch)) return true;
    if (prev.ch === ")") return false;
    const wordMatch = text.slice(Math.max(0, prev.idx - 10), prev.idx + 1).match(/\b(return|throw|case|typeof|void|delete|in|of|else|await|yield)$/);
    return Boolean(wordMatch);
  };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const next = chars[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
      } else {
        chars[i] = " ";
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        chars[i] = " ";
        chars[i + 1] = " ";
        inBlockComment = false;
        i++;
      } else if (ch !== "\n") {
        chars[i] = " ";
      }
      continue;
    }

    if (inRegex) {
      if (escaped) {
        escaped = false;
        if (ch !== "\n") chars[i] = " ";
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        chars[i] = " ";
        continue;
      }
      if (ch === "[") {
        inRegexClass = true;
        chars[i] = " ";
        continue;
      }
      if (ch === "]" && inRegexClass) {
        inRegexClass = false;
        chars[i] = " ";
        continue;
      }
      if (ch === "/" && !inRegexClass) {
        inRegex = false;
        continue;
      }
      if (ch === "\n") {
        inRegex = false;
        inRegexClass = false;
        continue;
      }
      chars[i] = " ";
      continue;
    }

    if (quote === "'" || quote === '"') {
      if (escaped) {
        escaped = false;
        if (ch !== "\n") chars[i] = " ";
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        chars[i] = " ";
        continue;
      }
      if (ch === quote) {
        quote = "";
        continue;
      }
      if (ch !== "\n") chars[i] = " ";
      continue;
    }

    if (quote === "`") {
      if (escaped) {
        escaped = false;
        if (ch !== "\n") chars[i] = " ";
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        chars[i] = " ";
        continue;
      }
      if (ch === "$" && next === "{") {
        tplBraceStack.push(braceStack.length);
        quote = "";
        i++;
        continue;
      }
      if (ch === "`") {
        quote = "";
        continue;
      }
      if (ch !== "\n") chars[i] = " ";
      continue;
    }

    if (ch === "/" && next === "/") {
      chars[i] = " ";
      chars[i + 1] = " ";
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "/" && canStartRegex(i)) {
      inRegex = true;
      inRegexClass = false;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      braceStack.push(i);
    } else if (ch === "}") {
      if (tplBraceStack.length > 0 && braceStack.length === tplBraceStack[tplBraceStack.length - 1]) {
        tplBraceStack.pop();
        quote = "`";
        continue;
      }
      const openIdx = braceStack.pop();
      if (openIdx !== undefined) {
        bracePairs.push({ open: openIdx, close: i });
      }
    }
  }

  return { masked: chars.join(""), bracePairs };
}

function findBalancedParenEnd(masked, openParenIdx) {
  let depth = 0;
  for (let i = openParenIdx; i < masked.length; i++) {
    if (masked[i] === "(") depth++;
    else if (masked[i] === ")") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function findMatchingOpenParen(masked, closeParenIdx) {
  let depth = 0;
  for (let i = closeParenIdx; i >= 0; i--) {
    if (masked[i] === ")") depth++;
    else if (masked[i] === "(") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function lineNumberAt(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i++) {
    if (text[i] === "\n") line++;
  }
  return line;
}

function isFunctionOpenBrace(masked, openBraceIdx) {
  const lookback = masked.slice(Math.max(0, openBraceIdx - 200), openBraceIdx);
  if (/=>\s*$/.test(lookback)) return true;

  const trimmed = lookback.trimEnd();
  // Strip optional TypeScript return type annotation after ')' before '{' (including object/generic return types)
  let checkIdx = openBraceIdx - (lookback.length - trimmed.length) - 1;
  if (checkIdx >= 0 && masked[checkIdx] !== ")") {
    let parenSearch = checkIdx;
    let braceDepth = 0;
    let bracketDepth = 0;
    let angleDepth = 0;
    while (parenSearch >= 0) {
      const ch = masked[parenSearch];
      if (ch === "}") braceDepth++;
      else if (ch === "{") {
        if (braceDepth === 0 && bracketDepth === 0 && angleDepth === 0) {
          parenSearch = -1;
          break;
        }
        braceDepth = Math.max(0, braceDepth - 1);
      } else if (ch === "]") bracketDepth++;
      else if (ch === "[") bracketDepth = Math.max(0, bracketDepth - 1);
      else if (ch === ">") {
        if (parenSearch > 0 && masked[parenSearch - 1] === "=") {
          parenSearch -= 2;
          continue;
        }
        angleDepth++;
      } else if (ch === "<") angleDepth = Math.max(0, angleDepth - 1);
      else if (ch === ")" && braceDepth === 0 && bracketDepth === 0 && angleDepth === 0) break;
      else if (ch === ";" && braceDepth === 0 && bracketDepth === 0 && angleDepth === 0) {
        parenSearch = -1;
        break;
      }
      parenSearch--;
    }
    if (parenSearch < 0 || masked[parenSearch] !== ")") return false;
    const between = masked.slice(parenSearch + 1, openBraceIdx);
    if (!/^\s*:\s*[^=]+$/.test(between)) return false;
    checkIdx = parenSearch;
  }
  if (checkIdx < 0 || masked[checkIdx] !== ")") return false;

  const openParenIdx = findMatchingOpenParen(masked, checkIdx);
  if (openParenIdx === -1) return false;
  let beforeParen = masked.slice(Math.max(0, openParenIdx - 80), openParenIdx).trimEnd();
  if (beforeParen.endsWith(">")) {
    let angle = 0;
    let i = beforeParen.length - 1;
    while (i >= 0) {
      if (beforeParen[i] === ">") angle++;
      else if (beforeParen[i] === "<") {
        angle--;
        if (angle === 0) {
          beforeParen = beforeParen.slice(0, i).trimEnd();
          break;
        }
      }
      i--;
    }
  }
  if (/\b(?:if|for|while|switch|with|catch)\s*$/.test(beforeParen)) return false;
  if (/\bfunction(?:\s+[A-Za-z_$][\w$]*)?\s*$/.test(beforeParen)) return true;
  if (/(?:^|[{};\n,])\s*(?:(?:public|private|protected|static|async|get|set)\s+)*[A-Za-z_$][\w$]*\s*$/.test(beforeParen)) {
    return true;
  }
  return false;
}

function findEnclosingFunctionSlice(text, masked, bracePairs, offset) {
  let best = null;
  for (const pair of bracePairs) {
    if (pair.open < offset && offset < pair.close && isFunctionOpenBrace(masked, pair.open)) {
      if (!best || pair.close - pair.open < best.close - best.open) {
        best = pair;
      }
    }
  }
  if (!best) return { start: 0, text };
  const headerStart = Math.max(0, best.open - 160);
  const lineStart = text.lastIndexOf("\n", headerStart) + 1;
  return { start: lineStart, text: text.slice(lineStart, best.close + 1) };
}

function detectRememberedLoginRecordEmail(f) {
  if (!WEB_REMEMBERED_EXTS.has(extname(f.rel))) return [];

  const text = f.text;
  const { masked, bracePairs } = buildMaskedWebText(text);
  const hasPasswordAuthInFile = PASSWORD_AUTH_CTX_RE.test(masked);
  const hasOAuthInFile =
    OAUTH_CTX_RE.test(text) || /(?:^|\/)[^/]*(?:oauth|callback|redirect)[^/]*$/i.test(f.rel);

  const candidates = [];
  const sinkPatterns = [
    /\b(?:saveLastLogin|saveRememberedLogin|lastLogin\.save|setLastLogin|setRememberedLogin|remember(?:Login|Auth)?|(?:save|set|write|persist)(?:Last|Remembered)[A-Za-z0-9_]*)\s*\(/g,
    /\b[A-Za-z_$][\w$]*\s*\(\s*LAST_LOGIN_COOKIE\b/g,
    /\b(?:localStorage|sessionStorage)\.setItem\s*\(/g,
  ];

  for (const pattern of sinkPatterns) {
    let match;
    while ((match = pattern.exec(masked)) !== null) {
      const openIdx = masked.indexOf("(", match.index);
      if (openIdx === -1) continue;
      const closeIdx = findBalancedParenEnd(masked, openIdx);
      if (closeIdx === -1) continue;
      if (match[0].includes("setItem")) {
        const rawArgs = text.slice(openIdx + 1, closeIdx - 1);
        const firstArg = rawArgs.split(",")[0] || "";
        if (!/last|remember/i.test(firstArg)) continue;
      }
      candidates.push({ start: match.index, end: closeIdx });
    }
  }

  candidates.sort((a, b) => a.start - b.start || a.end - b.end);
  const uniqueCalls = [];
  for (const c of candidates) {
    const prev = uniqueCalls[uniqueCalls.length - 1];
    if (prev && c.start >= prev.start && c.end <= prev.end) continue;
    uniqueCalls.push(c);
  }

  const hits = [];
  for (const call of uniqueCalls) {
    const rawCall = text.slice(call.start, call.end);
    const maskedCall = masked.slice(call.start, call.end);

    if (META_EMAIL_CHECK_RE.test(maskedCall)) continue;
    if (EXPLICIT_EMAIL_PROVIDER_RE.test(rawCall)) continue;

    const emailRefs = [];
    const refRe = /(?<![.\w$])(?:([A-Za-z_$][\w$]*)\.)?(record(?:\?)?\.email)\b/g;
    let refMatch;
    while ((refMatch = refRe.exec(maskedCall)) !== null) {
      emailRefs.push({
        start: call.start + refMatch.index,
        end: call.start + refMatch.index + refMatch[0].length,
        prefix: refMatch[1] || "",
        expr: refMatch[0],
      });
    }
    if (!emailRefs.length) continue;

    const ctxSlice = findEnclosingFunctionSlice(text, masked, bracePairs, call.start);
    const ctxText = ctxSlice.text;
    const hasPasswordAuthInCtx = PASSWORD_AUTH_CTX_RE.test(ctxText);
    const hasOAuthInCtx = OAUTH_CTX_RE.test(ctxText);
    const hasOAuthProviderLiteral = OAUTH_PROVIDER_LITERALS.test(rawCall);
    const hasProviderArg = /\b(?:provider|method|oauthProvider)\b/.test(maskedCall);

    if (hasPasswordAuthInCtx && !hasOAuthInCtx && !hasOAuthProviderLiteral) {
      continue;
    }
    const isOAuthCall =
      hasOAuthProviderLiteral ||
      hasOAuthInCtx ||
      (!hasPasswordAuthInCtx && hasOAuthInFile) ||
      (!hasPasswordAuthInCtx && !hasPasswordAuthInFile && hasProviderArg);
    if (!isOAuthCall) continue;

    hits.push({
      line: lineNumberAt(text, call.start),
      ctxStart: ctxSlice.start,
      ctxBeforeCall: text.slice(ctxSlice.start, call.start),
      ctxText,
      emailRefs,
    });
  }

  return hits;
}

function findDestructuredRecordInsertion(ctxStart, ctxBeforeCall) {
  const re = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=/g;
  let lastMatch = null;
  let m;
  while ((m = re.exec(ctxBeforeCall)) !== null) {
    if (/(?:^|,)\s*record(?:\s*=|\s*(?:,|$))/.test(m[1])) {
      lastMatch = m;
    }
  }
  if (!lastMatch) return null;
  const recMatch = lastMatch[1].match(/(?:^|,)\s*(record)\b(?!\s*:)/);
  if (!recMatch) return null;
  const openBraceIdx = lastMatch[0].indexOf("{");
  const recPosInInner = recMatch.index + recMatch[0].lastIndexOf("record") + "record".length;
  const insertOffset = ctxStart + lastMatch.index + openBraceIdx + 1 + recPosInInner;
  return { offset: insertOffset, text: ", meta" };
}

function resolveMetaExprForRef(ref, hit) {
  if (ref.prefix) {
    return { metaExpr: `${ref.prefix}.meta`, extraEdit: null };
  }
  const hasMetaBinding =
    /\b(?:const|let|var)\s*\{[^}]*\bmeta\b[^}]*\}\s*=|\b(?:const|let|var)\s+meta\s*=|\(\s*\{[^)]*\bmeta\b[^)]*\}/.test(
      hit.ctxBeforeCall,
    );
  if (hasMetaBinding) {
    return { metaExpr: "meta", extraEdit: null };
  }
  const recordAlias = hit.ctxBeforeCall.match(
    /\b(?:const|let|var)\s+record\s*=\s*([A-Za-z_$][\w$]*)\.record\b/,
  );
  if (recordAlias) {
    return { metaExpr: `${recordAlias[1]}.meta`, extraEdit: null };
  }
  const destrEdit = findDestructuredRecordInsertion(hit.ctxStart, hit.ctxBeforeCall);
  if (destrEdit) {
    return { metaExpr: "meta", extraEdit: destrEdit };
  }
  return null;
}

function formatMetaEmailReplacement(ref, metaExpr, leadingText, trailingText) {
  const replacement = `(typeof ${metaExpr}?.email === "string" && ${metaExpr}.email.trim()) || ${ref.expr}`;
  const isStandalonePrefix = /(?:[(,:]|(?:^|[^=!<>])=)\s*$/.test(leadingText);
  const nextSameLine = trailingText.split(/\r?\n/, 1)[0];
  const isStandaloneSuffix = /^[ \t]*(?:[,)};]|$)/.test(nextSameLine);
  if (isStandalonePrefix && isStandaloneSuffix) {
    return replacement;
  }
  return `(${replacement})`;
}

function rewriteRememberedLoginRecordEmail(fileObj) {
  const hits = detectRememberedLoginRecordEmail(fileObj);
  if (!hits.length) return { changed: false, count: 0, text: fileObj.text };

  const edits = new Map();
  let fixedCalls = 0;

  for (const hit of hits) {
    let callFixed = false;
    for (const ref of hit.emailRefs) {
      const resolved = resolveMetaExprForRef(ref, hit);
      if (!resolved) continue;
      const leading = fileObj.text.slice(Math.max(0, ref.start - 32), ref.start);
      const trailing = fileObj.text.slice(ref.end, ref.end + 32);
      const replacement = formatMetaEmailReplacement(ref, resolved.metaExpr, leading, trailing);
      edits.set(`replace:${ref.start}:${ref.end}`, {
        start: ref.start,
        end: ref.end,
        text: replacement,
      });
      if (resolved.extraEdit) {
        edits.set(`insert:${resolved.extraEdit.offset}`, {
          start: resolved.extraEdit.offset,
          end: resolved.extraEdit.offset,
          text: resolved.extraEdit.text,
        });
      }
      callFixed = true;
    }
    if (callFixed) fixedCalls++;
  }

  if (!edits.size) return { changed: false, count: 0, text: fileObj.text };

  const sortedEdits = [...edits.values()].sort((a, b) => b.start - a.start || b.end - a.end);
  let updated = fileObj.text;
  for (const edit of sortedEdits) {
    updated = updated.slice(0, edit.start) + edit.text + updated.slice(edit.end);
  }

  return { changed: updated !== fileObj.text, count: fixedCalls, text: updated };
}

function collectRepoFiles(root) {
  const files = walkFiles(root);
  const goModFiles = [];
  const packageJsonFiles = [];
  const goCode = [];
  const webCode = [];

  for (const file of files) {
    const rel = relative(root, file);
    if (rel.includes("mockidp/") || rel.startsWith("skills/")) continue;
    const text = readFileSync(file, "utf8");
    const ext = extname(file);
    if (file.endsWith("/go.mod") || rel === "go.mod") {
      goModFiles.push({ abs: file, rel, text });
    } else if (file.endsWith("/package.json") || rel === "package.json") {
      packageJsonFiles.push({ abs: file, rel, text });
    } else if (ext === ".go") {
      goCode.push({ abs: file, rel, text });
    } else {
      webCode.push({ abs: file, rel, text });
    }
  }

  return { files, goModFiles, packageJsonFiles, goCode, webCode };
}

function readPackageJsonDependency(pkgText, pkgName) {
  try {
    const parsed = JSON.parse(pkgText);
    for (const section of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const val = parsed?.[section]?.[pkgName];
      if (typeof val === "string") return val.trim();
    }
  } catch {
    return null;
  }
  return null;
}

function formatNpmSpecLike(currentSpec, targetVersion) {
  const trimmed = String(currentSpec || "").trim();
  const prefixMatch = trimmed.match(/^([~^]|>=|<=|>|<|=)?/);
  const prefix = prefixMatch ? prefixMatch[1] || "" : "";
  return `${prefix}${targetVersion}`;
}

function buildAgentInstructions(fixed, findings) {
  const instructions = [];
  const fixedIds = new Set(fixed.map((item) => item.id));
  const fixedGoMod = fixed.find((item) => item.file === "go.mod" || item.file.endsWith("/go.mod"));
  const fixedPkg = fixed.find((item) => item.file === "package.json" || item.file.endsWith("/package.json"));

  if (fixedGoMod) {
    instructions.push(
      `Run \`go mod tidy && go test -race -count=1 ./...\` to refresh go.sum and verify the github.com/fcakyon/pbauth v${TARGET_PBAUTH_VERSION} upgrade.`,
    );
  }
  if (fixedPkg) {
    const pkgDir = dirname(fixedPkg.file);
    const cdPrefix = pkgDir && pkgDir !== "." ? `cd ${pkgDir} && ` : "";
    instructions.push(
      `Run \`${cdPrefix}npm install && npm run typecheck && npm test && npm run build\` to refresh the lockfile and verify pocketbase-auth ${TARGET_PBAUTH_VERSION}.`,
    );
  }
  if (fixedIds.has("remembered-login-record-email")) {
    instructions.push(
      "Verify updated remembered-login call(s) have `meta` in scope (for destructured `{ record, meta }` responses) and run frontend typecheck/tests.",
    );
  }

  for (const f of findings) {
    const loc = f.lines?.length ? `${f.file}:${f.lines[0]}` : f.file;
    instructions.push(`[${f.id}] ${loc}: ${f.fix}`);
  }

  return instructions;
}

/**
 * Apply safe automated pbauth fixes in place (go.mod, package.json, and remembered-login meta?.email)
 * and return the post-fix audit report with `fixed` and `agentInstructions`.
 */
export function fixRepo(targetDir) {
  const root = resolve(targetDir || ".");
  const { goModFiles, packageJsonFiles, webCode } = collectRepoFiles(root);
  const nonTestWeb = webCode.filter(
    (f) => !/\.(test|spec)\.[jt]sx?$/.test(f.rel) && !f.rel.includes("__tests__"),
  );

  const goVersionsBefore = goModFiles
    .map((mod) => {
      const m = mod.text.match(/github\.com\/fcakyon\/pbauth\s+(v[^\s/]+)/);
      return m ? parseSemverTuple(m[1]) : null;
    })
    .filter(Boolean);
  const pkgVersionsBefore = packageJsonFiles
    .map((pkg) => parseSemverTuple(readPackageJsonDependency(pkg.text, "pocketbase-auth")))
    .filter(Boolean);

  const fixed = [];

  for (const mod of goModFiles) {
    const match = mod.text.match(/(github\.com\/fcakyon\/pbauth\s+)(v[^\s/]+)/);
    if (!match) continue;
    const currentTuple = parseSemverTuple(match[2]);
    if (!currentTuple) continue;
    const isOutdated = versionLessThan(match[2], TARGET_PBAUTH_TUPLE);
    const isNewer = !isOutdated && !sameSemverTuple(currentTuple, TARGET_PBAUTH_TUPLE);
    const hasMismatch = pkgVersionsBefore.some((pt) => !sameSemverTuple(pt, currentTuple));
    if (isOutdated || (hasMismatch && !isNewer && !sameSemverTuple(currentTuple, TARGET_PBAUTH_TUPLE))) {
      const nextText = mod.text.replace(
        /(github\.com\/fcakyon\/pbauth\s+)v[^\s/]+/,
        `$1v${TARGET_PBAUTH_VERSION}`,
      );
      if (nextText !== mod.text) {
        writeFileSync(mod.abs, nextText, "utf8");
        fixed.push({
          id: isOutdated ? "pbauth-outdated" : "pbauth-version-mismatch",
          file: mod.rel,
          summary: `Updated github.com/fcakyon/pbauth from ${match[2]} to v${TARGET_PBAUTH_VERSION}.`,
        });
      }
    }
  }

  for (const pkg of packageJsonFiles) {
    const currentSpec = readPackageJsonDependency(pkg.text, "pocketbase-auth");
    const currentTuple = parseSemverTuple(currentSpec);
    if (!currentSpec || !currentTuple) continue;
    const isOutdated = versionLessThan(currentSpec, TARGET_PBAUTH_TUPLE);
    const isNewer = !isOutdated && !sameSemverTuple(currentTuple, TARGET_PBAUTH_TUPLE);
    const hasMismatch = goVersionsBefore.some((gt) => !sameSemverTuple(gt, currentTuple));
    if (isOutdated || (hasMismatch && !isNewer && !sameSemverTuple(currentTuple, TARGET_PBAUTH_TUPLE))) {
      const nextSpec = formatNpmSpecLike(currentSpec, TARGET_PBAUTH_VERSION);
      const nextText = pkg.text.replace(
        /("pocketbase-auth"\s*:\s*")([^"]*)(")/,
        `$1${nextSpec}$3`,
      );
      if (nextText !== pkg.text) {
        writeFileSync(pkg.abs, nextText, "utf8");
        fixed.push({
          id: isOutdated ? "pocketbase-auth-outdated" : "pbauth-version-mismatch",
          file: pkg.rel,
          summary: `Updated pocketbase-auth from ${currentSpec} to ${nextSpec}.`,
        });
      }
    }
  }

  for (const f of nonTestWeb) {
    const res = rewriteRememberedLoginRecordEmail(f);
    if (res.changed) {
      writeFileSync(f.abs, res.text, "utf8");
      fixed.push({
        id: "remembered-login-record-email",
        file: f.rel,
        summary: `Updated ${res.count} remembered-login call${res.count === 1 ? "" : "s"} to prefer meta?.email before record.email.`,
      });
    }
  }

  const report = auditRepo(root, { fix: false });
  return {
    ...report,
    fixed,
    agentInstructions: buildAgentInstructions(fixed, report.findings),
  };
}

/**
 * Audit a repository statically for auth UX, cookie/cache, provider security, and stack efficiency
 * gaps compared against github.com/fcakyon/pbauth + PocketBase v0.40.6 best practices.
 */
export function auditRepo(targetDir, options = {}) {
  const root = resolve(targetDir || ".");
  if (options?.fix) {
    return fixRepo(root);
  }

  const { files, goModFiles, packageJsonFiles, goCode, webCode } = collectRepoFiles(root);
  const findings = [];

  const testGo = goCode.filter((f) => f.rel.endsWith("_test.go"));
  const nonTestGo = goCode.filter((f) => !f.rel.endsWith("_test.go"));
  const nonTestWeb = webCode.filter(
    (f) => !/\.(test|spec)\.[jt]sx?$/.test(f.rel) && !f.rel.includes("__tests__"),
  );

  const isPBAuthSelfRepo = goModFiles.some((f) =>
    /^module\s+github\.com\/fcakyon\/pbauth(?:\s|$)/m.test(f.text),
  );
  const hasGoPBAuthImport =
    nonTestGo.some((f) => f.text.includes("github.com/fcakyon/pbauth")) ||
    goModFiles.some((f) => f.text.includes("github.com/fcakyon/pbauth"));
  const usesPocketBaseGo = goModFiles.some((f) => f.text.includes("github.com/pocketbase/pocketbase"));
  const usesPocketBaseJS = packageJsonFiles.some((f) => f.text.includes('"pocketbase"'));

  const goPbauthVersions = [];
  const npmPbauthVersions = [];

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
    const pba = mod.text.match(/github\.com\/fcakyon\/pbauth\s+(v[^\s/]+)/);
    if (pba) {
      const tuple = parseSemverTuple(pba[1]);
      if (tuple) goPbauthVersions.push({ rel: mod.rel, raw: pba[1], tuple });
      if (versionLessThan(pba[1], TARGET_PBAUTH_TUPLE)) {
        findings.push({
          id: "pbauth-outdated",
          severity: "medium",
          category: "upgrade",
          file: mod.rel,
          message: `pbauth ${pba[1]} predates v${TARGET_PBAUTH_VERSION} (same-tab meta.email identity backfill, double-gzip exchange fix, and latest auth hooks).`,
          fix: `go get github.com/fcakyon/pbauth@v${TARGET_PBAUTH_VERSION} && go mod tidy`,
        });
      }
    }
  }

  for (const pkg of packageJsonFiles) {
    const depRange = readPackageJsonDependency(pkg.text, "pocketbase-auth");
    if (!depRange) continue;
    const tuple = parseSemverTuple(depRange);
    if (!tuple) continue;
    npmPbauthVersions.push({ rel: pkg.rel, raw: depRange, tuple });
    if (versionLessThan(depRange, TARGET_PBAUTH_TUPLE)) {
      findings.push({
        id: "pocketbase-auth-outdated",
        severity: "medium",
        category: "upgrade",
        file: pkg.rel,
        message: `pocketbase-auth ${depRange} predates ${TARGET_PBAUTH_VERSION} (multi-account meta.email remembered-login fix and latest AuthCard/LinkedAccounts updates).`,
        fix: `npm install pocketbase-auth@^${TARGET_PBAUTH_VERSION}`,
      });
    }
  }

  for (const goVer of goPbauthVersions) {
    for (const npmVer of npmPbauthVersions) {
      if (!sameSemverTuple(goVer.tuple, npmVer.tuple)) {
        findings.push({
          id: "pbauth-version-mismatch",
          severity: "medium",
          category: "upgrade",
          file: npmVer.rel,
          message: `Go github.com/fcakyon/pbauth (${goVer.raw} in ${goVer.rel}) and npm pocketbase-auth (${npmVer.raw} in ${npmVer.rel}) have different major/minor/patch versions.`,
          fix: `Align both github.com/fcakyon/pbauth and pocketbase-auth to ${TARGET_PBAUTH_VERSION} (or run with --fix).`,
        });
      }
    }
  }

  if (usesPocketBaseGo && !hasGoPBAuthImport) {
    findings.push({
      id: "pbauth-not-wired-go",
      severity: "high",
      category: "upgrade",
      file: goModFiles[0]?.rel || "go.mod",
      message: "PocketBase Go backend does not import github.com/fcakyon/pbauth for same-tab PKCE OAuth, remembered login, nOAuth protection, and multi-account linking.",
      fix: `go get github.com/fcakyon/pbauth@v${TARGET_PBAUTH_VERSION} and call pbauth.RegisterMigrations() + pbauth.Register(app, cfg).`,
    });
  }

  if (!isPBAuthSelfRepo) {
    const registerFiles = [];
    let hasMigrationsCall = false;
    for (const f of nonTestGo) {
      const strippedLines = f.text.split("\n").map(stripGoLineComment).join("\n");
      if (/\bpbauth\.(?:RegisterMigrations|ApplyExternalAuthsSchema)\s*\(/.test(strippedLines)) {
        hasMigrationsCall = true;
      }
      if (f.text.includes('"github.com/fcakyon/pbauth"') && /\bpbauth\.Register\s*\(/.test(strippedLines)) {
        registerFiles.push(f);
      }
    }
    if (registerFiles.length > 0 && !hasMigrationsCall) {
      findings.push({
        id: "missing-register-migrations",
        severity: "medium",
        category: "upgrade",
        file: registerFiles[0].rel,
        lines: lineHits(registerFiles[0].text, /\bpbauth\.Register\s*\(/),
        message: "Calls pbauth.Register(...) without calling pbauth.RegisterMigrations() or pbauth.ApplyExternalAuthsSchema(), so _externalAuths may lack the non-unique multi-account index and email column until OnServe.",
        fix: "Call pbauth.RegisterMigrations() before app.Bootstrap() (or pbauth.ApplyExternalAuthsSchema(app) in a migration).",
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
    const { masked: webMasked } = buildMaskedWebText(f.text);
    const windowOpenOAuthLines = [];
    const winOpenRe = /\bwindow\.open\s*\(/g;
    let winMatch;
    while ((winMatch = winOpenRe.exec(webMasked)) !== null) {
      const openIdx = webMasked.indexOf("(", winMatch.index);
      if (openIdx === -1) continue;
      let depth = 0;
      let firstArgEnd = -1;
      for (let i = openIdx; i < webMasked.length; i++) {
        const ch = webMasked[i];
        if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth === 0) {
            firstArgEnd = i;
            break;
          }
        } else if (ch === "," && depth === 1) {
          firstArgEnd = i;
          break;
        }
      }
      if (firstArgEnd > openIdx) {
        const firstArgRaw = f.text.slice(openIdx + 1, firstArgEnd);
        if (/(?:oauth|\/api\/auth\/|authorize\b)/i.test(firstArgRaw)) {
          windowOpenOAuthLines.push(lineNumberAt(f.text, winMatch.index));
        }
      }
    }
    if (windowOpenOAuthLines.length && !isFallback) {
      findings.push({
        id: "window-open-oauth",
        severity: "medium",
        category: "ux",
        file: f.rel,
        lines: windowOpenOAuthLines,
        message: "Manual window.open OAuth flow loses same-tab continuity and mobile browser reliability.",
        fix: "Use pbauth GET /api/auth/oauth/{provider}/start same-tab redirect + POST /api/auth/oauth/exchange.",
      });
    }
    const rememberedHits = detectRememberedLoginRecordEmail(f);
    if (rememberedHits.length) {
      findings.push({
        id: "remembered-login-record-email",
        severity: "high",
        category: "ux",
        file: f.rel,
        lines: rememberedHits.map((h) => h.line),
        message: "Remembered OAuth login saves record.email instead of preferring meta?.email, which remembers the primary user's email when signing in via a secondary linked identity.",
        fix: "Prefer (typeof auth.meta?.email === \"string\" && auth.meta.email.trim()) || auth.record.email (or meta?.email) when saving remembered OAuth logins (or run with --fix).",
      });
    }
  }

  if ((usesPocketBaseJS || hasGoPBAuthImport) && nonTestWeb.length > 0) {
    const hasRemembered = nonTestWeb.some((f) =>
      /readRemembered|lastLogin|login_hint|_last_login|createPBAuthClient|AuthCard/.test(f.text),
    );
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
          fix: `Consider consolidating auth + SQLite into PocketBase v0.40.6 + github.com/fcakyon/pbauth@v${TARGET_PBAUTH_VERSION}.`,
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
    agentInstructions: buildAgentInstructions([], findings),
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
        fix: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) {
      console.log(
        "Usage: node skills/pbauth/scripts/audit-repo.mjs [repo-dir] [--url http://127.0.0.1:8090] [--fix] [--json] [--strict]",
      );
      process.exit(0);
    }

    const staticAudit = auditRepo(positionals[0] || ".", { fix: values.fix });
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
      if (report.fixed?.length) {
        console.log(`  Fixed ${report.fixed.length} issue(s):`);
        for (const item of report.fixed) {
          console.log(`  [FIXED] ${item.id} (${item.file}): ${item.summary}`);
        }
      }
      for (const f of report.findings) {
        const loc = f.lines?.length ? `${f.file}:${f.lines[0]}` : f.file;
        console.log(`  [${f.severity.toUpperCase()}] ${f.id} (${loc}): ${f.message}`);
        console.log(`    fix: ${f.fix}`);
      }
      if (report.agentInstructions?.length) {
        console.log("  Agent instructions:");
        for (const line of report.agentInstructions) {
          console.log(`    - ${line}`);
        }
      }
      if (liveProbes) {
        for (const p of liveProbes.probes) {
          console.log(`  [LIVE ${p.ok ? "PASS" : "FAIL"}] ${p.id}`);
          for (const prob of p.problems) console.log(`    - ${prob}`);
        }
      }
      if (!report.findings.length && (!liveProbes || liveProbes.ok)) {
        console.log(`  PASS: matches PocketBase v0.40.6 + pbauth v${TARGET_PBAUTH_VERSION} best practices.`);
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
