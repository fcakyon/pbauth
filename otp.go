package pbauth

import (
	"cmp"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/hook"
	"github.com/pocketbase/pocketbase/tools/mailer"
	"github.com/pocketbase/pocketbase/tools/router"
	"github.com/pocketbase/pocketbase/tools/security"
)

const (
	otpPurposePrefix = "pbauth:"
	otpPurposeVerify = "verify"
	otpPurposeReset  = "reset"

	otpAttemptsStorePrefix = "__pbauth_otp_att_"
	mailLocaleStorePrefix  = "__pbauth_mail_loc_"
	mailLocaleTTL          = 60 * time.Second
)

var (
	otpAttemptsMu sync.Mutex
	mailLocaleMu  sync.Mutex
)

type otpAttemptState struct {
	count     int
	expiresAt time.Time
}

type pendingMailLocale struct {
	locale    string
	expiresAt time.Time
}

type fieldValidationError struct {
	code    string
	message string
	params  map[string]any
}

func (e fieldValidationError) Code() string           { return e.code }
func (e fieldValidationError) Error() string          { return e.message }
func (e fieldValidationError) Params() map[string]any { return e.params }

func otpSentToPrefix(purpose string) string {
	return otpPurposePrefix + purpose + ":"
}

func otpSentToValue(purpose, email string) string {
	return otpSentToPrefix(purpose) + strings.ToLower(strings.TrimSpace(email))
}

func otpScopedCode(purpose, code string) string {
	return purpose + ":" + code
}

func bindOTPHooks(app core.App, cfg Config) {
	colName := cfg.collectionName()

	app.OnRecordRequestOTPRequest(colName).Bind(&hook.Handler[*core.RecordCreateOTPRequestEvent]{
		Priority: -10,
		Func: func(e *core.RecordCreateOTPRequestEvent) error {
			if !cfg.EmailAuth.EnablePasswordlessOTP {
				return e.ForbiddenError("OTP sign-in is disabled.", nil)
			}
			email := ""
			if e.Record != nil {
				email = e.Record.Email()
			} else if info, err := e.RequestInfo(); err == nil {
				email, _ = info.Body["email"].(string)
			}
			if cfg.AllowEmail != nil && email != "" && !cfg.AllowEmail(email) {
				return e.ForbiddenError("This email address is not allowed.", nil)
			}
			if e.Record != nil && cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Record) {
				return e.ForbiddenError("This account is not authorized to sign in.", nil)
			}
			if e.Record != nil && e.Password != "" {
				stashMailLocale(e.App, e.Record.Id, e.Password, resolveRequestLocale(e.Request, cfg.EmailAuth))
			}
			return e.Next()
		},
	})

	app.OnMailerRecordOTPSend(colName).Bind(&hook.Handler[*core.MailerRecordEvent]{
		Priority: -10,
		Func: func(e *core.MailerRecordEvent) error {
			if e.Record == nil || e.Message == nil {
				return e.Next()
			}
			otpID, _ := e.Meta["otpId"].(string)
			code, _ := e.Meta["password"].(string)
			if code == "" {
				return e.Next()
			}
			rewriteMail(e, cfg.EmailAuth, code, code, otpID, "", EmailPurposeOTPLogin, cfg.EmailAuth.effectiveOTPDuration())
			return e.Next()
		},
	})

	app.OnRecordAuthWithOTPRequest(colName).Bind(&hook.Handler[*core.RecordAuthWithOTPRequestEvent]{
		Priority: -10,
		Func: func(e *core.RecordAuthWithOTPRequestEvent) error {
			// Block any pbauth verification/reset OTP from ever authenticating on PocketBase's stock OTP endpoint.
			if e.OTP != nil && strings.HasPrefix(e.OTP.SentTo(), otpPurposePrefix) {
				return e.BadRequestError("Invalid or expired OTP", nil)
			}
			if !cfg.EmailAuth.EnablePasswordlessOTP {
				return e.ForbiddenError("OTP sign-in is disabled.", nil)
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
		},
	})
}

