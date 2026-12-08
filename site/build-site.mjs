#!/usr/bin/env node
// build-site.mjs renders https://pbauth.akyonlabs.com into site/dist from README.md, docs/*.md, docs/assets images and
// the built playground in web/dist-demo. Run `npm run build` in web/ first. It needs only Node and rsvg-convert.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "site", "dist");
const ORIGIN = "https://pbauth.akyonlabs.com";
const REPO = "https://github.com/fcakyon/pbauth";
const THEME_KEY = "pbauth-site-theme";
const TODAY = new Date().toISOString().slice(0, 10);

const DOCS = [
  {
    slug: "providers",
    title: "Sign-in providers",
    nav: "Providers",
    description:
      "Enable Google, Microsoft, GitHub, Apple, Hugging Face, ChatGPT, and email OTP in PocketBase via env vars.",
  },
  {
    slug: "linking",
    title: "Account linking",
    nav: "Account linking",
    description:
      "Link multiple Google, GitHub, or Apple logins to one PocketBase account with proofs and lifecycle hooks.",
  },
  {
    slug: "ui",
    title: "React UI components",
    nav: "React UI",
    description:
      "Drop-in AuthCard, AuthPage, 6-digit OTP slots, LinkedAccounts, and 6 built-in locales with Arabic RTL for PocketBase.",
  },
  {
    slug: "oauth",
    title: "OAuth 2.1 and MCP",
    nav: "OAuth 2.1 & MCP",
    description:
      "Turn PocketBase into an OAuth 2.1 and MCP server with consent UI, grant revocation, and AI client setup.",
  },
  {
    slug: "benchmarks",
    title: "Idle RAM benchmarks",
    nav: "Benchmarks",
    description:
      "Measured Linux RAM for PocketBase with pbauth (37.2 MiB per app) beside Better Auth and self-hosted Supabase.",
  },
];

// ---------- small helpers ----------

