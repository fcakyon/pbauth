package pbauth

import (
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/hook"
)

const (
	defaultMinPasswordLength = 8

	// EmailModeOTP verifies emails and resets passwords with short numeric codes.
	EmailModeOTP = "otp"
	// EmailModeLink emails confirmation and reset links to EmailAuthConfig.LinkPath.
	EmailModeLink = "link"

	defaultOTPLength      = 6
	minOTPLength          = 6
	maxOTPLength          = 10
	defaultOTPDuration    = 5 * time.Minute
	defaultOTPMaxAttempts = 5
)

// EmailAuthConfig controls PocketBase email/password authentication, signup,
// email verification, password reset, email OTP flows, and email-change rules.
type EmailAuthConfig struct {
	Enabled                  bool
	AllowSignup              bool
	DisableEmailVerification bool
	DisablePasswordReset     bool
	AllowEmailChange         bool
	MinPasswordLength        int

	// VerificationMode selects "otp" (default) or "link" for email verification.
	VerificationMode string
	// PasswordResetMode selects "otp" (default) or "link" for password resets.
	PasswordResetMode string
	// EnablePasswordlessOTP turns on PocketBase's passwordless email OTP sign-in.
	EnablePasswordlessOTP bool
	// OTPLength sets the numeric code length (default 6, clamped to 6..10).
	OTPLength int
	// OTPDuration sets how long verification/reset/login OTPs remain valid (default 5m).
	OTPDuration time.Duration
	// OTPMaxAttempts limits failed verification/reset code attempts per OTP before invalidating it (default 5).
	OTPMaxAttempts int
	// LocaleFromRequest optionally resolves a BCP-47 locale tag from the HTTP request;
	// defaults to the primary subtag of Accept-Language, then "en".
	LocaleFromRequest func(*http.Request) string
	// RenderEmail optionally overrides pbauth's localized code and link emails.
	// Return ok=false to fall back to pbauth's built-in localized template.
	RenderEmail func(EmailTemplateContext) (subject, html, text string, ok bool)
	// Theme sets the logo and colors of every auth email pbauth sends.
	Theme EmailTheme
	// LinkPath is the app page, relative to Meta.AppURL, that reads ?verify=,
	// ?reset= and ?email-change= tokens from email links (default "/").
	LinkPath string
}

// MethodsInfo is the public authentication capability payload returned by
// PublicMethods and GET <RoutePrefix>/methods.
type MethodsInfo struct {
	Providers         map[string]bool `json:"providers"`
	EmailPassword     bool            `json:"email_password"`
	Signup            bool            `json:"signup"`
	EmailVerification bool            `json:"email_verification"`
	PasswordReset     bool            `json:"password_reset"`
	VerificationMode  string          `json:"verification_mode"`
	PasswordResetMode string          `json:"password_reset_mode"`
	OTPLogin          bool            `json:"otp_login"`
	OTPLength         int             `json:"otp_length"`
	MinPasswordLength int             `json:"min_password_length"`
	MaxPerProvider    map[string]int  `json:"max_per_provider,omitempty"`
}

// EmailAuthFromEnv loads EmailAuthConfig from PBAUTH_* environment variables.
func EmailAuthFromEnv() EmailAuthConfig {
	minLen := 0
	if raw := strings.TrimSpace(os.Getenv("PBAUTH_MIN_PASSWORD_LENGTH")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			minLen = parsed
		}
	}
	otpLen := 0
	if raw := strings.TrimSpace(os.Getenv("PBAUTH_OTP_LENGTH")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			otpLen = parsed
		}
	}
	var otpDur time.Duration
	if raw := strings.TrimSpace(os.Getenv("PBAUTH_OTP_DURATION_SECONDS")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			otpDur = time.Duration(parsed) * time.Second
		}
	}
	return EmailAuthConfig{
		Enabled:                  parseEnvBool("PBAUTH_EMAIL_AUTH"),
		AllowSignup:              parseEnvBool("PBAUTH_EMAIL_SIGNUP"),
		DisableEmailVerification: parseEnvBool("PBAUTH_DISABLE_EMAIL_VERIFICATION"),
		DisablePasswordReset:     parseEnvBool("PBAUTH_DISABLE_PASSWORD_RESET"),
		AllowEmailChange:         parseEnvBool("PBAUTH_ALLOW_EMAIL_CHANGE"),
		MinPasswordLength:        minLen,
		VerificationMode:         normalizeEmailMode(os.Getenv("PBAUTH_VERIFICATION_MODE")),
		PasswordResetMode:        normalizeEmailMode(os.Getenv("PBAUTH_PASSWORD_RESET_MODE")),
		EnablePasswordlessOTP:    parseEnvBool("PBAUTH_OTP_LOGIN"),
		OTPLength:                otpLen,
		OTPDuration:              otpDur,
		LinkPath:                 strings.TrimSpace(os.Getenv("PBAUTH_EMAIL_LINK_PATH")),
	}
}