func registerOTPRoutes(r *router.Router[*core.RequestEvent], cfg Config) {
	if r == nil {
		return
	}
	otp := r.Group(cfg.routePrefix() + "/otp").
		BindFunc(func(e *core.RequestEvent) error {
			e.Response.Header().Set("Cache-Control", "no-store")
			e.Response.Header().Set("Pragma", "no-cache")
			return e.Next()
		})
	otp.POST("/verify/request", func(e *core.RequestEvent) error {
		return handleOTPVerifyRequest(e, cfg)
	})
	otp.POST("/verify/confirm", func(e *core.RequestEvent) error {
		return handleOTPVerifyConfirm(e, cfg)
	})
	otp.POST("/reset/request", func(e *core.RequestEvent) error {
		return handleOTPResetRequest(e, cfg)
	})
	otp.POST("/reset/confirm", func(e *core.RequestEvent) error {
		return handleOTPResetConfirm(e, cfg)
	})
}

func handleOTPVerifyRequest(e *core.RequestEvent, cfg Config) error {
	if !cfg.EmailAuth.Enabled || cfg.EmailAuth.DisableEmailVerification || cfg.EmailAuth.effectiveVerificationMode() != EmailModeOTP {
		return e.ForbiddenError("Email OTP verification is disabled.", nil)
	}
	return handleOTPRequest(e, cfg, otpPurposeVerify, EmailPurposeVerify, true)
}

func handleOTPResetRequest(e *core.RequestEvent, cfg Config) error {
	if !cfg.EmailAuth.Enabled || cfg.EmailAuth.DisablePasswordReset || cfg.EmailAuth.effectivePasswordResetMode() != EmailModeOTP {
		return e.ForbiddenError("Password reset OTP is disabled.", nil)
	}
	return handleOTPRequest(e, cfg, otpPurposeReset, EmailPurposeReset, false)
}

func handleOTPRequest(e *core.RequestEvent, cfg Config, otpPurpose string, mailPurpose EmailPurpose, skipIfVerified bool) error {
	var in struct {
		Email string `json:"email"`
	}
	if err := e.BindBody(&in); err != nil {
		return e.BadRequestError("Invalid request payload.", err)
	}
	email, ok := normalizeAndValidateEmail(in.Email)
	if !ok {
		return e.BadRequestError("Enter a valid email address.", map[string]router.SafeErrorItem{
			"email": fieldValidationError{code: "validation_is_email", message: "Must be a valid email address."},
		})
	}
	if cfg.AllowEmail != nil && !cfg.AllowEmail(email) {
		return e.ForbiddenError("This email address is not allowed.", nil)
	}

	col, err := e.App.FindCachedCollectionByNameOrId(cfg.collectionName())
	if err != nil {
		return err
	}
	record, err := e.App.FindAuthRecordByEmail(col, email)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return e.JSON(http.StatusOK, map[string]string{"otpId": core.GenerateDefaultRandomId()})
		}
		return err
	}
	if skipIfVerified && record.Verified() {
		return e.JSON(http.StatusOK, map[string]string{"otpId": core.GenerateDefaultRandomId()})
	}

	code := security.RandomStringWithAlphabet(cfg.EmailAuth.effectiveOTPLength(), "0123456789")
	otp := core.NewOTP(e.App)
	otp.SetCollectionRef(col.Id)
	otp.SetRecordRef(record.Id)
	otp.SetSentTo(otpSentToValue(otpPurpose, record.Email()))
	otp.SetPassword(otpScopedCode(otpPurpose, code))
	if err := e.App.Save(otp); err != nil {
		return err
	}

	locale := resolveRequestLocale(e.Request, cfg.EmailAuth)
	ctx := buildEmailTemplateContext(e.App, cfg.EmailAuth, record.Email(), code, otp.Id, mailPurpose, locale, cfg.EmailAuth.effectiveOTPDuration())
	subject, htmlBody, textBody := renderEmail(cfg.EmailAuth, ctx)

	meta := e.App.Settings().Meta
	msg := &mailer.Message{
		From: mail.Address{
			Name:    meta.SenderName,
			Address: cmp.Or(strings.TrimSpace(meta.SenderAddress), "noreply@example.com"),
		},
		To:      []mail.Address{{Address: record.Email()}},
		Subject: subject,
		HTML:    htmlBody,
		Text:    textBody,
	}
	if err := e.App.NewMailClient().Send(msg); err != nil {
		_ = e.App.Delete(otp)
		return e.InternalServerError("Failed to send verification code.", err)
	}

	return e.JSON(http.StatusOK, map[string]string{"otpId": otp.Id})
}

