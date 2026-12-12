package pbauth

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"strings"
	"time"

	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/auth"
	"github.com/pocketbase/pocketbase/tools/hook"
	"github.com/pocketbase/pocketbase/tools/types"
)

const (
	defaultCollection        = "users"
	defaultRoutePrefix       = "/api/auth"
	defaultProofHeader       = "X-Account-Proof"
	defaultPBProofHeader     = "X-PBAuth-Account-Proof"
	defaultProofSecretSuffix = "pbauth-account-proof"
	defaultProofTTL          = 5 * time.Minute
	defaultAppleRefreshCron  = "0 3 * * 0"

	oauthRequestEventKey = "__pbauth_oauth_event__"
)

// Config configures pbauth's OAuth2 providers, email/password policy, multi-account
// linking routes, and lifecycle callbacks. Zero value defaults work out of the box.
type Config struct {
	// Collection is the auth collection name to manage. Defaults to "users".
	Collection string

	// AllowedProviders restricts active OAuth2 providers by canonical key
	// ("google", "microsoft", "github", "apple", "huggingface", "chatgpt")
	// or PocketBase provider name ("oidc", "oidc2", etc.). Empty allows all 6.
	AllowedProviders []string

	// Providers overrides env-based provider discovery. Leave nil to load from
	// environment variables via ProvidersFromEnv.
	Providers []core.OAuth2ProviderConfig

	// MaxPerProvider optionally caps how many identities of a given provider
	// one user may connect. Nil means unlimited per provider.
	MaxPerProvider map[string]int

	// EmailAuth configures PocketBase email/password sign-in, signup,
	// verification, password reset, and email-change rules.
	EmailAuth EmailAuthConfig

	// SessionDuration overrides the auth collection's AuthToken duration when > 0.
	SessionDuration time.Duration

	// RoutePrefix is the base path for pbauth endpoints. Defaults to "/api/auth".
	RoutePrefix string

	// ExposeMethodsRoute mounts public GET <RoutePrefix>/methods when true.
	ExposeMethodsRoute bool

	// ProofHeaders lists request headers that trigger account-proof mode during
	// OAuth2 exchange. Defaults to []string{"X-Account-Proof", "X-PBAuth-Account-Proof"}.
	ProofHeaders []string

	// ProofSecretSuffix is appended to the user's tokenKey when signing proof JWTs.
	// Defaults to "pbauth-account-proof".
	ProofSecretSuffix string

	// ProofTTL controls proof JWT validity. Defaults to 5 minutes.
	ProofTTL time.Duration

	// AllowEmail optionally gates which email addresses may sign up, sign in
	// via OAuth2, or request verification and password-reset emails.
	AllowEmail func(email string) bool

	// IsAuthorizedUser optionally rejects sessions and sign-ins for disabled or
	// disallowed user records.
	IsAuthorizedUser func(record *core.Record) bool

	// AllowExistingUnlinkedEmailMatch allows OAuth2 sign-in to auto-link when
	// an existing user with that email has zero _externalAuths rows yet.
	AllowExistingUnlinkedEmailMatch bool

	// AllowUnlinkLastWhenPasswordSet allows unlinking the final OAuth2 identity
	// if password auth is enabled and the user has a verified email and password hash.
	AllowUnlinkLastWhenPasswordSet bool

	// OnBeforeOAuthCreate runs on brand-new OAuth2 signups (when no linked identity
	// or matching user record exists) after AllowEmail passes. The returned map
	// populates e.CreateData before PocketBase creates the user record.
	OnBeforeOAuthCreate func(e *core.RecordAuthWithOAuth2RequestEvent) (map[string]any, error)

	// OnAccountProof runs when issuing an account-linking proof JWT. Extra claims
	// are merged into the signed proof JWT (excluding reserved keys) and extraMeta
	// is merged into the auth response meta (excluding reserved keys).
	OnAccountProof func(e *core.RecordAuthWithOAuth2RequestEvent, owner *core.Record) (extraClaims map[string]any, extraMeta map[string]any, err error)

	// OnAccountConnect runs inside POST <RoutePrefix>/accounts/connect's SQL
	// transaction right after saving the _externalAuths record and enforcing
	// MaxPerProvider. Returning an error rolls back the transaction.
	OnAccountConnect func(tx core.App, canonical *core.Record, claims map[string]any, extra json.RawMessage) error

	// OnUserSync runs after OAuth2 sign-in commits the user and _externalAuths
	// record, before the auth response is serialized.
	OnUserSync func(app core.App, record *core.Record, oauthUser *auth.AuthUser, isNew bool) error

	// OnOAuthSuccess runs after OnUserSync on non-proof OAuth2 sign-ins.
	OnOAuthSuccess func(e *core.RecordAuthWithOAuth2RequestEvent) error

	// OnMerge merges other into current inside POST <RoutePrefix>/accounts/connect
	// when merge=true. If nil, connecting an identity owned by another user returns 409 Conflict.
	OnMerge func(txApp core.App, current, other *core.Record) (*core.Record, error)

	// DisableCOOPMiddleware skips setting Cross-Origin-Opener-Policy headers.
	DisableCOOPMiddleware bool

	// AppleRefreshCron sets the cron schedule for rotating Apple ES256 client secrets.
	// Defaults to "0 3 * * 0". Set "-" or "disabled" to disable.
	AppleRefreshCron string
}

