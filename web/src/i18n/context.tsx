import { createContext, useContext, useMemo, type ReactNode } from "react";
import { resolveLocale } from "./registry";
import type { PBAuthLocaleInput, PBAuthMessages, PBOAuthMessages, ResolvedPBAuthLocale, TextDirection } from "./types";

type PBAuthLocaleContextValue = {
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<PBAuthMessages>;
  oauth?: Partial<PBOAuthMessages>;
};

const PBAuthLocaleContext = createContext<PBAuthLocaleContextValue>({});

function mergeLocaleContext(
  base: PBAuthLocaleContextValue,
  next: {
    locale?: PBAuthLocaleInput;
    dir?: TextDirection;
    messages?: Partial<PBAuthMessages>;
    oauth?: Partial<PBOAuthMessages>;
  },
): PBAuthLocaleContextValue {
  return {
    locale: next.locale ?? base.locale,
    dir: next.dir ?? (next.locale !== undefined ? undefined : base.dir),
    messages: base.messages || next.messages ? { ...base.messages, ...next.messages } : undefined,
    oauth: base.oauth || next.oauth ? { ...base.oauth, ...next.oauth } : undefined,
  };
}

export type PBAuthProviderProps = {
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<PBAuthMessages & PBOAuthMessages>;
  children: ReactNode;
};

/** PBAuthProvider provides a default locale, text direction, and message overrides to nested pbauth components. */
export function PBAuthProvider({ locale, dir, messages, children }: PBAuthProviderProps): ReactNode {
  const outer = useContext(PBAuthLocaleContext);
  const value = useMemo<PBAuthLocaleContextValue>(
    () =>
      mergeLocaleContext(outer, {
        locale,
        dir,
        messages: messages as Partial<PBAuthMessages> | undefined,
        oauth: messages as Partial<PBOAuthMessages> | undefined,
      }),
    [outer, locale, dir, messages],
  );
  return <PBAuthLocaleContext.Provider value={value}>{children}</PBAuthLocaleContext.Provider>;
}

/** usePBAuthLocale resolves the active locale from component props, PBAuthProvider context, and English fallback. */
export function usePBAuthLocale(overrides?: {
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<PBAuthMessages>;
  oauth?: Partial<PBOAuthMessages>;
}): ResolvedPBAuthLocale {
  const ctx = useContext(PBAuthLocaleContext);
  const merged = overrides ? mergeLocaleContext(ctx, overrides) : ctx;

  return useMemo(
    () =>
      resolveLocale(merged.locale, {
        dir: merged.dir,
        messages: merged.messages,
        oauth: merged.oauth,
      }),
    [merged.locale, merged.dir, merged.messages, merged.oauth],
  );
}
