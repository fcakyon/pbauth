package pbauth_test

import (
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
)

var tokenPattern = regexp.MustCompile(`(eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)`)

func waitForMailCount(t *testing.T, app *tests.TestApp, want int) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if app.TestMailer.TotalSend() >= want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %d email(s), got %d", want, app.TestMailer.TotalSend())
}

func extractTokenFromLastMail(t *testing.T, app *tests.TestApp) string {
	t.Helper()
	msg := app.TestMailer.LastMessage()
	m := tokenPattern.FindStringSubmatch(msg.HTML)
	if len(m) < 2 {
		t.Fatalf("no JWT token found in email HTML: %s", msg.HTML)
	}
	return m[1]
}

func TestEmailAuthSignupVerifyResetAndPolicy(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		ExposeMethodsRoute: true,
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:           true,
			AllowSignup:       true,
			MinPasswordLength: 10,
			VerificationMode:  pbauth.EmailModeLink,
			PasswordResetMode: pbauth.EmailModeLink,
		},
		AllowEmail: func(email string) bool {
			return strings.HasSuffix(strings.ToLower(email), "@example.com")
		},
	})

	// Methods endpoint advertises email capabilities
	methods, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	if methods["email_password"] != true || methods["signup"] != true || methods["email_verification"] != true || methods["password_reset"] != true {
		t.Fatalf("unexpected email methods: %v", methods)
	}

	// Disallowed email blocked on signup
	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "outsider@gmail.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusForbidden)

	// Short password blocked (<10)
	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "alice@example.com",
		"password":        "short123",
		"passwordConfirm": "short123",
	}, nil, http.StatusBadRequest)

	// Valid signup creates unverified record
	created, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "alice@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
		"name":            "Alice",
	}, nil, http.StatusOK)
	if created["verified"] != false {
		t.Fatalf("expected new email user to start unverified, got %v", created["verified"])
	}

	// Unverified login MUST be blocked (verified = true AuthRule)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "alice@example.com",
		"password": "verysecret123",
	}, nil, http.StatusForbidden)

	// Request verification email and confirm
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-verification", "", map[string]any{
		"email": "alice@example.com",
	}, nil, http.StatusNoContent)
	waitForMailCount(t, app, 1)
	verifyToken := extractTokenFromLastMail(t, app)

	doJSON(t, h, http.MethodPost, "/api/collections/users/confirm-verification", "", map[string]any{
		"token": verifyToken,
	}, nil, http.StatusNoContent)

	// Password login now succeeds
	login, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "alice@example.com",
		"password": "verysecret123",
	}, nil, http.StatusOK)
	if login["token"] == "" {
		t.Fatalf("expected auth token after verification")
	}

	// Default AllowEmailChange=false blocks email change
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-email-change", login["token"].(string), map[string]any{
		"newEmail": "alice2@example.com",
	}, nil, http.StatusForbidden)

	// Forgot password request + confirm reset
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-password-reset", "", map[string]any{
		"email": "alice@example.com",
	}, nil, http.StatusNoContent)
	waitForMailCount(t, app, 2)
	resetToken := extractTokenFromLastMail(t, app)

	doJSON(t, h, http.MethodPost, "/api/collections/users/confirm-password-reset", "", map[string]any{
		"token":           resetToken,
		"password":        "newpassword123",
		"passwordConfirm": "newpassword123",
	}, nil, http.StatusNoContent)

	// Old password fails, new password succeeds
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "alice@example.com",
		"password": "verysecret123",
	}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "alice@example.com",
		"password": "newpassword123",
	}, nil, http.StatusOK)

	// AllowEmail also gates verification & password-reset requests for pre-existing records
	users, _ := app.FindCollectionByNameOrId("users")
	disallowed := core.NewRecord(users)
	disallowed.SetEmail("blocked@gmail.com")
	disallowed.SetPassword("verysecret123")
	disallowed.SetVerified(false)
	if err := app.Save(disallowed); err != nil {
		t.Fatal(err)
	}
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-verification", "", map[string]any{
		"email": "blocked@gmail.com",
	}, nil, http.StatusForbidden)
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-password-reset", "", map[string]any{
		"email": "blocked@gmail.com",
	}, nil, http.StatusForbidden)
}