func (c Config) collectionName() string {
	if name := strings.TrimSpace(c.Collection); name != "" {
		return name
	}
	return defaultCollection
}

func (c Config) routePrefix() string {
	p := strings.TrimSpace(c.RoutePrefix)
	if p == "" {
		return defaultRoutePrefix
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return strings.TrimRight(p, "/")
}

func (c Config) proofHeaders() []string {
	if len(c.ProofHeaders) > 0 {
		return c.ProofHeaders
	}
	return []string{defaultProofHeader, defaultPBProofHeader}
}

func (c Config) proofSecretSuffix() string {
	if c.ProofSecretSuffix != "" {
		return c.ProofSecretSuffix
	}
	return defaultProofSecretSuffix
}

func (c Config) proofTTL() time.Duration {
	if c.ProofTTL > 0 {
		return c.ProofTTL
	}
	return defaultProofTTL
}

func (c Config) appleRefreshCron() string {
	if strings.TrimSpace(c.AppleRefreshCron) == "" {
		return defaultAppleRefreshCron
	}
	return strings.TrimSpace(c.AppleRefreshCron)
}

func (c Config) isProviderAllowed(pbProvider string) bool {
	if len(c.AllowedProviders) == 0 {
		return true
	}
	target := CanonicalProviderKey(pbProvider)
	for _, allowed := range c.AllowedProviders {
		if CanonicalProviderKey(allowed) == target {
			return true
		}
	}
	return false
}

func (c Config) maxPerProviderFor(pbProvider string) (int, bool) {
	if len(c.MaxPerProvider) == 0 {
		return 0, false
	}
	target := CanonicalProviderKey(pbProvider)
	for k, v := range c.MaxPerProvider {
		if CanonicalProviderKey(k) == target && v >= 0 {
			return v, true
		}
	}
	return 0, false
}

func normalizeMaxPerProvider(in map[string]int) map[string]int {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]int, len(in))
	for k, v := range in {
		if v >= 0 {
			out[CanonicalProviderKey(k)] = v
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (c Config) appliedSettingsStoreKey() string {
	return "__pbauth_settings_applied_" + c.collectionName()
}

func (c Config) appliedProvidersStoreKey() string {
	return "__pbauth_providers_applied_" + c.collectionName()
}

// Register binds all pbauth OAuth2, email-auth, account-linking, COOP, and cron hooks onto app.
func Register(app core.App, cfg Config) {
	colName := cfg.collectionName()

	bindEmailAuthHooks(app, cfg)
	bindAccountDeleteGuard(app, cfg)

	app.OnRecordAuthWithOAuth2Request(colName).Bind(&hook.Handler[*core.RecordAuthWithOAuth2RequestEvent]{
		Priority: -10,
		Func: func(e *core.RecordAuthWithOAuth2RequestEvent) error {
			return handleOAuth2Request(e, cfg)
		},
	})

	app.OnRecordAuthRequest(colName).Bind(&hook.Handler[*core.RecordAuthRequestEvent]{
		Priority: -10,
		Func: func(e *core.RecordAuthRequestEvent) error {
			if raw := e.RequestEvent.Get(oauthRequestEventKey); raw != nil {
				e.RequestEvent.Set(oauthRequestEventKey, nil)
				if oauthEvent, ok := raw.(*core.RecordAuthWithOAuth2RequestEvent); ok && oauthEvent != nil {
					if err := finalizeOAuth2Login(e, oauthEvent, cfg); err != nil {
						return err
					}
				}
			}
			if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Record) {
				return e.ForbiddenError("This account is not authorized to sign in.", nil)
			}
			return e.Next()
		},
	})

	cronExpr := cfg.appleRefreshCron()
	if cronExpr != "" && cronExpr != "-" && !strings.EqualFold(cronExpr, "disabled") {
		app.Cron().Add("pbauthAppleSecretRefresh_"+colName, cronExpr, func() {
			if err := refreshAppleClientSecret(app, cfg); err != nil {
				app.Logger().Error("Failed to refresh Apple OAuth2 client secret", "error", err)
			}
		})
	}

	app.OnServe().BindFunc(func(se *core.ServeEvent) error {
		if !se.App.Store().Has(cfg.appliedSettingsStoreKey()) {
			applyProvidersToo := !se.App.Store().Has(cfg.appliedProvidersStoreKey())
			if err := applySettingsInternal(se.App, cfg, applyProvidersToo); err != nil {
				return err
			}
		}

		if cfg.IsAuthorizedUser != nil {
			se.Router.Bind(&hook.Handler[*core.RequestEvent]{
				Id:       "pbauthRequireAuthorizedUser_" + colName,
				Priority: apis.DefaultLoadAuthTokenMiddlewarePriority + 1,
				Func: func(e *core.RequestEvent) error {
					if e.Auth != nil && !e.Auth.IsSuperuser() && e.Auth.Collection().Name == colName {
						if !cfg.IsAuthorizedUser(e.Auth) {
							e.Auth = nil
						}
					}
					return e.Next()
				},
			})
		}

		if !cfg.DisableCOOPMiddleware {
			se.Router.Bind(&hook.Handler[*core.RequestEvent]{
				Id:       "pbauthCOOP_" + colName,
				Priority: apis.DefaultSecurityHeadersMiddlewarePriority + 1,
				Func: func(e *core.RequestEvent) error {
					policy := "same-origin-allow-popups"
					if e.Request.URL.Path == "/api/oauth2-redirect" {
						policy = "unsafe-none"
					}
					e.Response.Header().Set("Cross-Origin-Opener-Policy", policy)
					return e.Next()
				},
			})
		}

		registerRedirectRoutes(se, cfg)
		registerAccountRoutes(se.Router, cfg)
		registerOTPRoutes(se.Router, cfg)
		return se.Next()
	})
}

// ApplySettings applies the _externalAuths schema update, SMTP/rate-limit settings,
// auth collection rules (email/password, signup, verification, session duration),
// and OAuth2 provider configurations.
func ApplySettings(app core.App, cfg Config) error {
	return applySettingsInternal(app, cfg, true)
}

func applySettingsInternal(app core.App, cfg Config, withProviders bool) error {
	if err := ApplyExternalAuthsSchema(app); err != nil {
		return err
	}
	if err := ApplySMTPFromEnv(app); err != nil {
		return err
	}
	if err := ensureOAuthRateLimitRules(app, cfg); err != nil {
		return err
	}

	col, err := app.FindCollectionByNameOrId(cfg.collectionName())
	if err != nil {
		return err
	}

	col.PasswordAuth.Enabled = cfg.EmailAuth.Enabled
	if cfg.EmailAuth.Enabled && len(col.PasswordAuth.IdentityFields) == 0 {
		col.PasswordAuth.IdentityFields = []string{core.FieldNameEmail}
	}

	if cfg.EmailAuth.Enabled && cfg.EmailAuth.AllowSignup {
		col.CreateRule = types.Pointer("")
	} else {
		col.CreateRule = types.Pointer("@request.context = 'oauth2'")
	}

	if cfg.EmailAuth.DisableEmailVerification {
		col.AuthRule = types.Pointer("")
	} else {
		col.AuthRule = types.Pointer("verified = true")
	}

	if pw, ok := col.Fields.GetByName(core.FieldNamePassword).(*core.PasswordField); ok && pw != nil {
		pw.Min = cfg.EmailAuth.effectiveMinPasswordLength()
	}

	col.OTP.Enabled = cfg.EmailAuth.EnablePasswordlessOTP
	col.OTP.Length = cfg.EmailAuth.effectiveOTPLength()
	col.OTP.Duration = cfg.EmailAuth.effectiveOTPDurationSeconds()

	if cfg.SessionDuration > 0 {
		dur := int64(cfg.SessionDuration.Seconds())
		if dur < 10 {
			dur = 10
		}
		if dur > 94670856 {
			dur = 94670856
		}
		col.AuthToken.Duration = dur
	}

	if withProviders {
		if err := applyProvidersToCollection(col, cfg); err != nil {
			return err
		}
		app.Store().Set(cfg.appliedProvidersStoreKey(), true)
	}

	if err := app.Save(col); err != nil {
		return err
	}

	app.Store().Set(cfg.appliedSettingsStoreKey(), true)
	return nil
}

// ApplyProviders resolves configured OAuth2 providers (from cfg.Providers or
// ProvidersFromEnv when cfg.Providers is nil), filters by cfg.AllowedProviders,
// and saves them on the target auth collection.
func ApplyProviders(app core.App, cfg Config) error {
	col, err := app.FindCollectionByNameOrId(cfg.collectionName())
	if err != nil {
		return err
	}
	if err := applyProvidersToCollection(col, cfg); err != nil {
		return err
	}
	if err := app.Save(col); err != nil {
		return err
	}
	app.Store().Set(cfg.appliedProvidersStoreKey(), true)
	return nil
}

func applyProvidersToCollection(col *core.Collection, cfg Config) error {
	var providers []core.OAuth2ProviderConfig
	if cfg.Providers != nil {
		providers = cfg.Providers
	} else {
		var err error
		providers, err = ProvidersFromEnv()
		if err != nil {
			return err
		}
	}
	filtered := filterAllowedProviders(providers, cfg.AllowedProviders)
	col.OAuth2.Providers = filtered
	col.OAuth2.Enabled = len(filtered) > 0
	return nil
}

func handleOAuth2Request(e *core.RecordAuthWithOAuth2RequestEvent, cfg Config) error {
	// Never trust client-supplied CreateData fields on OAuth2 signup.
	e.CreateData = nil

	if e.OAuth2User == nil || !cfg.isProviderAllowed(e.ProviderName) {
		return e.ForbiddenError("This sign-in provider is not enabled.", nil)
	}

	if hasProofHeader(e.Request, cfg.proofHeaders()) {
		return handleAccountProof(e, cfg)
	}

	identity, err := e.App.FindFirstExternalAuthByExpr(dbx.HashExp{
		"collectionRef": e.Collection.Id,
		"provider":      e.ProviderName,
		"providerId":    e.OAuth2User.Id,
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	if e.Auth != nil && (identity == nil || identity.RecordRef() != e.Auth.Id) {
		return e.BadRequestError("Connect this sign-in account from your profile settings.", nil)
	}

	if identity != nil {
		owner, err := e.App.FindRecordById(e.Collection.Id, identity.RecordRef())
		if err != nil {
			return err
		}
		if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(owner) {
			return e.ForbiddenError("This account is not authorized to sign in.", nil)
		}
		if cfg.AllowEmail != nil && !cfg.AllowEmail(owner.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
	} else {
		if cfg.AllowEmail != nil && !cfg.AllowEmail(e.OAuth2User.Email) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		if e.Record != nil {
			// PocketBase found an existing user by email. Reject silent email-collision linking
			// whenever the user already has any external auth, or unless explicitly enabled.
			links, err := e.App.FindAllExternalAuthsByRecord(e.Record)
			if err != nil {
				return err
			}
			if len(links) > 0 || !cfg.AllowExistingUnlinkedEmailMatch {
				return e.BadRequestError("Sign in to your existing account, then connect this provider in profile settings.", nil)
			}
			if cfg.IsAuthorizedUser != nil {
				candidate := e.Record
				if !e.Record.Verified() && strings.EqualFold(e.Record.Email(), e.OAuth2User.Email) {
					// First-time OAuth2 login verifies this email on commit inside finalizeOAuth2Login.
					candidate = e.Record.Fresh()
					candidate.SetVerified(true)
				}
				if !cfg.IsAuthorizedUser(candidate) {
					return e.ForbiddenError("This account is not authorized to sign in.", nil)
				}
			}
			if !e.Record.Verified() && strings.EqualFold(e.Record.Email(), e.OAuth2User.Email) {
				e.OAuth2User.Email = e.Record.Email()
			}
		} else if cfg.OnBeforeOAuthCreate != nil {
			createData, err := cfg.OnBeforeOAuthCreate(e)
			if err != nil {
				return err
			}
			e.CreateData = createData
		}
	}

	e.RequestEvent.Set(oauthRequestEventKey, e)
	return e.Next()
}

func finalizeOAuth2Login(authEvent *core.RecordAuthRequestEvent, oauthEvent *core.RecordAuthWithOAuth2RequestEvent, cfg Config) error {
	// PocketBase saved the record inside its OAuth2 transaction without refreshing
	// Original, so reload it. Saving against a stale Original looks like a verified
	// upgrade, which deletes the new link and invalidates the issued token.
	record, err := authEvent.App.FindRecordById(authEvent.Collection, authEvent.Record.Id)
	if err != nil {
		return err
	}
	record.SetVerified(true)

	link, err := authEvent.App.FindFirstExternalAuthByExpr(dbx.HashExp{
		"collectionRef": authEvent.Collection.Id,
		"provider":      oauthEvent.ProviderName,
		"providerId":    oauthEvent.OAuth2User.Id,
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if link != nil {
		rawEmail := oauthEvent.OAuth2User.Email
		email := strings.TrimSpace(rawEmail)
		if email != "" {
			if rawEmail != email {
				oauthEvent.OAuth2User.Email = email
				if meta, ok := authEvent.Meta.(map[string]any); ok && meta != nil {
					meta["email"] = email
				}
			}
			if link.GetString("email") != email {
				link.Set("email", email)
				if err := authEvent.App.Save(link); err != nil {
					return err
				}
			}
		} else if savedEmail := strings.TrimSpace(link.GetString("email")); savedEmail != "" {
			oauthEvent.OAuth2User.Email = savedEmail
			if meta, ok := authEvent.Meta.(map[string]any); ok && meta != nil {
				meta["email"] = savedEmail
			}
		} else if rawEmail != "" {
			oauthEvent.OAuth2User.Email = ""
			if meta, ok := authEvent.Meta.(map[string]any); ok && meta != nil {
				meta["email"] = ""
			}
		}
	}

	if cfg.OnUserSync != nil {
		if err := cfg.OnUserSync(authEvent.App, record, oauthEvent.OAuth2User, oauthEvent.IsNewRecord); err != nil {
			return err
		}
	}
	if !reflect.DeepEqual(record.Original().FieldsData(), record.FieldsData()) {
		if err := authEvent.App.Save(record); err != nil {
			return err
		}
		// A save that changes the email or password rotates the token key, so mint the token again.
		if authEvent.Token, err = record.NewAuthToken(); err != nil {
			return err
		}
	}
	authEvent.Record = record
	oauthEvent.Record = record

	if cfg.OnOAuthSuccess != nil {
		if err := cfg.OnOAuthSuccess(oauthEvent); err != nil {
			return err
		}
	}

	return nil
}

func hasProofHeader(r *http.Request, headers []string) bool {
	if r == nil {
		return false
	}
	for _, name := range headers {
		val := strings.TrimSpace(r.Header.Get(name))
		if val == "" || val == "0" || strings.EqualFold(val, "false") {
			continue
		}
		return true
	}
	return false
}
