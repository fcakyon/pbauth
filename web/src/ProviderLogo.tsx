import { memo, type CSSProperties, type ReactNode } from "react";
import appleDark from "./logos/apple-dark.svg?raw";
import appleLight from "./logos/apple-light.svg?raw";
import chatgptColor from "./logos/chatgpt-color.svg?raw";
import chatgptDark from "./logos/chatgpt-dark.svg?raw";
import chatgptLight from "./logos/chatgpt-light.svg?raw";
import githubDark from "./logos/github-dark.svg?raw";
import githubLight from "./logos/github-light.svg?raw";
import google from "./logos/google.svg?raw";
import huggingface from "./logos/huggingface.svg?raw";
import microsoft from "./logos/microsoft.svg?raw";
import { toProviderId } from "./providers";
import type { ProviderId, Theme } from "./types";

/** Logo is one full-color SVG mark, or a light and dark variant of a mono mark with an optional brand-colored one. */
export type Logo = { color: string } | { light: string; dark: string; brand?: string };

/** PROVIDER_LOGOS holds each provider's SVG markup: one full-color mark, or a light and dark variant of a mono mark. */
export const PROVIDER_LOGOS: Readonly<Record<ProviderId, Logo>> = {
  google: { color: google },
  microsoft: { color: microsoft },
  huggingface: { color: huggingface },
  github: { light: githubLight, dark: githubDark },
  apple: { light: appleLight, dark: appleDark },
  chatgpt: { light: chatgptLight, dark: chatgptDark, brand: chatgptColor },
};

const variant = (markup: string, name: "light" | "dark") =>
  markup.replace("<svg ", `<svg class="pbauth-logo__${name}" `);

/** AUTO_MARKUP caches the combined light and dark markup that the "auto" theme draws for each mono logo. */
const AUTO_MARKUP = new WeakMap<Logo, string>();

function autoMarkup(logo: { light: string; dark: string }): string {
  let markup = AUTO_MARKUP.get(logo);
  if (markup === undefined) {
    markup = variant(logo.light, "light") + variant(logo.dark, "dark");
    AUTO_MARKUP.set(logo, markup);
  }
  return markup;
}

/**
 * InlineLogo draws a logo's SVG markup inline. A mono mark follows `theme`: "light" and "dark" draw that variant only,
 * while "auto" or no theme draws both and lets the nearest pbauth theme tokens show the right one.
 */
export const InlineLogo = memo(function InlineLogo({
  logo,
  theme,
  colorMode = "theme",
  size,
  className,
}: {
  logo: Logo;
  theme?: Theme;
  colorMode?: "theme" | "brand";
  size?: number;
  className?: string;
}): ReactNode {
  const isColor = "color" in logo;
  const markup = isColor
    ? logo.color
    : colorMode === "brand" && logo.brand
      ? logo.brand
      : theme === "light" || theme === "dark"
        ? logo[theme]
        : autoMarkup(logo);
  const style: CSSProperties | undefined = size ? { inlineSize: size, blockSize: size } : undefined;
  return (
    <span
      className={`pbauth-logo${className ? ` ${className}` : ""}${isColor ? " pbauth-logo--color" : ""}`}
      data-pbauth-theme={theme === "auto" ? "auto" : undefined}
      style={style}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
});

/**
 * ProviderLogo draws a provider mark inline, so it needs no network and renders crisp at any size.
 *
 * Mono marks (GitHub, Apple, ChatGPT) follow `theme` like InlineLogo. `colorMode="brand"` draws ChatGPT's green mark on
 * every theme.
 */
export function ProviderLogo({
  provider,
  theme,
  colorMode = "theme",
  size,
  className,
}: {
  provider: ProviderId | string;
  theme?: Theme;
  colorMode?: "theme" | "brand";
  size?: number;
  className?: string;
}): ReactNode {
  const id = toProviderId(provider);
  if (!id) return null;
  return (
    <InlineLogo
      logo={PROVIDER_LOGOS[id]}
      theme={theme}
      colorMode={colorMode}
      size={size}
      className={`pbauth-logo--${id}${className ? ` ${className}` : ""}`}
    />
  );
}
