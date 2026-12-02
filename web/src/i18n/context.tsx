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

export type PBAuthProviderProps = {
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<PBAuthMessages & PBOAuthMessages>;
  children: ReactNode;
};

/** PBAuthProvider provides a default locale, text direction, and message overrides to nested pbauth components. */
export function PBAuthProvider({ locale, dir, messages, children }: PBAuthProviderProps): ReactNode {
  const value = useMemo<PBAuthLocaleContextValue>(
    () => ({
      locale,
      dir,
      messages: messages as Partial<PBAuthMessages> | undefined,
      oauth: messages as Partial<PBOAuthMessages> | undefined,
    }),
    [locale, dir, messages],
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
  const effectiveLocale = overrides?.locale ?? ctx.locale;
  const effectiveDir = overrides?.dir ?? (overrides?.locale !== undefined ? undefined : ctx.dir);
  const ctxMessages = ctx.messages;
  const ctxOAuth = ctx.oauth;
  const overMessages = overrides?.messages;
  const overOAuth = overrides?.oauth;

  return useMemo(() => {
    const mergedMessages = ctxMessages || overMessages ? { ...ctxMessages, ...overMessages } : undefined;
    const mergedOAuth = ctxOAuth || overOAuth ? { ...ctxOAuth, ...overOAuth } : undefined;
    return resolveLocale(effectiveLocale, {
      dir: effectiveDir,
      messages: mergedMessages,
      oauth: mergedOAuth,
    });
  }, [effectiveLocale, effectiveDir, ctxMessages, overMessages, ctxOAuth, overOAuth]);
}
