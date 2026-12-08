import type { ReactNode } from "react";
import { formatMessage, usePBAuthLocale, type PBAuthLocaleProps } from "./i18n";
import { ProviderLogo } from "./ProviderLogo";
import { PROVIDER_META } from "./providers";
import type { ProviderId, Theme } from "./types";

/**
 * SocialSignIn draws one button per provider: compact tiles in a single row on desktop (labeled up to 3, icon-only for
 * 4 to 6, wrapping 6 to 3x2 on narrow cards), or full "Continue with" buttons for one provider or `layout="labels"`.
 *
 * onSelect runs straight from the press, so a popup opened there is not blocked.
 */
export function SocialSignIn({
  providers,
  onSelect,
  layout = providers.length > 1 ? "icons" : "labels",
  theme,
  pending = null,
  disabled = false,
  label,
  locale,
  dir,
  messages,
}: {
  providers: readonly ProviderId[];
  onSelect: (provider: ProviderId) => void;
  layout?: "icons" | "labels";
  theme?: Theme;
  /** pending shows a spinner on that provider while its sign-in runs, and disables the others. */
  pending?: ProviderId | null;
  /** disabled turns off every button, or only the listed providers. */
  disabled?: boolean | readonly ProviderId[];
  label?: string;
} & PBAuthLocaleProps): ReactNode {
  const { dir: resolvedDir, messages: m } = usePBAuthLocale({ locale, dir, messages });
  if (!providers.length) return null;
  // A lone provider always gets its full name, since a single icon tile would read as decoration.
  const mode = providers.length === 1 ? "labels" : layout;
  const showCompactLabel = mode === "icons" && providers.length <= 3;
  const groupLabel = label ?? m.signInWithGroupLabel;
  return (
    <div className={`pbauth pbauth-social pbauth-social--${mode}`} data-pbauth-theme={theme} dir={resolvedDir}>
      <div className="pbauth-social__grid" role="group" aria-label={groupLabel} data-count={providers.length}>
        {providers.map((id) => {
          const meta = PROVIDER_META[id];
          const name = formatMessage(m.continueWithProvider, { provider: meta.label });
          const off = !!pending || disabled === true || (Array.isArray(disabled) && disabled.includes(id));
          return (
            <button
              key={id}
              type="button"
              className="pbauth-social__button"
              aria-label={name}
              title={name}
              aria-busy={pending === id || undefined}
              disabled={off}
              onClick={() => onSelect(id)}
            >
              {pending === id ? <span className="pbauth-spinner" aria-hidden="true" /> : <ProviderLogo provider={id} />}
              {mode === "labels" ? (
                <span className="pbauth-social__label">{name}</span>
              ) : showCompactLabel ? (
                <span className="pbauth-social__label" aria-hidden="true">
                  {meta.label}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
