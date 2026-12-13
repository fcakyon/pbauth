package pbauth_test

import (
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/mailer"
)

var otpCodePattern = regexp.MustCompile(`\b(\d{6,10})\b`)

func extractOTPCodeFromText(t *testing.T, text string) string {
	t.Helper()
	m := otpCodePattern.FindStringSubmatch(text)
	if len(m) < 2 {
		t.Fatalf("no OTP code found in email body: %s", text)
	}
	return m[1]
}

func TestOTPVerifyConfirmAndPreHijackProtection(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		ExposeMethodsRoute: true,
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:           true,
			AllowSignup:       true,
			MinPasswordLength: 10,
		},
		AllowEmail: func(email string) bool {
			return strings.HasSuffix(strings.ToLower(email), "@example.com")
		},
	})

	methods, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	if methods["verification_mode"] != "otp" ||
		methods["password_reset_mode"] != "otp" ||
		methods["otp_login"] != false ||
		methods["otp_length"] != float64(6) ||
		methods["min_password_length"] != float64(10) {
		t.Fatalf("unexpected /methods payload: %v", methods)
	}

	// Sign up unverified user
	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "otpuser@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusOK)

	// OTP mode sends no mail from PocketBase's link endpoints, whose links no page would open,
	// and answers a known email like an unknown one
	for _, path := range []string{"request-verification", "request-password-reset"} {
		for _, email := range []string{"otpuser@example.com", "nobody@example.com"} {
			doJSON(t, h, http.MethodPost, "/api/collections/users/"+path, "", map[string]any{
				"email": email,
			}, nil, http.StatusNoContent)
		}
	}

	// AllowEmail blocks disallowed email
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{
		"email": "blocked@gmail.com",
	}, nil, http.StatusForbidden)

	// Anti-enumeration for unknown email returns 200 with otpId and sends no email
	unknownResp, reqRec := doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{
		"email": "unknown@example.com",
	}, nil, http.StatusOK)
	if unknownResp["otpId"] == "" {
		t.Fatalf("expected non-empty anti-enumeration otpId, got %v", unknownResp)
	}
	if !strings.Contains(reqRec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("expected Cache-Control: no-store on OTP route, got %q", reqRec.Header().Get("Cache-Control"))
	}
	if app.TestMailer.TotalSend() != 0 {
		t.Fatalf("expected 0 emails for unknown user, got %d", app.TestMailer.TotalSend())
	}

	// Request verify OTP for unverified user
	reqResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{
		"email": "otpuser@example.com",
	}, nil, http.StatusOK)
	otpID, _ := reqResp["otpId"].(string)
	if otpID == "" {
		t.Fatalf("expected otpId, got %v", reqResp)
	}
	waitForMailCount(t, app, 1)
	msg := app.TestMailer.LastMessage()
	code := extractOTPCodeFromText(t, msg.Text)
	if len(code) != 6 || !strings.Contains(msg.HTML, code) || strings.Contains(msg.Subject, code) {
		t.Fatalf("expected 6-digit code %q in Text and HTML but not in subject %q", code, msg.Subject)
	}

	// Pre-hijacking protection: valid code with WRONG password MUST fail and leave user unverified
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "wrongpassword123",
	}, nil, http.StatusBadRequest)

	userRec, err := app.FindAuthRecordByEmail("users", "otpuser@example.com")
	if err != nil {
		t.Fatal(err)
	}
	if userRec.Verified() {
		t.Fatal("user unexpectedly became verified with wrong password")
	}

	// Correct code + correct password verifies user and returns working auth token
	confirmResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "verysecret123",
	}, nil, http.StatusOK)
	token, _ := confirmResp["token"].(string)
	recObj, _ := confirmResp["record"].(map[string]any)
	if token == "" || recObj["verified"] != true {
		t.Fatalf("expected verified record and auth token, got %v", confirmResp)
	}
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-refresh", token, nil, nil, http.StatusOK)

	// Replaying the consumed OTP fails
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "verysecret123",
	}, nil, http.StatusBadRequest)

	// Already verified user returns anti-enumeration 200 and sends no new email
	totalBefore := app.TestMailer.TotalSend()
	alreadyResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{
		"email": "otpuser@example.com",
	}, nil, http.StatusOK)
	if alreadyResp["otpId"] == "" || app.TestMailer.TotalSend() != totalBefore {
		t.Fatalf("expected anti-enumeration 200 without mail for verified user, got %v (%d vs %d)", alreadyResp, app.TestMailer.TotalSend(), totalBefore)
	}
}