func handleOTPVerifyConfirm(e *core.RequestEvent, cfg Config) error {
	if !cfg.EmailAuth.Enabled || cfg.EmailAuth.DisableEmailVerification || cfg.EmailAuth.effectiveVerificationMode() != EmailModeOTP {
		return e.ForbiddenError("Email OTP verification is disabled.", nil)
	}

	var in struct {
		OTPId    string `json:"otpId"`
		Code     string `json:"code"`
		Password string `json:"password"`
	}
	if err := e.BindBody(&in); err != nil {
		return e.BadRequestError("Invalid request payload.", err)
	}
	otpID := strings.TrimSpace(in.OTPId)
	code := strings.TrimSpace(in.Code)
	if otpID == "" || code == "" || in.Password == "" {
		return e.BadRequestError("Verification code, OTP ID, and password are required.", nil)
	}

	otp, record, err := loadScopedOTP(e, cfg, otpID, otpPurposeVerify)
	if err != nil {
		return err
	}

	if !otp.ValidatePassword(otpScopedCode(otpPurposeVerify, code)) || !record.ValidatePassword(in.Password) {
		recordFailedOTPAttempt(e.App, otp, cfg.EmailAuth)
		return e.BadRequestError("Invalid verification code or password.", nil)
	}

	updated, err := consumeAndSaveOTP(e, cfg, otp, record, "Invalid or expired verification code.", func(rec *core.Record) {
		rec.SetVerified(true)
	})
	if err != nil {
		return err
	}

	return apis.RecordAuthResponse(e, updated, core.MFAMethodPassword, nil)
}

func handleOTPResetConfirm(e *core.RequestEvent, cfg Config) error {
	if !cfg.EmailAuth.Enabled || cfg.EmailAuth.DisablePasswordReset || cfg.EmailAuth.effectivePasswordResetMode() != EmailModeOTP {
		return e.ForbiddenError("Password reset OTP is disabled.", nil)
	}

	var in struct {
		OTPId    string `json:"otpId"`
		Code     string `json:"code"`
		Password string `json:"password"`
	}
	if err := e.BindBody(&in); err != nil {
		return e.BadRequestError("Invalid request payload.", err)
	}
	otpID := strings.TrimSpace(in.OTPId)
	code := strings.TrimSpace(in.Code)
	if otpID == "" || code == "" {
		return e.BadRequestError("Reset code and OTP ID are required.", nil)
	}
	minLen := cfg.EmailAuth.effectiveMinPasswordLength()
	pwLen := utf8.RuneCountInString(in.Password)
	if pwLen == 0 {
		return e.BadRequestError("Password is required.", map[string]router.SafeErrorItem{
			"password": fieldValidationError{code: "validation_required", message: "Cannot be blank."},
		})
	}
	if pwLen < minLen {
		return e.BadRequestError("Password is too short.", map[string]router.SafeErrorItem{
			"password": fieldValidationError{
				code:    "validation_min_text_constraint",
				message: fmt.Sprintf("Must be at least %d character(s)", minLen),
				params:  map[string]any{"min": minLen},
			},
		})
	}
	if pwLen > 71 {
		return e.BadRequestError("Password is too long.", map[string]router.SafeErrorItem{
			"password": fieldValidationError{
				code:    "validation_max_text_constraint",
				message: "Must be less than 72 character(s)",
				params:  map[string]any{"max": 71},
			},
		})
	}

	otp, record, err := loadScopedOTP(e, cfg, otpID, otpPurposeReset)
	if err != nil {
		return err
	}

	if !otp.ValidatePassword(otpScopedCode(otpPurposeReset, code)) {
		recordFailedOTPAttempt(e.App, otp, cfg.EmailAuth)
		return e.BadRequestError("Invalid or expired reset code.", nil)
	}

	updated, err := consumeAndSaveOTP(e, cfg, otp, record, "Invalid or expired reset code.", func(rec *core.Record) {
		rec.SetPassword(in.Password)
		rec.SetVerified(true)
	})
	if err != nil {
		return err
	}

	return apis.RecordAuthResponse(e, updated, core.MFAMethodPassword, nil)
}

