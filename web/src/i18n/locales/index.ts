import { registerLocale } from "../registry";
import type { PBAuthLocalePack } from "../types";
import { ar } from "./ar";
import { de } from "./de";
import { en } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { tr } from "./tr";

export { ar, de, en, es, fr, tr };

export const BUILTIN_LOCALES: readonly PBAuthLocalePack[] = [en, tr, ar, es, fr, de];

/** registerBuiltInLocales registers all 6 built-in locale packs (en, tr, ar, es, fr, de) by code. */
export function registerBuiltInLocales(): void {
  for (const pack of BUILTIN_LOCALES) {
    registerLocale(pack);
  }
}

registerBuiltInLocales();