func normalizeEmailMode(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), EmailModeLink) {
		return EmailModeLink
	}
	return EmailModeOTP
}

func (c EmailAuthConfig) effectiveVerificationMode() string {
	return normalizeEmailMode(c.VerificationMode)
}

func (c EmailAuthConfig) effectivePasswordResetMode() string {
	return normalizeEmailMode(c.PasswordResetMode)
}

func (c EmailAuthConfig) effectiveOTPLength() int {
	if c.OTPLength <= 0 || c.OTPLength < minOTPLength {
		return defaultOTPLength
	}
	if c.OTPLength > maxOTPLength {
		return maxOTPLength
	}
	return c.OTPLength
}

func (c EmailAuthConfig) effectiveOTPDuration() time.Duration {
	if c.OTPDuration <= 0 {
		return defaultOTPDuration
	}
	if c.OTPDuration > 24*time.Hour {
		return 24 * time.Hour
	}
	return c.OTPDuration
}

func (c EmailAuthConfig) effectiveOTPDurationSeconds() int64 {
	secs := int64(c.effectiveOTPDuration().Seconds())
	if secs < 10 {
		return 10
	}
	if secs > 86400 {
		return 86400
	}
	return secs
}

func (c EmailAuthConfig) effectiveOTPMaxAttempts() int {
	if c.OTPMaxAttempts <= 0 {
		return defaultOTPMaxAttempts
	}
	return c.OTPMaxAttempts
}

func (c EmailAuthConfig) effectiveMinPasswordLength() int {
	if c.MinPasswordLength <= 0 {
		return defaultMinPasswordLength
	}
	if c.MinPasswordLength > 71 {
		return 71
	}
	return c.MinPasswordLength
}