func consumeAndSaveOTP(e *core.RequestEvent, cfg Config, otp *core.OTP, record *core.Record, staleMsg string, mutate func(*core.Record)) (*core.Record, error) {
	var updated *core.Record
	err := e.App.RunInTransaction(func(tx core.App) error {
		freshOTP, err := tx.FindOTPById(otp.Id)
		if err != nil || freshOTP.SentTo() != otp.SentTo() {
			return e.BadRequestError(staleMsg, err)
		}
		if err := tx.Delete(freshOTP); err != nil {
			return err
		}
		freshRec, err := tx.FindRecordById(record.Collection().Id, record.Id)
		if err != nil {
			return err
		}
		mutate(freshRec)
		if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(freshRec) {
			return e.ForbiddenError("This account is not authorized to sign in.", nil)
		}
		if err := tx.Save(freshRec); err != nil {
			return err
		}
		updated = freshRec
		return nil
	})
	if err != nil {
		return nil, err
	}
	clearOTPAttempts(e.App, otp.Id)
	return updated, nil
}

func loadScopedOTP(e *core.RequestEvent, cfg Config, otpID, purpose string) (*core.OTP, *core.Record, error) {
	col, err := e.App.FindCachedCollectionByNameOrId(cfg.collectionName())
	if err != nil {
		return nil, nil, err
	}

	otp, err := e.App.FindOTPById(otpID)
	if err != nil || otp.CollectionRef() != col.Id || !strings.HasPrefix(otp.SentTo(), otpSentToPrefix(purpose)) {
		return nil, nil, e.BadRequestError("Invalid or expired code.", nil)
	}

	if otp.HasExpired(cfg.EmailAuth.effectiveOTPDuration()) {
		_ = e.App.Delete(otp)
		clearOTPAttempts(e.App, otp.Id)
		return nil, nil, e.BadRequestError("Invalid or expired code.", nil)
	}

	record, err := e.App.FindRecordById(col.Id, otp.RecordRef())
	if err != nil {
		return nil, nil, e.BadRequestError("Invalid or expired code.", nil)
	}

	if otp.SentTo() != otpSentToValue(purpose, record.Email()) {
		return nil, nil, e.BadRequestError("Invalid or expired code.", nil)
	}
	if cfg.AllowEmail != nil && !cfg.AllowEmail(record.Email()) {
		return nil, nil, e.ForbiddenError("This email address is not allowed.", nil)
	}

	return otp, record, nil
}

func normalizeAndValidateEmail(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 255 {
		return "", false
	}
	addr, err := mail.ParseAddress(trimmed)
	if err != nil || addr.Address != trimmed {
		return "", false
	}
	at := strings.LastIndexByte(trimmed, '@')
	if at <= 0 || !strings.Contains(trimmed[at+1:], ".") {
		return "", false
	}
	return trimmed, true
}

func buildEmailTemplateContext(app core.App, cfg EmailAuthConfig, email, code, otpID string, purpose EmailPurpose, locale string, expires time.Duration) EmailTemplateContext {
	meta := app.Settings().Meta
	return EmailTemplateContext{
		AppName: cmp.Or(strings.TrimSpace(meta.AppName), strings.TrimSpace(meta.SenderName), "pbauth"),
		AppURL:  strings.TrimRight(strings.TrimSpace(meta.AppURL), "/"),
		Email:   email,
		Code:    code,
		OTPId:   otpID,
		Purpose: purpose,
		Locale:  locale,
		Expires: expires,
		Theme:   cfg.Theme.resolved(),
	}
}

