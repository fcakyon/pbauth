import type { ReactNode } from "react";
import { usePBAuthLocale, type TextDirection } from "./i18n";
import type { Theme } from "./types";

const CHECK_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

const LOCK_ICON = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
);

export type AuthPageProps = {
  children: ReactNode;
  aside?: ReactNode;
  legal?: ReactNode;
  theme?: Theme;
  dir?: TextDirection;
  className?: string;
};

/**
 * AuthPage centers an auth card on a quiet backdrop with page-level legal copy below it and an optional split-screen
 * feature panel that hides automatically on narrow screens.
 */
export function AuthPage({ children, aside, legal, theme = "auto", dir, className }: AuthPageProps): ReactNode {
  const { dir: resolvedDir } = usePBAuthLocale({ dir });
  return (
    <div
      className={`pbauth pbauth-page${aside ? " pbauth-page--split" : ""}${className ? ` ${className}` : ""}`}
      data-pbauth-theme={theme}
      dir={resolvedDir}
    >
      <div className="pbauth-page__layout">
        <main className="pbauth-page__main">
          <div className="pbauth-page__center">{children}</div>
          {legal ? <div className="pbauth-page__legal">{legal}</div> : null}
        </main>
        {aside ? <aside className="pbauth-page__panel">{aside}</aside> : null}
      </div>
    </div>
  );
}

export type AuthPageFeature = {
  icon?: ReactNode;
  text: ReactNode;
};

export type AuthFeaturePanelProps = {
  title: ReactNode;
  accentTitle?: ReactNode;
  badge?: ReactNode;
  badgeIcon?: ReactNode | false;
  features?: readonly AuthPageFeature[];
  trust?: ReactNode;
  trustIcon?: ReactNode | false;
  children?: ReactNode;
};

/** AuthFeaturePanel renders a compact headline, highlight pill, benefit list, and trust note inside AuthPage. */
export function AuthFeaturePanel({
  title,
  accentTitle,
  badge,
  badgeIcon,
  features,
  trust,
  trustIcon,
  children,
}: AuthFeaturePanelProps): ReactNode {
  return (
    <div className="pbauth-panel">
      <h2 className="pbauth-panel__title">
        {title}
        {accentTitle ? (
          <>
            <br />
            <span className="pbauth-panel__accent">{accentTitle}</span>
          </>
        ) : null}
      </h2>
      {badge ? (
        <p className="pbauth-panel__pill">
          {badgeIcon === false ? null : (badgeIcon ?? CHECK_ICON)}
          <span>{badge}</span>
        </p>
      ) : null}
      {features?.length ? (
        <ul className="pbauth-panel__list">
          {features.map((item, idx) => (
            <li key={idx}>
              {item.icon ?? CHECK_ICON}
              <span>{item.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {children}
      {trust ? (
        <p className="pbauth-panel__trust">
          {trustIcon === false ? null : (trustIcon ?? LOCK_ICON)}
          <span>{trust}</span>
        </p>
      ) : null}
    </div>
  );
}