func TestOTPResetConfirmAndMinPasswordLength(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:           true,
			AllowSignup:       true,
			MinPasswordLength: 10,
		},
	})

	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "resetter@example.com",
		"password":        "oldsecret123",
		"passwordConfirm": "oldsecret123",
	}, nil, http.StatusOK)

	// Anti-enumeration for unknown email
	unknownResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{
		"email": "missing@example.com",
	}, nil, http.StatusOK)
	if unknownResp["otpId"] == "" || app.TestMailer.TotalSend() != 0 {
		t.Fatalf("expected anti-enumeration 200 without mail, got %v", unknownResp)
	}

	reqResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{
		"email": "resetter@example.com",
	}, nil, http.StatusOK)
	otpID := reqResp["otpId"].(string)
	waitForMailCount(t, app, 1)
	code := extractOTPCodeFromText(t, app.TestMailer.LastMessage().Text)

	// Short password rejected with validation_min_text_constraint before consuming OTP
	shortResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "short",
	}, nil, http.StatusBadRequest)
	dataMap, _ := shortResp["data"].(map[string]any)
	pwErr, _ := dataMap["password"].(map[string]any)
	if pwErr["code"] != "validation_min_text_constraint" {
		t.Fatalf("expected validation_min_text_constraint error, got %v", shortResp)
	}

	// Valid password reset succeeds, marks user verified, and rotates password
	confirmResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "brandnewsecret123",
	}, nil, http.StatusOK)
	if confirmResp["token"] == "" || confirmResp["record"].(map[string]any)["verified"] != true {
		t.Fatalf("expected auth token and verified=true after reset, got %v", confirmResp)
	}

	// Old password fails, new password succeeds, replay fails
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "resetter@example.com",
		"password": "oldsecret123",
	}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-password", "", map[string]any{
		"identity": "resetter@example.com",
		"password": "brandnewsecret123",
	}, nil, http.StatusOK)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "anothersecret123",
	}, nil, http.StatusBadRequest)
}

func TestOTPMaxAttemptsAndExpiry(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:        true,
			AllowSignup:    true,
			OTPMaxAttempts: 3,
			OTPDuration:    200 * time.Millisecond,
		},
	})

	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "attempts@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusOK)

	// 1. Max failed attempts deletes OTP and blocks subsequent correct code
	reqResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{
		"email": "attempts@example.com",
	}, nil, http.StatusOK)
	otpID := reqResp["otpId"].(string)
	waitForMailCount(t, app, 1)
	code := extractOTPCodeFromText(t, app.TestMailer.LastMessage().Text)

	for range 3 {
		doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{
			"otpId":    otpID,
			"code":     "000000",
			"password": "verysecret123",
		}, nil, http.StatusBadRequest)
	}
	if _, err := app.FindOTPById(otpID); err == nil {
		t.Fatalf("expected OTP %q to be deleted after reaching max attempts", otpID)
	}
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{
		"otpId":    otpID,
		"code":     code,
		"password": "verysecret123",
	}, nil, http.StatusBadRequest)

	// 2. Expired reset OTP is rejected and cleaned up
	resetReq, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{
		"email": "attempts@example.com",
	}, nil, http.StatusOK)
	expiredID := resetReq["otpId"].(string)
	waitForMailCount(t, app, 2)
	expiredCode := extractOTPCodeFromText(t, app.TestMailer.LastMessage().Text)

	time.Sleep(250 * time.Millisecond)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{
		"otpId":    expiredID,
		"code":     expiredCode,
		"password": "newpassword123",
	}, nil, http.StatusBadRequest)
	if _, err := app.FindOTPById(expiredID); err == nil {
		t.Fatalf("expected expired OTP %q to be deleted", expiredID)
	}
}