// rewriteMail renders a PocketBase mailer event's message in pbauth's layout,
// in the locale stashed under key. A link email passes the query parameter that
// carries e.Meta["token"] to cfg.LinkPath.
func rewriteMail(e *core.MailerRecordEvent, cfg EmailAuthConfig, key, code, otpID, linkParam string, purpose EmailPurpose, expires time.Duration) {
	ctx := buildEmailTemplateContext(e.App, cfg, e.Message.To[0].Address, code, otpID, purpose, popMailLocale(e.App, e.Record.Id, key), expires)
	if linkParam != "" {
		ctx.Link = appendQuery(ctx.AppURL+"/"+strings.TrimPrefix(cfg.LinkPath, "/"), url.Values{linkParam: {e.Meta["token"].(string)}})
	}
	e.Message.Subject, e.Message.HTML, e.Message.Text = renderEmail(cfg, ctx)
}

func recordFailedOTPAttempt(app core.App, otp *core.OTP, cfg EmailAuthConfig) {
	if app == nil || otp == nil {
		return
	}
	now := time.Now()
	maxAttempts := cfg.effectiveOTPMaxAttempts()
	key := otpAttemptsStorePrefix + otp.Id

	otpAttemptsMu.Lock()
	pruneExpiredOTPStoreEntries(app, now)
	state, _ := app.Store().Get(key).(otpAttemptState)
	state.count++
	state.expiresAt = now.Add(cfg.effectiveOTPDuration())
	exhausted := state.count >= maxAttempts
	if exhausted {
		app.Store().Remove(key)
	} else {
		app.Store().Set(key, state)
	}
	otpAttemptsMu.Unlock()

	if exhausted {
		_ = app.Delete(otp)
	}
}

func clearOTPAttempts(app core.App, otpID string) {
	if app == nil || otpID == "" {
		return
	}
	otpAttemptsMu.Lock()
	app.Store().Remove(otpAttemptsStorePrefix + otpID)
	otpAttemptsMu.Unlock()
}

// stashMailLocale keeps the request locale for a PocketBase mail that goes out
// in the background, under key: the OTP code or the link email's purpose.
func stashMailLocale(app core.App, recordID, key, locale string) {
	if app == nil || recordID == "" || key == "" {
		return
	}
	now := time.Now()
	storeKey := mailLocaleStorePrefix + recordID + ":" + key
	mailLocaleMu.Lock()
	pruneExpiredMailLocales(app, now)
	app.Store().Set(storeKey, pendingMailLocale{locale: locale, expiresAt: now.Add(mailLocaleTTL)})
	mailLocaleMu.Unlock()
}

func popMailLocale(app core.App, recordID, key string) string {
	if app == nil || recordID == "" || key == "" {
		return "en"
	}
	storeKey := mailLocaleStorePrefix + recordID + ":" + key
	mailLocaleMu.Lock()
	raw := app.Store().Get(storeKey)
	app.Store().Remove(storeKey)
	mailLocaleMu.Unlock()
	if entry, ok := raw.(pendingMailLocale); ok && entry.locale != "" && !time.Now().After(entry.expiresAt) {
		return entry.locale
	}
	return "en"
}

func pruneExpiredOTPStoreEntries(app core.App, now time.Time) {
	store := app.Store()
	for _, key := range store.Keys() {
		if strings.HasPrefix(key, otpAttemptsStorePrefix) {
			if st, ok := store.Get(key).(otpAttemptState); ok && now.After(st.expiresAt) {
				store.Remove(key)
			}
		}
	}
}

func pruneExpiredMailLocales(app core.App, now time.Time) {
	store := app.Store()
	for _, key := range store.Keys() {
		if strings.HasPrefix(key, mailLocaleStorePrefix) {
			if st, ok := store.Get(key).(pendingMailLocale); ok && now.After(st.expiresAt) {
				store.Remove(key)
			}
		}
	}
}