func parseEnvBool(key string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

// ApplySMTPFromEnv configures Meta.{AppURL,SenderName,SenderAddress}, SMTP from
// SMTP_URL (smtp:// or smtps://), and rate limits for password auth (10/60s),
// verification requests (5/60s), and password reset requests (5/60s).
func ApplySMTPFromEnv(app core.App) error {
	settings := app.Settings()

	if publicURL := strings.TrimRight(strings.TrimSpace(os.Getenv("PUBLIC_URL")), "/"); publicURL != "" {
		settings.Meta.AppURL = publicURL
	}

	if mailFrom := strings.TrimSpace(os.Getenv("MAIL_FROM")); mailFrom != "" {
		addr, err := mail.ParseAddress(mailFrom)
		if err != nil {
			return fmt.Errorf("invalid MAIL_FROM %q: %w", mailFrom, err)
		}
		if name := strings.TrimSpace(addr.Name); name != "" {
			settings.Meta.SenderName = name
		}
		settings.Meta.SenderAddress = addr.Address
	}

	if rawSMTP := strings.TrimSpace(os.Getenv("SMTP_URL")); rawSMTP != "" {
		parsed, err := url.Parse(rawSMTP)
		if err != nil || parsed.Hostname() == "" {
			return errors.New("invalid SMTP_URL")
		}
		scheme := strings.ToLower(parsed.Scheme)
		if scheme != "smtp" && scheme != "smtps" {
			return fmt.Errorf("unsupported SMTP_URL scheme %q (want smtp or smtps)", parsed.Scheme)
		}
		port := 587
		if scheme == "smtps" {
			port = 465
		}
		if rawPort := parsed.Port(); rawPort != "" {
			p, err := strconv.Atoi(rawPort)
			if err != nil || p <= 0 || p > 65535 {
				return fmt.Errorf("invalid SMTP_URL port %q", rawPort)
			}
			port = p
		}
		var username, password string
		if parsed.User != nil {
			username = parsed.User.Username()
			password, _ = parsed.User.Password()
		}
		settings.SMTP = core.SMTPConfig{
			Enabled:  true,
			Host:     parsed.Hostname(),
			Port:     port,
			Username: username,
			Password: password,
			TLS:      scheme == "smtps",
		}
	}

	settings.RateLimits.Enabled = true
	settings.RateLimits.Rules = upsertAuthRateLimitRules(settings.RateLimits.Rules)

	return app.Save(settings)
}

func upsertAuthRateLimitRules(existing []core.RateLimitRule) []core.RateLimitRule {
	desired := []core.RateLimitRule{
		{Label: "*:authWithPassword", MaxRequests: 10, Duration: 60},
		{Label: "*:requestVerification", MaxRequests: 5, Duration: 60},
		{Label: "*:requestPasswordReset", MaxRequests: 5, Duration: 60},
		{Label: "*:requestOTP", MaxRequests: 5, Duration: 60},
	}

	replaceLabels := map[string]bool{
		"*:auth":                 true,
		"*:authWithPassword":     true,
		"*:requestVerification":  true,
		"*:requestPasswordReset": true,
		"*:requestOTP":           true,
	}

	out := make([]core.RateLimitRule, 0, len(existing)+len(desired))
	for _, rule := range existing {
		if replaceLabels[rule.Label] && rule.Audience == "" {
			continue
		}
		out = append(out, rule)
	}
	for _, rule := range desired {
		if !slices.ContainsFunc(out, func(r core.RateLimitRule) bool {
			return r.Label == rule.Label && r.Audience == rule.Audience
		}) {
			out = append(out, rule)
		}
	}
	return out
}

// PublicMethods returns the enabled sign-in providers and email-auth flags for cfg.
func PublicMethods(app core.App, cfg Config) MethodsInfo {
	return MethodsInfo{
		Providers:         EnabledProviders(app, cfg),
		EmailPassword:     cfg.EmailAuth.Enabled,
		Signup:            cfg.EmailAuth.Enabled && cfg.EmailAuth.AllowSignup,
		EmailVerification: cfg.EmailAuth.Enabled && !cfg.EmailAuth.DisableEmailVerification,
		PasswordReset:     cfg.EmailAuth.Enabled && !cfg.EmailAuth.DisablePasswordReset,
		VerificationMode:  cfg.EmailAuth.effectiveVerificationMode(),
		PasswordResetMode: cfg.EmailAuth.effectivePasswordResetMode(),
		OTPLogin:          cfg.EmailAuth.EnablePasswordlessOTP,
		OTPLength:         cfg.EmailAuth.effectiveOTPLength(),
		MinPasswordLength: cfg.EmailAuth.effectiveMinPasswordLength(),
		MaxPerProvider:    normalizeMaxPerProvider(cfg.MaxPerProvider),
	}
}

func bindEmailAuthHooks(app core.App, cfg Config) {
	colName := cfg.collectionName()

	app.OnRecordCreateRequest(colName).BindFunc(func(e *core.RecordRequestEvent) error {
		if !e.HasSuperuserAuth() {
			info, err := e.RequestInfo()
			if err != nil {
				return err
			}
			if info.Context != core.RequestInfoContextOAuth2 {
				if !cfg.EmailAuth.Enabled || !cfg.EmailAuth.AllowSignup {
					return e.ForbiddenError("Public account signup is disabled.", nil)
				}
				if cfg.AllowEmail != nil && !cfg.AllowEmail(e.Record.Email()) {
					return e.ForbiddenError("This email address is not allowed.", nil)
				}
			}
		}
		return e.Next()
	})

	app.OnRecordAuthWithPasswordRequest(colName).BindFunc(func(e *core.RecordAuthWithPasswordRequestEvent) error {
		if !cfg.EmailAuth.Enabled {
			return e.ForbiddenError("Email/password sign-in is disabled.", nil)
		}
		if e.Record != nil {
			if cfg.AllowEmail != nil && !cfg.AllowEmail(e.Record.Email()) {
				return e.ForbiddenError("This email address is not allowed.", nil)
			}
			if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Record) {
				return e.ForbiddenError("This account is not authorized to sign in.", nil)
			}
		}
		return e.Next()
	})

	app.OnRecordRequestVerificationRequest(colName).BindFunc(func(e *core.RecordRequestVerificationRequestEvent) error {
		if !cfg.EmailAuth.Enabled {
			return e.ForbiddenError("Email verification is disabled.", nil)
		}
		// In OTP mode a link has no page to open, so only the code routes send mail.
		// Answer like PocketBase does for an unknown email so the status reveals no account.
		if cfg.EmailAuth.effectiveVerificationMode() != EmailModeLink {
			return e.NoContent(http.StatusNoContent)
		}
		if cfg.AllowEmail != nil && e.Record != nil && !cfg.AllowEmail(e.Record.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		stashMailLocale(e.App, e.Record.Id, string(EmailPurposeVerify), resolveRequestLocale(e.Request, cfg.EmailAuth))
		return e.Next()
	})

	app.OnRecordConfirmVerificationRequest(colName).BindFunc(func(e *core.RecordConfirmVerificationRequestEvent) error {
		if !cfg.EmailAuth.Enabled {
			return e.ForbiddenError("Email verification is disabled.", nil)
		}
		if cfg.AllowEmail != nil && e.Record != nil && !cfg.AllowEmail(e.Record.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		return e.Next()
	})

	app.OnRecordRequestPasswordResetRequest(colName).BindFunc(func(e *core.RecordRequestPasswordResetRequestEvent) error {
		if !cfg.EmailAuth.Enabled || cfg.EmailAuth.DisablePasswordReset {
			return e.ForbiddenError("Password reset is disabled.", nil)
		}
		if cfg.EmailAuth.effectivePasswordResetMode() != EmailModeLink {
			return e.NoContent(http.StatusNoContent)
		}
		if cfg.AllowEmail != nil && e.Record != nil && !cfg.AllowEmail(e.Record.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		stashMailLocale(e.App, e.Record.Id, string(EmailPurposeReset), resolveRequestLocale(e.Request, cfg.EmailAuth))
		return e.Next()
	})

	app.OnRecordConfirmPasswordResetRequest(colName).BindFunc(func(e *core.RecordConfirmPasswordResetRequestEvent) error {
		if !cfg.EmailAuth.Enabled || cfg.EmailAuth.DisablePasswordReset {
			return e.ForbiddenError("Password reset is disabled.", nil)
		}
		if cfg.AllowEmail != nil && e.Record != nil && !cfg.AllowEmail(e.Record.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		return e.Next()
	})

	app.OnRecordRequestEmailChangeRequest(colName).BindFunc(func(e *core.RecordRequestEmailChangeRequestEvent) error {
		if !cfg.EmailAuth.Enabled || !cfg.EmailAuth.AllowEmailChange {
			return e.ForbiddenError("Email change is disabled.", nil)
		}
		if cfg.AllowEmail != nil && !cfg.AllowEmail(e.NewEmail) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		stashMailLocale(e.App, e.Record.Id, string(EmailPurposeEmailChange), resolveRequestLocale(e.Request, cfg.EmailAuth))
		return e.Next()
	})

	app.OnRecordConfirmEmailChangeRequest(colName).BindFunc(func(e *core.RecordConfirmEmailChangeRequestEvent) error {
		if !cfg.EmailAuth.Enabled || !cfg.EmailAuth.AllowEmailChange {
			return e.ForbiddenError("Email change is disabled.", nil)
		}
		if cfg.AllowEmail != nil && !cfg.AllowEmail(e.NewEmail) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
		return e.Next()
	})

	// Render PocketBase's link emails in pbauth's layout so its stock templates,
	// which link to the /_/ dashboard that no_ui builds don't serve, never go out.
	linkMail := func(purpose EmailPurpose, param string, token func(*core.Collection) core.TokenConfig) *hook.Handler[*core.MailerRecordEvent] {
		return &hook.Handler[*core.MailerRecordEvent]{
			Priority: -10,
			Func: func(e *core.MailerRecordEvent) error {
				rewriteMail(e, cfg.EmailAuth, string(purpose), "", "", param, purpose, token(e.Record.Collection()).DurationTime())
				return e.Next()
			},
		}
	}
	app.OnMailerRecordVerificationSend(colName).Bind(linkMail(EmailPurposeVerify, "verify", func(c *core.Collection) core.TokenConfig { return c.VerificationToken }))
	app.OnMailerRecordPasswordResetSend(colName).Bind(linkMail(EmailPurposeReset, "reset", func(c *core.Collection) core.TokenConfig { return c.PasswordResetToken }))
	app.OnMailerRecordEmailChangeSend(colName).Bind(linkMail(EmailPurposeEmailChange, "email-change", func(c *core.Collection) core.TokenConfig { return c.EmailChangeToken }))

	bindOTPHooks(app, cfg)
}