func TestOTPCrossPurposeReplayAndStockPasswordlessOTP(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		ExposeMethodsRoute: true,
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:               true,
			AllowSignup:           true,
			EnablePasswordlessOTP: true,
		},
		AllowEmail: func(email string) bool {
			return !strings.HasPrefix(strings.ToLower(email), "blocked")
		},
		IsAuthorizedUser: func(record *core.Record) bool {
			return record != nil && !strings.HasPrefix(strings.ToLower(record.Email()), "banned")
		},
	})

	methods, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	if methods["otp_login"] != true {
		t.Fatalf("expected otp_login=true, got %v", methods)
	}

	users, _ := app.FindCollectionByNameOrId("users")
	createUser := func(email string, verified bool) {
		u := core.NewRecord(users)
		u.SetEmail(email)
		u.SetPassword("verysecret123")
		u.SetVerified(verified)
		if err := app.Save(u); err != nil {
			t.Fatal(err)
		}
	}
	createUser("cross@example.com", false)
	createUser("blocked@example.com", true)
	createUser("banned@example.com", true)

	// Issue verify OTP, reset OTP, and stock passwordless OTP
	vResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{"email": "cross@example.com"}, nil, http.StatusOK)
	vID := vResp["otpId"].(string)
	waitForMailCount(t, app, 1)
	vCode := extractOTPCodeFromText(t, app.TestMailer.LastMessage().Text)

	rResp, _ := doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{"email": "cross@example.com"}, nil, http.StatusOK)
	rID := rResp["otpId"].(string)
	waitForMailCount(t, app, 2)
	rCode := extractOTPCodeFromText(t, app.TestMailer.LastMessage().Text)

	sResp, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/request-otp", "", map[string]any{"email": "cross@example.com"}, nil, http.StatusOK)
	sID := sResp["otpId"].(string)
	waitForMailCount(t, app, 3)
	sCode := extractOTPCodeFromText(t, app.TestMailer.LastMessage().Text)

	// Verify OTP cannot replay as reset OR stock passwordless OTP (even with prefix guess)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{"otpId": vID, "code": vCode, "password": "newpassword123"}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-otp", "", map[string]any{"otpId": vID, "password": vCode}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-otp", "", map[string]any{"otpId": vID, "password": "verify:" + vCode}, nil, http.StatusBadRequest)

	// Reset OTP cannot replay as verify OR stock passwordless OTP
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{"otpId": rID, "code": rCode, "password": "verysecret123"}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-otp", "", map[string]any{"otpId": rID, "password": rCode}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-otp", "", map[string]any{"otpId": rID, "password": "reset:" + rCode}, nil, http.StatusBadRequest)

	// Stock passwordless OTP cannot replay against custom verify/reset endpoints
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{"otpId": sID, "code": sCode, "password": "verysecret123"}, nil, http.StatusBadRequest)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{"otpId": sID, "code": sCode, "password": "newpassword123"}, nil, http.StatusBadRequest)

	// AllowEmail and IsAuthorizedUser guard stock passwordless OTP
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-otp", "", map[string]any{"email": "blocked@example.com"}, nil, http.StatusForbidden)
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-otp", "", map[string]any{"email": "banned@example.com"}, nil, http.StatusForbidden)

	// Valid stock passwordless OTP signs in cleanly
	stockLogin, _ := doJSON(t, h, http.MethodPost, "/api/collections/users/auth-with-otp", "", map[string]any{
		"otpId":    sID,
		"password": sCode,
	}, nil, http.StatusOK)
	if stockLogin["token"] == "" {
		t.Fatalf("expected token from passwordless OTP login, got %v", stockLogin)
	}
}

