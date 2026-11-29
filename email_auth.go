package pbauth

import (
	"fmt"
	"net/mail"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"

	"github.com/pocketbase/pocketbase/core"
)

const defaultMinPasswordLength = 8

// EmailAuthConfig controls PocketBase email/password authentication, signup,
// email verification, password reset, and email-change routes.
type EmailAuthConfig struct {
	Enabled                  bool
	AllowSignup              bool
	DisableEmailVerification bool
	DisablePasswordReset     bool
	AllowEmailChange         bool
	MinPasswordLength        int
}

// MethodsInfo is the public authentication capability payload returned by
// PublicMethods and GET <RoutePrefix>/methods.
type MethodsInfo struct {
	Providers         map[string]bool `json:"providers"`
	EmailPassword     bool            `json:"email_password"`
	Signup            bool            `json:"signup"`
	EmailVerification bool            `json:"email_verification"`
	PasswordReset     bool            `json:"password_reset"`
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
	return EmailAuthConfig{
		Enabled:                  parseEnvBool("PBAUTH_EMAIL_AUTH"),
		AllowSignup:              parseEnvBool("PBAUTH_EMAIL_SIGNUP"),
		DisableEmailVerification: parseEnvBool("PBAUTH_DISABLE_EMAIL_VERIFICATION"),
		DisablePasswordReset:     parseEnvBool("PBAUTH_DISABLE_PASSWORD_RESET"),
		AllowEmailChange:         parseEnvBool("PBAUTH_ALLOW_EMAIL_CHANGE"),
		MinPasswordLength:        minLen,
	}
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
			return fmt.Errorf("invalid SMTP_URL %q", rawSMTP)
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
	}

	replaceLabels := map[string]bool{
		"*:auth":                 true,
		"*:authWithPassword":     true,
		"*:requestVerification":  true,
		"*:requestPasswordReset": true,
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
		if cfg.AllowEmail != nil && e.Record != nil && !cfg.AllowEmail(e.Record.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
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
		if cfg.AllowEmail != nil && e.Record != nil && !cfg.AllowEmail(e.Record.Email()) {
			return e.ForbiddenError("This email address is not allowed.", nil)
		}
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
}