const read = (path) => readFileSync(join(ROOT, path), "utf8");
const write = (path, content) => {
  const file = join(OUT, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const slugify = (s) =>
  s
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/&[a-z]+;/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
const plain = (md) => md.replace(/`([^`]*)`/g, "$1").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
// JSON-LD sits inside <script>, so "</" must not end the element early.
const jsonLd = (data) =>
  `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`;

// ---------- theme-aware SVG figures ----------

// The SVGs carry their own prefers-color-scheme block. Inline, they must follow the site switch too, so each dark
// rule is repeated for an explicit data-theme="dark" and kept for the OS setting unless the page is pinned light.
function inlineSvg(name) {
  let svg = read(`docs/assets/${name}`).trim();
  const id = name.replace(/\.svg$/, "");
  svg = svg
    .replace(/id="(title|desc)"/g, `id="${id}-$1"`)
    .replace(/aria-labelledby="([^"]+)"/, (_, ids) => `aria-labelledby="${ids.split(" ").map((x) => `${id}-${x}`).join(" ")}"`)
    .replace(/^<svg([^>]*?) width="\d+" height="\d+"/, '<svg$1 class="figure-svg" focusable="false"');
  return svg.replace(/@media \(prefers-color-scheme: dark\) \{\n([\s\S]*?)\n\}/, (_, block) => {
    const rules = block
      .split("\n")
      .map((rule) => rule.trim())
      .filter(Boolean)
      .map((rule) => {
        const [selectors, body] = rule.split("{");
        const list = selectors.split(",").map((s) => s.trim());
        return { list, body: `{${body}` };
      });
    const scoped = (prefix) => rules.map(({ list, body }) => `${list.map((s) => `${prefix} ${s}`).join(", ")} ${body}`).join("\n");
    return `@media (prefers-color-scheme: dark) {\n${scoped(':root:not([data-theme="light"])')}\n}\n${scoped(':root[data-theme="dark"]')}`;
  });
}

const figure = (name, caption, link) => {
  const svg = inlineSvg(name);
  const content = link ? `<a href="${link.href}"${link.external ? ' rel="noopener"' : ""}>${svg}</a>` : svg;
  return `<figure class="figure"><div class="figure-scroll">${content}</div>${caption ? `<figcaption>${esc(caption)}</figcaption>` : ""}</figure>`;
};

// ---------- Markdown ----------

// resolveLink maps a repository-relative Markdown link to its published URL.
function resolveLink(href, from) {
  if (/^(https?:|mailto:|#)/.test(href)) return href.startsWith(ORIGIN) ? href.slice(ORIGIN.length) || "/" : href;
  const [path, hash = ""] = href.split("#");
  const target = posix.normalize(posix.join(posix.dirname(from), path));
  const anchor = hash ? `#${hash}` : "";
  const doc = target.match(/^docs\/([a-z-]+)\.md$/);
  if (doc && DOCS.some((d) => d.slug === doc[1])) return `/docs/${doc[1]}/${anchor}`;
  if (target === "README.md") return `/${anchor}`;
  // Assets keep their repository path, so relative links in the .md mirrors and llms.txt resolve too.
  if (target.startsWith("docs/assets/")) return `/${target}`;
  return `${REPO}/blob/main/${target}${anchor}`;
}

function inline(src, from) {
  const codes = [];
  let s = src.replace(/`([^`]+)`/g, (_, code) => `\u0000${codes.push(esc(code)) - 1}\u0000`);
  s = esc(s)
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, url) => `<img src="${resolveLink(url, from)}" alt="${alt}" loading="lazy">`)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, url) => {
      const href = resolveLink(url, from);
      const external = /^https?:/.test(href);
      return `<a href="${href}"${external ? ' rel="noopener"' : ""}>${text}</a>`;
    })
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/ -&gt; /g, " → ");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}

const ALERTS = { NOTE: "Note", TIP: "Tip", IMPORTANT: "Important", WARNING: "Warning", CAUTION: "Caution" };

// markdown renders the GitHub-flavored subset the pbauth docs use: headings, paragraphs, flat lists, fenced code,
// tables with escaped pipes, alerts and quotes, rules and images. Images of docs/assets SVGs become inline figures.
function markdown(md, from) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const html = [];
  const headings = [];
  let title = "";
  let i = 0;
  const isBlockStart = (l) => /^(#{1,6} |```|>|\s*([-*]|\d+\.) |\|)/.test(l) || /^---+\s*$/.test(l);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = line.match(/^```\s*([\w-]*)/);
    if (fence) {
      const code = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      const lang = fence[1] || "text";
      html.push(
        `<div class="code"><div class="code__bar"><span>${esc(lang)}</span><button type="button" class="copy" data-copy>Copy</button></div><pre><code>${esc(code.join("\n"))}</code></pre></div>`,
      );
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      if (level === 1 && !title) title = plain(text);
      else {
        const id = slugify(plain(text));
        if (level === 2) headings.push({ id, text: plain(text) });
        html.push(`<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true" tabindex="-1">#</a>${inline(text, from)}</h${level}>`);
      }
      i++;
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      html.push("<hr>");
      i++;
      continue;
    }
    if (line.startsWith(">")) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) quote.push(lines[i].replace(/^>\s?/, ""));
      const kind = quote[0].match(/^\[!(\w+)\]\s*$/);
      if (kind && ALERTS[kind[1]]) {
        const body = markdown(quote.slice(1).join("\n"), from).html;
        html.push(`<div class="alert alert--${kind[1].toLowerCase()}" role="note"><p class="alert__title">${ALERTS[kind[1]]}</p>${body}</div>`);
      } else html.push(`<blockquote>${markdown(quote.join("\n"), from).html}</blockquote>`);
      continue;
    }
    if (line.startsWith("|") && /^\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      const cells = (row) =>
        row
          .replace(/\\\|/g, "\u0001")
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => inline(c.trim().replace(/\u0001/g, "|"), from));
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].startsWith("|"); i++) rows.push(cells(lines[i]));
      html.push(
        `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    const item = line.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (item) {
      const ordered = /\d/.test(item[1]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*([-*]|\d+\.)\s+(.*)$/);
        if (m) {
          items.push(m[2]);
          i++;
        } else if (lines[i].trim() && /^\s{2,}/.test(lines[i])) {
          items[items.length - 1] += ` ${lines[i].trim()}`;
          i++;
        } else break;
      }
      const tag = ordered ? "ol" : "ul";
      html.push(`<${tag}>${items.map((t) => `<li>${inline(t, from)}</li>`).join("")}</${tag}>`);
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !isBlockStart(lines[i]); i++) para.push(lines[i].trim());
    if (!para.length) {
      // A line that only looks like a block start, such as a lone "|", renders as text.
      para.push(lines[i].trim());
      i++;
    }
    const text = para.join(" ");
    const linkedImage = text.match(/^\[!\[([^\]]*)\]\(([^)\s]+)\)\]\(([^)\s]+)\)$/);
    const match = linkedImage ?? text.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
    const asset = match && resolveLink(match[2], from).match(/^\/docs\/assets\/([\w-]+\.svg)$/);
    if (asset) {
      const link = linkedImage
        ? (() => {
            const href = resolveLink(linkedImage[3], from);
            return { href, external: /^https?:/.test(href) };
          })()
        : undefined;
      html.push(figure(asset[1], match[1], link));
    } else {
      html.push(`<p>${inline(text, from)}</p>`);
    }
  }
  return { html: html.join("\n"), title, headings };
}

// ---------- page shell ----------

// MARK is the keyhole logo from docs/assets/pbauth.svg. Its gradient tile reads on light and dark backgrounds, so it has no
// theme variant. Raster icons take an rx, where 0 gives the full-bleed square that iOS rounds itself.
const MARK = read("docs/assets/pbauth.svg").trim();
const ICON = MARK.replace(/<svg[^>]*>/, '<svg viewBox="0 0 64 64" aria-hidden="true">').replace(/<title>[^<]*<\/title>/, "");
const rasterIcon = (rx) => MARK.replace('rx="16"', `rx="${rx}"`);
const ICON_LINKS = `<link rel="icon" href="/favicon.ico" sizes="32x32">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32x32.png" type="image/png" sizes="32x32">
<link rel="icon" href="/icon-192.png" type="image/png" sizes="192x192">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">`;
const FONT_LINKS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap">`;
const THEME_SCRIPT = `<script>try{var t;try{t=localStorage.getItem("${THEME_KEY}")}catch(e){}var d=t==="dark"||(!t&&matchMedia("(prefers-color-scheme:dark)").matches);if(t==="light"||t==="dark")document.documentElement.dataset.theme=t;document.documentElement.classList.toggle("dark",d)}catch(e){}</script>`;
const THEME_ICONS = `<svg class="i-moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg><svg class="i-sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>`;

// OG_CARDS maps each share card PNG to its SVG master. The master's <title> doubles as the image alt text.
const OG_CARDS = {
  "og-image.png": "docs/assets/og-image.svg",
  ...Object.fromEntries(
    readdirSync(join(ROOT, "site", "og"))
      .filter((name) => name.endsWith(".svg"))
      .map((name) => [`og/${name.replace(/\.svg$/, ".png")}`, `site/og/${name}`]),
  ),
};
const ogCard = (png) => ({ url: `${ORIGIN}/${png}`, alt: read(OG_CARDS[png]).match(/<title[^>]*>([^<]+)<\/title>/)[1] });

// headMeta returns the SEO block every page shares. The demo reuses it inside the playground's own document. A
// noindex page, such as the 404, gets only its title, description and robots rule.
function headMeta({ path, title, description, type = "website", ld, og, noindex = false }) {
  const head = `<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">`;
  if (noindex) return `${head}\n<meta name="robots" content="noindex, nofollow">`;
  const url = `${ORIGIN}${path}`;
  return `${head}
<link rel="canonical" href="${url}">
<meta name="robots" content="index, follow, max-image-preview:large">
<meta property="og:type" content="${type}">
<meta property="og:site_name" content="pbauth">
<meta property="og:locale" content="en_US">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${og.url}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(og.alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${og.url}">
<meta name="twitter:image:alt" content="${esc(og.alt)}">
${jsonLd(ld)}`;
}

function htmlShell({ head, styles = "", body, scripts = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0e12" media="(prefers-color-scheme: dark)">
${THEME_SCRIPT}
${head}
${ICON_LINKS}
${FONT_LINKS}
${styles}
</head>
<body>
${body}
${scripts}
</body>
</html>
`;
}

function page({ path, title, description, type, ld, og, noindex, body, nav }) {
  return htmlShell({
    head: headMeta({ path, title, description, type, ld, og, noindex }),
    styles: '<link rel="stylesheet" href="/site.css">',
    body: `<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="top__inner">
    <a class="logo" href="/" aria-label="pbauth home">${ICON}<span>pbauth</span></a>
    <nav class="top__nav" aria-label="Main">
      <a href="/docs/providers/"${nav === "docs" ? ' aria-current="page"' : ""}>Docs</a>
      <a href="/docs/benchmarks/"${nav === "benchmarks" ? ' aria-current="page"' : ""}>Benchmarks</a>
      <a href="/demo/">Demo</a>
      <a href="${REPO}" rel="noopener">GitHub</a>
    </nav>
    <button type="button" class="theme" data-theme-toggle aria-label="Switch theme">${THEME_ICONS}</button>
  </div>
</header>
<main id="main">
${body}
</main>
<footer class="foot">
  <div class="foot__inner">
    <span>pbauth · MIT License</span>
    <nav aria-label="Footer">
      <a href="/docs/providers/">Docs</a>
      <a href="/demo/">Demo</a>
      <a href="/llms.txt">llms.txt</a>
      <a href="${REPO}" rel="noopener">Source</a>
    </nav>
  </div>
</footer>`,
    scripts: '<script src="/site.js" defer></script>',
  });
}

// ---------- landing page ----------

async function landing() {
  const distLanding = join(ROOT, "web", "dist-landing");
  const distSsr = join(ROOT, "web", "dist-landing-ssr", "entry-server.js");
  if (!existsSync(join(distLanding, "landing.html")) || !existsSync(distSsr)) {
    throw new Error("web/dist-landing is missing. Run `npm run build` in web/ first.");
  }
  cpSync(join(distLanding, "assets"), join(OUT, "landing", "assets"), { recursive: true });

  const builtHtml = readFileSync(join(distLanding, "landing.html"), "utf8");
  const assetStyles = [
    ...builtHtml.matchAll(/<link\b[^>]*rel="(?:stylesheet|modulepreload)"[^>]*href="\/landing\/assets\/[^"]+"[^>]*>/g),
  ]
    .map((m) => m[0])
    .join("\n");
  const assetScripts = [...builtHtml.matchAll(/<script\b[^>]*src="\/landing\/assets\/[^"]+\.js"[^>]*><\/script>/g)]
    .map((m) => m[0])
    .join("\n");
  if (!assetStyles || !assetScripts) {
    throw new Error("web/dist-landing/landing.html did not emit expected /landing/assets CSS and JS bundles.");
  }
  const { renderLanding } = await import(distSsr);
  const body = renderLanding();

  const description =
    "Drop-in OAuth, 6-digit OTP, RTL locales, and MCP consent for PocketBase in one Go binary. 37 MiB idle.";
  const og = ogCard("og-image.png");
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebSite",
        name: "pbauth",
        url: `${ORIGIN}/`,
      },
      {
        "@type": "Organization",
        name: "Akyon Labs",
        url: `${ORIGIN}/`,
        logo: `${ORIGIN}/icon-512.png`,
        sameAs: [REPO],
      },
      {
        "@type": "SoftwareApplication",
        name: "pbauth",
        url: `${ORIGIN}/`,
        description,
        image: og.url,
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Linux, macOS, Windows",
        softwareRequirements: "PocketBase Go framework",
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      },
      {
        "@type": "SoftwareSourceCode",
        name: "pbauth",
        url: `${ORIGIN}/`,
        codeRepository: REPO,
        programmingLanguage: ["Go", "TypeScript"],
        runtimePlatform: "PocketBase",
        license: "https://opensource.org/licenses/MIT",
        description,
      },
    ],
  };

  return htmlShell({
    head: headMeta({
      path: "/",
      title: "pbauth: Auth, OTP, and MCP for PocketBase",
      description,
      ld,
      og,
    }),
    styles: assetStyles,
    body: `<div id="root">${body}</div>`,
    scripts: assetScripts,
  });
}

// ---------- docs pages ----------

function docPage(doc) {
  const source = `docs/${doc.slug}.md`;
  const md = read(source);
  const { html, title, headings } = markdown(md, source);
  const heading = title || doc.title;
  const url = `${ORIGIN}/docs/${doc.slug}/`;
  const og = ogCard(`og/${doc.slug}.png`);
  const sidebar = `<nav class="side" aria-label="Documentation">
  <p class="side__label">Docs</p>
  <ul>${DOCS.map((d) => `<li><a href="/docs/${d.slug}/"${d.slug === doc.slug ? ' aria-current="page"' : ""}>${esc(d.nav)}</a></li>`).join("")}</ul>
  ${headings.length ? `<p class="side__label">On this page</p><ul class="toc">${headings.map((h) => `<li><a href="#${h.id}">${esc(h.text)}</a></li>`).join("")}</ul>` : ""}
  <p class="side__label">Raw</p>
  <ul><li><a href="/docs/${doc.slug}.md">${doc.slug}.md</a></li></ul>
</nav>`;
  const body = `<div class="docs wrap">
${sidebar}
<article class="prose">
<p class="crumbs"><a href="/">pbauth</a> / <span>Docs</span></p>
<h1>${esc(heading)}</h1>
${html}
</article>
</div>`;
  return page({
    path: `/docs/${doc.slug}/`,
    title: `${doc.title} · pbauth`,
    description: doc.description,
    type: "article",
    nav: doc.slug === "benchmarks" ? "benchmarks" : "docs",
    og,
    ld: {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": "TechArticle",
          headline: heading,
          description: doc.description,
          url,
          mainEntityOfPage: url,
          image: og.url,
          inLanguage: "en",
          dateModified: TODAY,
          about: { "@type": "SoftwareSourceCode", name: "pbauth", codeRepository: REPO },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "pbauth", item: `${ORIGIN}/` },
            { "@type": "ListItem", position: 2, name: doc.nav, item: url },
          ],
        },
      ],
    },
    body,
  });
}

// ---------- demo ----------

function demo() {
  const dist = join(ROOT, "web", "dist-demo");
  if (!existsSync(join(dist, "index.html"))) throw new Error("web/dist-demo is missing. Run `npm run build` in web/ first.");
  cpSync(dist, join(OUT, "demo"), { recursive: true });
  const description =
    "Test AuthCard, 6-digit OTP, Arabic RTL, OAuth consent, and MCP setup live in your browser.";
  const og = ogCard("og/demo.png");
  const head = headMeta({
    path: "/demo/",
    title: "Live React playground · pbauth",
    description,
    og,
    ld: {
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "pbauth playground",
      url: `${ORIGIN}/demo/`,
      description,
      image: og.url,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Any",
      browserRequirements: "Requires JavaScript",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      isPartOf: { "@type": "WebSite", name: "pbauth", url: `${ORIGIN}/` },
    },
  });
  const index = readFileSync(join(dist, "index.html"), "utf8");
  if (!/<title>[^<]*<\/title>/.test(index)) throw new Error("web/dist-demo/index.html has no <title> to replace.");
  const withHead = index.replace(/<title>[^<]*<\/title>/, () => `${head}\n${ICON_LINKS}`);
  const srHeading =
    '<div id="root"><h1 style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0">pbauth live React playground</h1></div>';
  write("demo/index.html", withHead.replace('<div id="root"></div>', () => srHeading));
}

// ---------- 404 ----------

function notFound() {
  const body = `<section class="hero wrap">
  <p class="eyebrow">404</p>
  <h1>Page not found</h1>
  <p class="lede">This page does not exist or has moved. The docs and the live demo cover everything pbauth does.</p>
  <div class="cta">
    <a class="button button--primary" href="/">Go to the home page</a>
    <a class="button" href="/docs/providers/">Read the docs</a>
  </div>
</section>`;
  return page({
    path: "/404.html",
    title: "Page not found · pbauth",
    description:
      "This pbauth page does not exist or has moved. Find PocketBase OAuth2 setup, account linking, React sign-in components and benchmarks in the docs.",
    noindex: true,
    body,
  });
}

// ---------- OpenGraph cards and icons ----------

const RSVG = [join(homedir(), ".local", "bin", "rsvg-convert"), "rsvg-convert"].find(
  (bin) => spawnSync(bin, ["--version"]).status === 0,
);

// png renders an SVG file from the repository, or SVG markup passed as svg, into site/dist with librsvg.
function png(path, width, height, { file, svg }) {
  if (!RSVG) throw new Error("rsvg-convert is required to render the OpenGraph cards and icons (install librsvg).");
  const out = join(OUT, path);
  mkdirSync(dirname(out), { recursive: true });
  const run = spawnSync(RSVG, ["-w", `${width}`, "-h", `${height}`, "-o", out, ...(file ? [join(ROOT, file)] : [])], { input: svg });
  if (run.status !== 0) throw new Error(`rsvg-convert failed on ${path}: ${run.stderr}`);
}

// ico wraps one 32 x 32 PNG in an ICO container: a 6-byte header, one 16-byte directory entry, then the PNG bytes.
function ico(image) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.writeUInt8(32, 6);
  head.writeUInt8(32, 7);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(image.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, image]);
}

function images() {
  for (const [path, file] of Object.entries(OG_CARDS)) png(path, 1200, 630, { file });
  png("favicon-32x32.png", 32, 32, { svg: rasterIcon(16) });
  png("icon-192.png", 192, 192, { svg: rasterIcon(16) });
  png("icon-512.png", 512, 512, { svg: rasterIcon(16) });
  png("apple-touch-icon.png", 180, 180, { svg: rasterIcon(0) });
  write("favicon.ico", ico(readFileSync(join(OUT, "favicon-32x32.png"))));
  write(
    "site.webmanifest",
    `${JSON.stringify(
      {
        name: "pbauth",
        short_name: "pbauth",
        description: "OAuth2, email auth and account linking for PocketBase",
        start_url: "/",
        display: "browser",
        background_color: "#ffffff",
        theme_color: "#111827",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      },
      null,
      2,
    )}\n`,
  );
}

// ---------- llms.txt, sitemap and robots ----------

function llms() {
  return `# pbauth

> Multi-provider OAuth2 (Google, Microsoft, GitHub, Apple, Hugging Face, ChatGPT), 6-digit email OTP verification and reset, 6 built-in locales (with Arabic RTL), OAuth 2.1 and MCP server support, and proof-verified account linking for PocketBase Go backends, with React components. Sign-in runs in the same tab with PKCE S256 by default, and each app idles at about 37.2 MiB of RAM.

## Docs

${DOCS.map((d) => `- [${d.title}](${ORIGIN}/docs/${d.slug}.md): ${d.description}`).join("\n")}

## Packages & Guides

- [README overview](${REPO}#readme): Go quickstart, feature matrix, and architecture summary.
- [Go plugin package](${REPO}/tree/main): Register migrations, providers, SMTP OTP, and OAuth routes.
- [OAuth 2.1 and MCP server](${REPO}/tree/main/oauth): CIMD client verification, DCR, Enterprise ID-JAG, and consent tokens.
- [React UI package (web/)](${REPO}/tree/main/web): pocketbase-auth npm package with subpath OAuth and locale exports.
- [Better Auth & Supabase benchmarks](${ORIGIN}/docs/benchmarks/): Idle Linux RAM measurements vs [Better Auth](https://better-auth.com/) and [Supabase](https://supabase.com/).

## Optional

- [Live React playground](${ORIGIN}/demo/): AuthCard, AuthPage, LinkedAccounts, OAuthConsentCard, and MCPSetupCard in your browser.
- [Static landing page](${ORIGIN}/): HeroUI interactive overview and quickstart.
- [Agent skill](${REPO}/blob/main/skills/pbauth/SKILL.md): integration checklist and zero-credential OAuth check script.
`;
}

const sitemap = (paths) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${TODAY}</lastmod></url>`).join("\n")}
</urlset>
`;

// ---------- build ----------

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
cpSync(join(import.meta.dirname, "site.css"), join(OUT, "site.css"));
cpSync(join(import.meta.dirname, "site.js"), join(OUT, "site.js"));
write("favicon.svg", `${MARK}\n`);
cpSync(join(ROOT, "docs", "assets"), join(OUT, "docs", "assets"), { recursive: true });
write("index.html", await landing());
for (const doc of DOCS) {
  write(`docs/${doc.slug}/index.html`, docPage(doc));
  const source = join(ROOT, "docs", `${doc.slug}.md`);
  write(`docs/${doc.slug}.md`, readFileSync(source, "utf8"));
}
demo();
images();
write("404.html", notFound());
write("llms.txt", llms());
write("CNAME", "pbauth.akyonlabs.com\n");
write(".nojekyll", "");
write("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
write("sitemap.xml", sitemap(["/", ...DOCS.map((d) => `/docs/${d.slug}/`), "/demo/"]));
console.log(`Built ${ORIGIN} into ${OUT}`);