func TestOTPRateLimiting(t *testing.T) {
	app, h := setupTestServer(t, pbauth.Config{
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:     true,
			AllowSignup: true,
		},
	})
	app.Settings().RateLimits.Enabled = true

	for range 5 {
		doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{"email": "rl@example.com"}, nil, http.StatusOK)
	}
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{"email": "rl@example.com"}, nil, http.StatusTooManyRequests)

	for range 5 {
		doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{"email": "rl@example.com"}, nil, http.StatusOK)
	}
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{"email": "rl@example.com"}, nil, http.StatusTooManyRequests)

	for range 5 {
		doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{"otpId": "bad", "code": "123456", "password": "verysecret123"}, nil, http.StatusBadRequest)
	}
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{"otpId": "bad", "code": "123456", "password": "verysecret123"}, nil, http.StatusTooManyRequests)

	for range 5 {
		doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{"otpId": "bad", "code": "123456", "password": "verysecret123"}, nil, http.StatusBadRequest)
	}
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{"otpId": "bad", "code": "123456", "password": "verysecret123"}, nil, http.StatusTooManyRequests)
}

func TestOTPLinkFallbackMode(t *testing.T) {
	var rendered []pbauth.EmailTemplateContext
	app, h := setupTestServer(t, pbauth.Config{
		ExposeMethodsRoute: true,
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:           true,
			AllowSignup:       true,
			VerificationMode:  pbauth.EmailModeLink,
			PasswordResetMode: pbauth.EmailModeLink,
			LinkPath:          "login",
			Theme:             pbauth.EmailTheme{LogoURL: "https://acme.test/logo.png", Light: pbauth.EmailColors{Accent: "#4f46e5"}},
			RenderEmail: func(ctx pbauth.EmailTemplateContext) (string, string, string, bool) {
				rendered = append(rendered, ctx)
				return "", "", "", false
			},
		},
	})

	methods, _ := doJSON(t, h, http.MethodGet, "/api/auth/methods", "", nil, nil, http.StatusOK)
	if methods["verification_mode"] != "link" || methods["password_reset_mode"] != "link" {
		t.Fatalf("expected link modes, got %v", methods)
	}

	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{"email": "link@example.com"}, nil, http.StatusForbidden)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/confirm", "", map[string]any{"otpId": "x", "code": "123456", "password": "pw"}, nil, http.StatusForbidden)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/request", "", map[string]any{"email": "link@example.com"}, nil, http.StatusForbidden)
	doJSON(t, h, http.MethodPost, "/api/auth/otp/reset/confirm", "", map[string]any{"otpId": "x", "code": "123456", "password": "password123"}, nil, http.StatusForbidden)

	// Stock link flow remains active
	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "link@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusOK)
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-verification", "", map[string]any{
		"email": "link@example.com",
	}, map[string]string{"Accept-Language": "ar"}, http.StatusNoContent)
	waitForMailCount(t, app, 1)
	verifyToken := extractTokenFromLastMail(t, app)
	assertThemedLinkMail(t, app.TestMailer.LastMessage(), "http://localhost:8090/login?verify="+verifyToken, "تأكيد بريدك الإلكتروني")
	doJSON(t, h, http.MethodPost, "/api/collections/users/confirm-verification", "", map[string]any{
		"token": verifyToken,
	}, nil, http.StatusNoContent)

	doJSON(t, h, http.MethodPost, "/api/collections/users/request-password-reset", "", map[string]any{
		"email": "link@example.com",
	}, nil, http.StatusNoContent)
	waitForMailCount(t, app, 2)
	resetToken := extractTokenFromLastMail(t, app)
	assertThemedLinkMail(t, app.TestMailer.LastMessage(), "http://localhost:8090/login?reset="+resetToken, "Reset your password")
	if html := app.TestMailer.LastMessage().HTML; !strings.Contains(html, `src="https://acme.test/logo.png"`) || !strings.Contains(html, "background-color:#4f46e5") {
		t.Fatalf("sent link mail should use the configured theme:\n%s", html)
	}
	if !strings.Contains(app.TestMailer.LastMessage().Text, "30 minutes") {
		t.Fatalf("reset link mail should state the 30 minute token lifetime:\n%s", app.TestMailer.LastMessage().Text)
	}
	if len(rendered) != 2 || rendered[0].Purpose != pbauth.EmailPurposeVerify || rendered[0].Locale != "ar" ||
		rendered[1].Purpose != pbauth.EmailPurposeReset || rendered[1].Link != "http://localhost:8090/login?reset="+resetToken || rendered[1].Code != "" {
		t.Fatalf("RenderEmail should receive each link mail with its purpose, locale and link: %+v", rendered)
	}
}