func TestEmailAuthDisabledSignupAndDisableVerification(t *testing.T) {
	// 1. Signup disabled blocks public POST /records
	_, hNoSignup := setupTestServer(t, pbauth.Config{
		ExposeMethodsRoute: true,
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:     true,
			AllowSignup: false,
		},
	})
	methods, _ := doJSON(t, hNoSignup, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	if methods["signup"] != false {
		t.Fatalf("expected signup=false, got %v", methods["signup"])
	}
	doJSON(t, hNoSignup, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "nope@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusBadRequest)

	// 2. DisableEmailVerification allows immediate password login and DisablePasswordReset blocks reset
	_, hNoVerify := setupTestServer(t, pbauth.Config{
		ExposeMethodsRoute: true,
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:                  true,
			AllowSignup:              true,
			DisableEmailVerification: true,
			DisablePasswordReset:     true,
			AllowEmailChange:         true,
		},
	})
	doJSON(t, hNoVerify, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "immediate@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusOK)

	login, _ := doJSON(t, hNoVerify, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "immediate@example.com",
		"password": "verysecret123",
	}, nil, http.StatusOK)
	if login["token"] == "" {
		t.Fatalf("expected immediate login without verification")
	}

	doJSON(t, hNoVerify, http.MethodPost, "/api/collections/users/request-password-reset", "", map[string]any{
		"email": "immediate@example.com",
	}, nil, http.StatusForbidden)
}

func TestEmailAuthEnvAndSMTPFromEnv(t *testing.T) {
	t.Setenv("PBAUTH_EMAIL_AUTH", "true")
	t.Setenv("PBAUTH_EMAIL_SIGNUP", "true")
	t.Setenv("PBAUTH_DISABLE_EMAIL_VERIFICATION", "false")
	t.Setenv("PBAUTH_DISABLE_PASSWORD_RESET", "false")
	t.Setenv("PBAUTH_ALLOW_EMAIL_CHANGE", "true")
	t.Setenv("PBAUTH_MIN_PASSWORD_LENGTH", "12")
	t.Setenv("PBAUTH_VERIFICATION_MODE", "link")
	t.Setenv("PBAUTH_PASSWORD_RESET_MODE", "otp")
	t.Setenv("PBAUTH_OTP_LOGIN", "true")
	t.Setenv("PBAUTH_OTP_LENGTH", "8")
	t.Setenv("PBAUTH_OTP_DURATION_SECONDS", "420")
	t.Setenv("PBAUTH_EMAIL_LINK_PATH", " /login ")

	ea := pbauth.EmailAuthFromEnv()
	if !ea.Enabled || !ea.AllowSignup || ea.DisableEmailVerification || ea.DisablePasswordReset || !ea.AllowEmailChange ||
		ea.MinPasswordLength != 12 || ea.VerificationMode != "link" || ea.PasswordResetMode != "otp" ||
		!ea.EnablePasswordlessOTP || ea.OTPLength != 8 || ea.OTPDuration != 420*time.Second || ea.LinkPath != "/login" {
		t.Fatalf("unexpected EmailAuthFromEnv: %+v", ea)
	}

	t.Setenv("PUBLIC_URL", "https://auth.example.com/")
	t.Setenv("MAIL_FROM", "Acme Auth <noreply@example.com>")
	t.Setenv("SMTP_URL", "smtps://mailer:topsecret@smtp.example.com:465")

	app := newClonedTestApp(t)

	if err := pbauth.ApplySMTPFromEnv(app); err != nil {
		t.Fatalf("ApplySMTPFromEnv failed: %v", err)
	}

	s := app.Settings()
	if s.Meta.AppURL != "https://auth.example.com" || s.Meta.SenderName != "Acme Auth" || s.Meta.SenderAddress != "noreply@example.com" {
		t.Fatalf("unexpected Meta settings: %+v", s.Meta)
	}
	if !s.SMTP.Enabled || s.SMTP.Host != "smtp.example.com" || s.SMTP.Port != 465 || s.SMTP.Username != "mailer" || s.SMTP.Password != "topsecret" || !s.SMTP.TLS {
		t.Fatalf("unexpected SMTP settings: %+v", s.SMTP)
	}
	if !s.RateLimits.Enabled {
		t.Fatalf("expected RateLimits.Enabled=true")
	}
	expected := map[string]struct {
		max int
		dur int64
	}{
		"*:authWithPassword":     {10, 60},
		"*:requestVerification":  {5, 60},
		"*:requestPasswordReset": {5, 60},
		"*:requestOTP":           {5, 60},
	}
	for label, want := range expected {
		rule, ok := s.RateLimits.FindRateLimitRule([]string{label})
		if !ok || rule.MaxRequests != want.max || rule.Duration != want.dur {
			t.Fatalf("missing or wrong rate limit for %q: got ok=%v rule=%+v", label, ok, rule)
		}
	}
}

