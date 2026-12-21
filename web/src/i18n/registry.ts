import { en } from "./locales/en";
import type {
  PBAuthLocaleInput,
  PBAuthLocalePack,
  PBAuthMessages,
  PBAuthPartialLocalePack,
  PBOAuthMessages,
  ResolvedPBAuthLocale,
  TextDirection,
} from "./types";

const RTL_LANGS = new Set(["ar", "ckb", "dv", "fa", "he", "ps", "sd", "ug", "ur", "yi"]);
const REGISTRY = new Map<string, ResolvedPBAuthLocale>([["en", en]]);

function normalizeTag(raw: string): string {
  return raw.trim().replace(/_/g, "-").toLowerCase();
}

function primaryTag(raw: string): string {
  return normalizeTag(raw).split("-")[0] || "en";
}

function inferDir(code: string, explicit?: TextDirection): TextDirection {
  if (explicit === "ltr" || explicit === "rtl") return explicit;
  return RTL_LANGS.has(primaryTag(code)) ? "rtl" : "ltr";
}

function normalizePack(pack: PBAuthPartialLocalePack): ResolvedPBAuthLocale {
  const code = normalizeTag(pack.code) || "en";
  return {
    code,
    dir: inferDir(code, pack.dir),
    messages: { ...en.messages, ...pack.messages },
    oauth: { ...en.oauth, ...pack.oauth },
  };
}

/**
 * registerLocale registers a custom or partial locale pack by its code (e.g. "tr", "pt-BR"),
 * merging any omitted message keys onto the English fallback.
 */
export function registerLocale(pack: PBAuthPartialLocalePack): PBAuthLocalePack {
  const merged = normalizePack(pack);
  REGISTRY.set(merged.code, merged);
  return merged;
}

/** resolveLocale resolves a locale tag or pack object and merges optional dir/message overrides onto English fallback. */
export function resolveLocale(
  locale?: PBAuthLocaleInput,
  overrides?: {
    dir?: TextDirection;
    messages?: Partial<PBAuthMessages>;
    oauth?: Partial<PBOAuthMessages>;
  },
): ResolvedPBAuthLocale {
  let base: ResolvedPBAuthLocale = en;
  if (typeof locale === "object" && locale !== null) {
    base = normalizePack(locale);
  } else if (typeof locale === "string" && locale.trim()) {
    const normalized = normalizeTag(locale);
    base = REGISTRY.get(normalized) ?? REGISTRY.get(primaryTag(normalized)) ?? en;
  }

  return {
    code: base.code,
    dir: overrides?.dir ?? base.dir,
    messages: overrides?.messages
      ? { ...en.messages, ...base.messages, ...overrides.messages }
      : { ...en.messages, ...base.messages },
    oauth: overrides?.oauth ? { ...en.oauth, ...base.oauth, ...overrides.oauth } : { ...en.oauth, ...base.oauth },
  };
}