// assertThemedLinkMail checks that a link email uses pbauth's layout with one button to link and never PocketBase's /_/ dashboard.
func assertThemedLinkMail(t *testing.T, msg mailer.Message, link, heading string) {
	t.Helper()
	if !strings.Contains(msg.HTML, `<meta name="color-scheme" content="light only">`) || !strings.Contains(msg.HTML, `<a class="action-ink" href="`+link+`"`) ||
		!strings.Contains(msg.HTML, heading) || !strings.Contains(msg.Text, link) {
		t.Fatalf("expected themed link mail to %s with heading %q, got subject=%q\n%s\n%s", link, heading, msg.Subject, msg.HTML, msg.Text)
	}
	if strings.Contains(msg.HTML, "/_/") || strings.Contains(msg.Text, "/_/") || strings.Contains(msg.Subject, "eyJ") {
		t.Fatalf("link mail leaks the /_/ dashboard or the token:\n%s", msg.HTML)
	}
}

func TestLocalizedEmailsAcceptLanguageAndRenderEmail(t *testing.T) {
	customCalls := 0
	app, h := setupTestServer(t, pbauth.Config{
		EmailAuth: pbauth.EmailAuthConfig{
			Enabled:               true,
			AllowSignup:           true,
			EnablePasswordlessOTP: true,
			LocaleFromRequest: func(r *http.Request) string {
				return r.Header.Get("X-Custom-Locale")
			},
			RenderEmail: func(ctx pbauth.EmailTemplateContext) (string, string, string, bool) {
				customCalls++
				if ctx.Locale == "ja" {
					return "JA", "<p>JA:" + ctx.Code + "</p>", "JA:" + ctx.Code, true
				}
				return "", "", "", false
			},
		},
	})

	doJSON(t, h, http.MethodPost, "/api/collections/users/records", "", map[string]any{
		"email":           "i18n@example.com",
		"password":        "verysecret123",
		"passwordConfirm": "verysecret123",
	}, nil, http.StatusOK)

	cases := []struct {
		headerKey string
		headerVal string
		wantHTML  string
		wantSubj  string
	}{
		{"Accept-Language", "tr-TR,en;q=0.8", "E-postanı doğrula", "doğrulama kodu"},
		{"Accept-Language", "ar-SA,en;q=0.5", `dir="rtl"`, "رمز التحقق"},
		{"Accept-Language", "es-ES", "Verifica tu correo", "código de verificación"},
		{"Accept-Language", "fr-FR", "Vérifiez votre adresse", "code de vérification"},
		{"Accept-Language", "de-DE", "E-Mail-Adresse bestätigen", "Bestätigungscode"},
		{"X-Custom-Locale", "ja", "<p>JA:", "JA"},
	}

	for idx, tc := range cases {
		doJSON(t, h, http.MethodPost, "/api/auth/otp/verify/request", "", map[string]any{
			"email": "i18n@example.com",
		}, map[string]string{tc.headerKey: tc.headerVal}, http.StatusOK)
		waitForMailCount(t, app, idx+1)
		msg := app.TestMailer.LastMessage()
		if !strings.Contains(msg.HTML, tc.wantHTML) {
			t.Fatalf("locale %q HTML missing %q:\n%s", tc.headerVal, tc.wantHTML, msg.HTML)
		}
		if !strings.Contains(msg.Subject, tc.wantSubj) {
			t.Fatalf("locale %q subject = %q, want %q", tc.headerVal, msg.Subject, tc.wantSubj)
		}
		if code := extractOTPCodeFromText(t, msg.Text); strings.Contains(msg.Subject, code) {
			t.Fatalf("locale %q subject %q leaks code %q", tc.headerVal, msg.Subject, code)
		}
	}

	// Verify passwordless OTP email also picks up localized template via OnMailerRecordOTPSend
	doJSON(t, h, http.MethodPost, "/api/collections/users/request-otp", "", map[string]any{
		"email": "i18n@example.com",
	}, map[string]string{"Accept-Language": "ar-EG"}, http.StatusOK)
	waitForMailCount(t, app, len(cases)+1)
	otpMsg := app.TestMailer.LastMessage()
	if !strings.Contains(otpMsg.HTML, `dir="rtl"`) || !strings.Contains(otpMsg.Subject, "رمز تسجيل الدخول") {
		t.Fatalf("expected RTL Arabic passwordless OTP email, got subj=%q html=%s", otpMsg.Subject, otpMsg.HTML)
	}
	if customCalls < len(cases)+1 {
		t.Fatalf("expected RenderEmail called for every email, got %d calls", customCalls)
	}
}