func TestEmailChangeAllowedWithAllowEmailGate(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:          true,
			AllowSignup:      true,
			AllowEmailChange: true,
			VerificationMode: pbauth.EmailModeLink,
		},
		AllowEmail: func(email string) bool {
			return strings.HasSuffix(strings.ToLower(email), "@example.com")
		},
	})

	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "first@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusOK)

	doJSON(t, h, http.MethodPost, "/api/collections/users/request-verification", "", map[string]any{
		"email": "first@example.com",
	}, nil, http.StatusNoContent)
	waitForMailCount(t, app, 1)
	doJSON(t, h, http.MethodPost, "/api/collections/users/confirm-verification", "", map[string]any{
		"token": extractTokenFromLastMail(t, app),
	}, nil, http.StatusNoContent)

	login, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "first@example.com",
		"password": "verysecret123",
	}, nil, http.StatusOK)
	tok := login["token"].(string)

	// Disallowed target email is blocked even when AllowEmailChange is true
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-email-change", tok, map[string]any{
		"newEmail": "blocked@gmail.com",
	}, nil, http.StatusForbidden)

	// Allowed target email succeeds
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-email-change", tok, map[string]any{
		"newEmail": "second@example.com",
	}, nil, http.StatusNoContent)
	waitForMailCount(t, app, 2)
	changeToken := extractTokenFromLastMail(t, app)
	assertThemedLinkMail(t, app.TestMailer.LastMessage(), "http://localhost:8090/?email-change="+changeToken, "Confirm your new email")
	if to := app.TestMailer.LastMessage().To[0].Address; to != "second@example.com" {
		t.Fatalf("email change mail went to %q, want the new address", to)
	}
	doJSON(t, h, http.MethodPost, "/api/collections/users/confirm-email-change", tok, map[string]any{
		"token":    changeToken,
		"password": "verysecret123",
	}, nil, http.StatusNoContent)

	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "second@example.com",
		"password": "verysecret123",
	}, nil, http.StatusOK)
}

func TestNewLocationLoginSendsNoAlert(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{EmailAuth: pbauth.EmailAuthConfig{Enabled: true}})

	users, _ := app.FindCollectionByNameOrId("users")
	if users.AuthAlert.Enabled {
		t.Fatal("expected ApplySettings to disable the new-location login alert")
	}
	user := core.NewRecord(users)
	user.SetEmail("traveler@example.com")
	user.SetPassword("verysecret123")
	user.SetVerified(true)
	if err := app.Save(user); err != nil {
		t.Fatal(err)
	}

	for _, agent := range []string{"Chrome/140", "Chrome/141"} {
		doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
			"identity": "traveler@example.com",
			"password": "verysecret123",
		}, map[string]string{"User-Agent": agent}, http.StatusOK)
	}
	if n := app.TestMailer.TotalSend(); n != 0 {
		t.Fatalf("new-location login sent %d mail(s), want none", n)
	}
}
