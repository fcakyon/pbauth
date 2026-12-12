export type TextDirection = "ltr" | "rtl";

/** PBAuthMessages holds all UI, OTP, redirect, and error copy for pbauth components. */
export type PBAuthMessages = {
  // Common
  or: string;
  lastUsed: string;
  tryAgain: string;
  backToSignIn: string;
  email: string;
  emailPlaceholder: string;
  name: string;
  optional: string;
  password: string;
  newPassword: string;
  showPassword: string;
  hidePassword: string;
  passwordMinLengthHelp: string;

  // AuthCard phases & titles
  signInTitle: string;
  signUpTitle: string;
  forgotPasswordTitle: string;
  forgotPasswordSubtitle: string;
  forgotPasswordLinkSubtitle: string;
  resetPasswordTitle: string;
  resetPasswordSubtitle: string;
  otpSignInTitle: string;
  otpSignInSubtitle: string;

  // AuthCard actions & links
  continueButton: string;
  signInButton: string;
  createAccountButton: string;
  forgotPasswordLink: string;
  alreadyHaveAccount: string;
  dontHaveAccount: string;
  sendResetLinkButton: string;
  sendResetCodeButton: string;
  sendSignInCodeButton: string;
  savePasswordButton: string;
  verifyCodeButton: string;
  signInWithCodeButton: string;
  signInWithPasswordLink: string;
  useOneTimeCodeLink: string;
  signingInStatus: string;
  loadingOptionsStatus: string;
  noMethodsConfigured: string;
  failedLoadMethods: string;

  // Remembered login
  continueWithProvider: string;
  continueWithProviderAs: string;
  continueAs: string;
  signInWithAnotherAccount: string;
  useAnotherAccount: string;
  useSavedAccount: string;
  signInWithGroupLabel: string;

  // Link verification & reset phases
  confirmingEmailTitle: string;
  confirmingEmailSubtitle: string;
  confirmingStatus: string;
  emailConfirmedTitle: string;
  emailConfirmedSubtitle: string;
  continueToSignIn: string;
  invalidVerifyLinkTitle: string;
  invalidVerifyLinkSubtitle: string;
  checkEmailTitle: string;
  checkEmailVerifySubtitle: string;
  checkEmailResetSubtitle: string;
  resendConfirmationButton: string;
  resendResetLinkButton: string;
  resentConfirmationStatus: string;
  resentResetLinkStatus: string;
  passwordSavedStatus: string;

  // OTP phases & field
  otpVerifyTitle: string;
  otpVerifySubtitle: string;
  otpResetTitle: string;
  otpResetSubtitle: string;
  otpLoginVerifyTitle: string;
  otpLoginVerifySubtitle: string;
  otpCodeLabel: string;
  otpCodePlaceholder: string;
  otpCodeHelp: string;
  resendCodeButton: string;
  resendCodeWaitButton: string;
  resentCodeStatus: string;
  changeEmailLink: string;

  // LinkedAccounts
  linkedAccountsTitle: string;
  linkedAccountsDescription: string;
  loadingAccountsStatus: string;
  failedLoadAccounts: string;
  connectedHeading: string;
  addSignInHeading: string;
  noAccountsYet: string;
  emailNotShared: string;
  connectedBadge: string;
  connectedOnlyTooltip: string;
  connectButton: string;
  connectAnotherButton: string;
  connectProviderAria: string;
  connectedCount: string;
  notConnected: string;
  notAvailableBadge: string;
  limitReachedBadge: string;
  unlinkButton: string;
  unlinkEllipsisButton: string;
  unlinkAria: string;
  unlinkEllipsisAria: string;
  keepButton: string;
  unlinkConfirmNote: string;
  connectedSuccess: string;
  mergedSuccess: string;
  unlinkedSuccess: string;
  mergeConfirmHeading: string;
  mergeConfirmPrompt: string;
  mergeConfirmWithButton: string;
  cancelButton: string;

  // Redirect & Error messages
  redirectCancelled: string;
  redirectExpired: string;
  redirectFailed: string;
  providerNotFinished: string;
  providerConnectFailed: string;
  unlinkFailed: string;
  wrongEmailOrPassword: string;
  emailAlreadyExists: string;
  popupBlocked: string;
  invalidEmailError: string;
  requiredFieldError: string;
  passwordTooShortError: string;
  rateLimitedError: string;
  invalidCodeError: string;
  invalidCodeOrPasswordError: string;
  accountNotVerifiedError: string;
  accountNotAuthorizedError: string;
  emailNotAllowedError: string;
  networkError: string;
  genericError: string;
  conflictAlreadyOwned: string;
  conflictWrongAccount: string;
  missingServerProof: string;
  missingSessionExpired: string;
};