func TestDefaultEmailTemplateEscapesAndThemes(t *testing.T) {
	theme := pbauth.EmailTheme{
		LogoURL: "https://owneval.com/apple-touch-icon.png",
		Light:   pbauth.EmailColors{Page: "#090d1c", Surface: "#0f1529", Border: "#1f2747", Ink: "#f1f3ff", Muted: "#8c96bf", Accent: "#ffd21e", AccentInk: "#191400"},
	}
	subject, html, text := pbauth.DefaultEmailTemplate(pbauth.EmailTemplateContext{
		AppName: `<b>Acme</b> & "Co"`,
		Code:    "482913",
		Purpose: pbauth.EmailPurposeVerify,
		Expires: 5 * time.Minute,
		Theme:   theme,
	})
	if strings.Contains(subject, "482913") || !strings.Contains(text, "482913") || !strings.Contains(text, "5 minutes") {
		t.Fatalf("subject must omit the code and text must carry it with the expiry: subject=%q text=%q", subject, text)
	}
	preview := html[strings.Index(html, `<div style="display:none`):]
	preview = preview[:strings.Index(preview, "</div>")]
	if strings.Contains(preview, "482913") || !strings.Contains(html, ">482913</div>") {
		t.Fatalf("code must render in the code block but not the hidden preview %q", preview)
	}
	if strings.Contains(html, "<b>Acme") || !strings.Contains(html, `alt="&lt;b&gt;Acme&lt;/b&gt; &amp; &#34;Co&#34;"`) || !strings.Contains(html, `&lt;b&gt;Acme&lt;/b&gt; &amp; &#34;Co&#34;</td>`) {
		t.Fatalf("app name markup must be escaped:\n%s", html)
	}
	if !strings.Contains(html, `<img class="ink" src="https://owneval.com/apple-touch-icon.png" width="28" height="28"`) || strings.Contains(html, "ZgotmplZ") {
		t.Fatalf("expected the logo tile and no rejected values:\n%s", html)
	}
	for _, color := range []string{"#090d1c", "#0f1529", "#1f2747", "#f1f3ff", "#8c96bf"} {
		// A one-palette theme keeps its colors in the dark block too.
		if strings.Count(html, color) < 2 || !strings.Contains(html, color+"!important") {
			t.Fatalf("theme color %s missing from inline or dark styles:\n%s", color, html)
		}
	}

	_, plain, _ := pbauth.DefaultEmailTemplate(pbauth.EmailTemplateContext{AppName: "Acme", Link: "https://acme.test/?reset=tok", Purpose: pbauth.EmailPurposeReset, Expires: 72 * time.Hour})
	if strings.Contains(plain, "<img") || !strings.Contains(plain, "#ffffff") || !strings.Contains(plain, "#0b0e12!important") ||
		!strings.Contains(plain, `href="https://acme.test/?reset=tok"`) || !strings.Contains(plain, "3 days") {
		t.Fatalf("default theme should show a wordmark, pbauth's palettes, one button and the expiry in days:\n%s", plain)
	}
}
