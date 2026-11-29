import "./pbauth.css";

export { AuthCard, type AuthCardProps, type AuthPhase } from "./AuthCard";
export {
  createPBAuthClient,
  DEFAULT_COLLECTION,
  DEFAULT_PROOF_HEADER,
  DEFAULT_ROUTE_PREFIX,
  type PBAuthClientOptions,
} from "./client";
export { LinkedAccounts, type MergeConflict } from "./LinkedAccounts";
export { DEFAULT_REMEMBER_KEY } from "./remembered";
export { PROVIDER_LOGOS, ProviderLogo } from "./ProviderLogo";
export { PROVIDER_IDS, PROVIDER_META, toPBProvider, toProviderId, type ProviderMeta } from "./providers";
export { SocialSignIn } from "./SocialSignIn";
export type * from "./types";
