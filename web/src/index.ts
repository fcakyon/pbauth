import "./pbauth.css";

export { AuthCard, type AuthCardProps, type AuthPhase } from "./AuthCard";
export {
  AuthFeaturePanel,
  AuthPage,
  type AuthFeaturePanelProps,
  type AuthPageFeature,
  type AuthPageProps,
} from "./AuthPage";
export {
  createPBAuthClient,
  DEFAULT_COLLECTION,
  DEFAULT_PROOF_HEADER,
  DEFAULT_ROUTE_PREFIX,
  type PBAuthClientOptions,
} from "./client";
export {
  formatMessage,
  PBAuthProvider,
  registerLocale,
  resolveLocale,
  usePBAuthLocale,
  type PBAuthLocaleInput,
  type PBAuthLocalePack,
  type PBAuthLocaleProps,
  type PBAuthMessages,
  type PBAuthPartialLocalePack,
  type PBOAuthMessages,
  type PBAuthProviderProps,
  type ResolvedPBAuthLocale,
  type TextDirection,
} from "./i18n";
export { LinkedAccounts, type LinkedAccountsProps, type MergeConflict } from "./LinkedAccounts";
export { DEFAULT_REMEMBER_KEY } from "./remembered";
export { PROVIDER_LOGOS, ProviderLogo } from "./ProviderLogo";
export { PROVIDER_IDS, PROVIDER_META, toPBProvider, toProviderId, type ProviderMeta } from "./providers";
export { SocialSignIn } from "./SocialSignIn";
export type * from "./types";