/** PBOAuthMessages holds all UI and error copy for OAuth 2.1 / MCP components. */
export type PBOAuthMessages = {
  connectAnAppTitle: string;
  checkingConnectionStatus: string;
  backToHost: string;
  signInToConnectClient: string;
  signInToAppDescription: string;
  signInDefaultDescription: string;
  connectClientTitle: string;
  /** @deprecated The consent screen shows a check icon, the host and `verifiedLabel` for screen readers instead. */
  verifiedHostBadge: string;
  /** Screen reader label read before a verified client host. */
  verifiedLabel: string;
  /** Shown before a remote redirect host the client was not verified for. */
  returnsToPrefix: string;
  /** @deprecated Loopback redirects now stay inside Technical details. */
  onThisDeviceSuffix: string;
  /** @deprecated The permission list now opens with `permissionsIntro`. */
  requestedPermissionsHeading: string;
  /** Sentence before the permission list, with `{client}` as the client name. */
  permissionsIntro: string;
  signedInAs: string;
  switchAccount: string;
  cancelButton: string;
  allowButton: string;
  technicalDetailsSummary: string;
  clientIdLabel: string;
  redirectUriLabel: string;
  resourceLabel: string;
  scopesLabel: string;
  unsafeRedirectError: string;
  couldNotVerifyError: string;
  couldNotCompleteError: string;

  // ConnectedApps
  connectedAppsTitle: string;
  connectedAppsDescription: string;
  loadingConnectedAppsStatus: string;
  failedLoadConnectedApps: string;
  noAppsConnectedYet: string;
  lastUsedDate: string;
  connectedDate: string;
  revokeButton: string;
  revokeAria: string;
  revokedAccessStatus: string;
  revokeFailedError: string;

  // MCPSetupCard
  mcpSetupTitle: string;
  mcpSetupDescription: string;
  mcpDocsLinkLabel: string;
  mcpServerUrlHeading: string;
  copyUrlButton: string;
  copyButton: string;
  copiedButton: string;
  mcpClientTabsLabel: string;
  addToClaudeButton: string;
  claudeHint: string;
  openChatGPTPluginsButton: string;
  chatgptHint: string;
  publicHttpsRequiredNote: string;
  mcpUrlCopiedStatus: string;
  mcpSetupCopiedStatus: string;
  clientClaude: string;
  clientChatGPT: string;
  clientClaudeCode: string;
  clientCodex: string;
  clientVSCode: string;
  clientCursor: string;
  clientGemini: string;
  clientT3Code: string;
  snippetHintClaudeCode: string;
  snippetCopyClaudeCode: string;
  snippetHintCodex: string;
  snippetCopyCodex: string;
  snippetHintVSCode: string;
  snippetCopyVSCode: string;
  snippetHintCursor: string;
  snippetCopyCursor: string;
  snippetHintGemini: string;
  snippetCopyGemini: string;
  snippetHintT3Code: string;
  snippetCopyT3Code: string;
};

export type PBAuthLocalePack = {
  code: string;
  dir: TextDirection;
  messages: PBAuthMessages;
  oauth?: PBOAuthMessages;
};

export type PBAuthPartialLocalePack = {
  code: string;
  dir?: TextDirection;
  messages?: Partial<PBAuthMessages>;
  oauth?: Partial<PBOAuthMessages>;
};

export type PBAuthLocaleInput = string | PBAuthLocalePack;

export type ResolvedPBAuthLocale = {
  code: string;
  dir: TextDirection;
  messages: PBAuthMessages;
  oauth: PBOAuthMessages;
};

export type PBAuthLocaleProps<M = PBAuthMessages> = {
  locale?: PBAuthLocaleInput;
  dir?: TextDirection;
  messages?: Partial<M>;
};
