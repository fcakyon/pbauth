import type { CSSProperties, ReactNode } from "react";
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

type Logo = { color: string } | { light: string; dark: string; brand?: string };

/** PROVIDER_LOGOS holds each provider's SVG markup: one full-color mark, or a light and dark variant of a mono mark. */
export const PROVIDER_LOGOS: Readonly<Record<ProviderId, Logo>> = {
  google: { color: google },
  microsoft: { color: microsoft },
  huggingface: { color: huggingface },
  github: { light: githubLight, dark: githubDark },
  apple: { light: appleLight, dark: appleDark },
  chatgpt: { light: chatgptLight, dark: chatgptDark, brand: chatgptColor },
};

const variant = (markup: string, name: "light" | "dark") => markup.replace("<svg ", `<svg class="pbauth-logo__${name}" `);

/**
 * ProviderLogo draws a provider mark inline, so it needs no network and renders crisp at any size.
 *
 * Mono marks (GitHub, Apple, ChatGPT) follow `theme`: "light" and "dark" draw that variant only, while "auto" or no
 * theme draws both and lets the nearest pbauth theme tokens show the right one. `colorMode="brand"` draws ChatGPT's
 * green mark on every theme.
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
  const logo = PROVIDER_LOGOS[id];
  const markup =
    "color" in logo
      ? logo.color
      : colorMode === "brand" && logo.brand
        ? logo.brand
        : theme === "light" || theme === "dark"
          ? logo[theme]
          : variant(logo.light, "light") + variant(logo.dark, "dark");
  const style: CSSProperties | undefined = size ? { inlineSize: size, blockSize: size } : undefined;
  return (
    <span
      className={`pbauth-logo pbauth-logo--${id}${className ? ` ${className}` : ""}`}
      data-pbauth-theme={theme === "auto" ? "auto" : undefined}
      style={style}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}
