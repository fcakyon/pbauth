import type { PBProviderId, ProviderId } from "./types";

/** ProviderMeta is how the UI names a provider and how PocketBase signs in with it. */
export type ProviderMeta = {
  id: ProviderId;
  label: string;
  pb: PBProviderId;
  scopes: readonly string[];
  /** selectAccount asks the provider to show its account chooser on every sign-in. */
  selectAccount: boolean;
};

/** PROVIDER_META lists the providers in the order the UI shows them. */
export const PROVIDER_META: Readonly<Record<ProviderId, ProviderMeta>> = {
  google: { id: "google", label: "Google", pb: "google", scopes: ["openid", "email", "profile"], selectAccount: true },
  microsoft: {
    id: "microsoft",
    label: "Microsoft",
    pb: "microsoft",
    scopes: ["openid", "email", "profile", "User.Read"],
    selectAccount: true,
  },
  github: { id: "github", label: "GitHub", pb: "github", scopes: ["read:user", "user:email"], selectAccount: false },
  apple: { id: "apple", label: "Apple", pb: "apple", scopes: ["name", "email"], selectAccount: false },
  huggingface: {
    id: "huggingface",
    label: "Hugging Face",
    pb: "oidc",
    scopes: ["openid", "email", "profile"],
    selectAccount: false,
  },
  chatgpt: { id: "chatgpt", label: "ChatGPT", pb: "oidc2", scopes: ["openid", "email", "profile"], selectAccount: false },
};

export const PROVIDER_IDS = Object.keys(PROVIDER_META) as ProviderId[];

const BY_PB = new Map<string, ProviderId>(PROVIDER_IDS.map((id) => [PROVIDER_META[id].pb, id]));

/** toProviderId reads a UI key or a PocketBase name and returns the UI key, or undefined for unknown providers. */
export const toProviderId = (key: string): ProviderId | undefined =>
  key in PROVIDER_META ? (key as ProviderId) : BY_PB.get(key);

/** toPBProvider reads a UI key or a PocketBase name and returns the PocketBase name, keeping unknown names as given. */
export const toPBProvider = (key: string): PBProviderId | string => {
  const id = toProviderId(key);
  return id ? PROVIDER_META[id].pb : key;
};

/** pbKeyed rewrites a provider-keyed map so every key is the PocketBase name, whichever form the server sent. */
export const pbKeyed = <T>(map: Record<string, T> | null | undefined): Record<string, T> =>
  Object.fromEntries(Object.entries(map ?? {}).map(([key, value]) => [toPBProvider(key), value]));
