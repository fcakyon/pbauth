package pbauth

import (
	"cmp"
	"fmt"
	"html"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// EmailPurpose identifies why pbauth is sending an email OTP.
type EmailPurpose string

const (
	// EmailPurposeVerify verifies an account's email address with a numeric code.
	EmailPurposeVerify EmailPurpose = "verify"
	// EmailPurposeReset authorizes a password reset with a numeric code.
	EmailPurposeReset EmailPurpose = "reset"
	// EmailPurposeOTPLogin signs in without a password using a one-time code.
	EmailPurposeOTPLogin EmailPurpose = "otp_login"
)

// EmailTemplateContext carries localized OTP email rendering parameters passed to
// EmailAuthConfig.RenderEmail and DefaultEmailTemplate.
type EmailTemplateContext struct {
	AppName string
	AppURL  string
	Email   string
	Code    string
	OTPId   string
	Purpose EmailPurpose
	Locale  string
	Expires time.Duration
}

type emailCopy struct {
	dir     string
	subject func(appName, code string) string
	heading string
	intro   string
	expiry  func(minutes int) string
	ignore  string
}

type emailLocalePack struct {
	verify   emailCopy
	reset    emailCopy
	otpLogin emailCopy
}

var builtInEmailLocales = map[string]emailLocalePack{
	"en": {
		verify: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s verification code: %s", appName, code) },
			heading: "Verify your email",
			intro:   "Enter this code to confirm your email address:",
			expiry:  func(m int) string { return fmt.Sprintf("This code expires in %d minutes.", m) },
			ignore:  "If you didn't request this code, you can safely ignore this email.",
		},
		reset: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s password reset code: %s", appName, code) },
			heading: "Reset your password",
			intro:   "Enter this code to choose a new password:",
			expiry:  func(m int) string { return fmt.Sprintf("This code expires in %d minutes.", m) },
			ignore:  "If you didn't request a password reset, you can safely ignore this email.",
		},
		otpLogin: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s sign-in code: %s", appName, code) },
			heading: "Your one-time sign-in code",
			intro:   "Enter this code to sign in to your account:",
			expiry:  func(m int) string { return fmt.Sprintf("This code expires in %d minutes.", m) },
			ignore:  "If you didn't try to sign in, you can safely ignore this email.",
		},
	},
	"tr": {
		verify: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s doğrulama kodu: %s", appName, code) },
			heading: "E-postanı doğrula",
			intro:   "E-posta adresini onaylamak için bu kodu gir:",
			expiry:  func(m int) string { return fmt.Sprintf("Bu kod %d dakika içinde geçerliliğini yitirir.", m) },
			ignore:  "Bu kodu sen istemediysen bu e-postayı güvenle yok sayabilirsin.",
		},
		reset: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s şifre sıfırlama kodu: %s", appName, code) },
			heading: "Şifreni sıfırla",
			intro:   "Yeni bir şifre belirlemek için bu kodu gir:",
			expiry:  func(m int) string { return fmt.Sprintf("Bu kod %d dakika içinde geçerliliğini yitirir.", m) },
			ignore:  "Şifre sıfırlama talebinde bulunmadıysan bu e-postayı güvenle yok sayabilirsin.",
		},
		otpLogin: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s tek kullanımlık giriş kodu: %s", appName, code) },
			heading: "Tek kullanımlık giriş kodun",
			intro:   "Hesabına giriş yapmak için bu kodu gir:",
			expiry:  func(m int) string { return fmt.Sprintf("Bu kod %d dakika içinde geçerliliğini yitirir.", m) },
			ignore:  "Giriş yapmaya çalışmadıysan bu e-postayı güvenle yok sayabilirsin.",
		},
	},
	"ar": {
		verify: emailCopy{
			dir:     "rtl",
			subject: func(appName, code string) string { return fmt.Sprintf("رمز التحقق من %s: %s", appName, code) },
			heading: "تأكيد بريدك الإلكتروني",
			intro:   "أدخل هذا الرمز لتأكيد عنوان بريدك الإلكتروني:",
			expiry:  func(m int) string { return fmt.Sprintf("تنتهي صلاحية هذا الرمز خلال %d دقائق.", m) },
			ignore:  "إذا لم تطلب هذا الرمز، يمكنك تجاهل هذه الرسالة بأمان.",
		},
		reset: emailCopy{
			dir:     "rtl",
			subject: func(appName, code string) string { return fmt.Sprintf("رمز إعادة تعيين كلمة مرور %s: %s", appName, code) },
			heading: "إعادة تعيين كلمة المرور",
			intro:   "أدخل هذا الرمز لاختيار كلمة مرور جديدة:",
			expiry:  func(m int) string { return fmt.Sprintf("تنتهي صلاحية هذا الرمز خلال %d دقائق.", m) },
			ignore:  "إذا لم تطلب إعادة تعيين كلمة المرور، يمكنك تجاهل هذه الرسالة بأمان.",
		},
		otpLogin: emailCopy{
			dir:     "rtl",
			subject: func(appName, code string) string { return fmt.Sprintf("رمز تسجيل الدخول إلى %s: %s", appName, code) },
			heading: "رمز تسجيل الدخول لمرة واحدة",
			intro:   "أدخل هذا الرمز لتسجيل الدخول إلى حسابك:",
			expiry:  func(m int) string { return fmt.Sprintf("تنتهي صلاحية هذا الرمز خلال %d دقائق.", m) },
			ignore:  "إذا لم تحاول تسجيل الدخول، يمكنك تجاهل هذه الرسالة بأمان.",
		},
	},
	"es": {
		verify: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("Código de verificación de %s: %s", appName, code) },
			heading: "Verifica tu correo electrónico",
			intro:   "Introduce este código para confirmar tu dirección de correo:",
			expiry:  func(m int) string { return fmt.Sprintf("Este código caduca en %d minutos.", m) },
			ignore:  "Si no solicitaste este código, puedes ignorar este mensaje.",
		},
		reset: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("Código para restablecer tu contraseña de %s: %s", appName, code) },
			heading: "Restablece tu contraseña",
			intro:   "Introduce este código para elegir una nueva contraseña:",
			expiry:  func(m int) string { return fmt.Sprintf("Este código caduca en %d minutos.", m) },
			ignore:  "Si no solicitaste restablecer tu contraseña, puedes ignorar este mensaje.",
		},
		otpLogin: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("Código de acceso de %s: %s", appName, code) },
			heading: "Tu código de acceso de un solo uso",
			intro:   "Introduce este código para iniciar sesión en tu cuenta:",
			expiry:  func(m int) string { return fmt.Sprintf("Este código caduca en %d minutos.", m) },
			ignore:  "Si no intentaste iniciar sesión, puedes ignorar este mensaje.",
		},
	},
	"fr": {
		verify: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("Code de vérification %s : %s", appName, code) },
			heading: "Vérifiez votre adresse e-mail",
			intro:   "Saisissez ce code pour confirmer votre adresse e-mail :",
			expiry:  func(m int) string { return fmt.Sprintf("Ce code expire dans %d minutes.", m) },
			ignore:  "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",
		},
		reset: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("Code de réinitialisation %s : %s", appName, code) },
			heading: "Réinitialisez votre mot de passe",
			intro:   "Saisissez ce code pour choisir un nouveau mot de passe :",
			expiry:  func(m int) string { return fmt.Sprintf("Ce code expire dans %d minutes.", m) },
			ignore:  "Si vous n'avez pas demandé de réinitialisation, vous pouvez ignorer cet e-mail.",
		},
		otpLogin: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("Code de connexion %s : %s", appName, code) },
			heading: "Votre code de connexion à usage unique",
			intro:   "Saisissez ce code pour vous connecter à votre compte :",
			expiry:  func(m int) string { return fmt.Sprintf("Ce code expire dans %d minutes.", m) },
			ignore:  "Si vous n'avez pas tenté de vous connecter, vous pouvez ignorer cet e-mail.",
		},
	},
	"de": {
		verify: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s-Bestätigungscode: %s", appName, code) },
			heading: "E-Mail-Adresse bestätigen",
			intro:   "Gib diesen Code ein, um deine E-Mail-Adresse zu bestätigen:",
			expiry:  func(m int) string { return fmt.Sprintf("Dieser Code läuft in %d Minuten ab.", m) },
			ignore:  "Falls du diesen Code nicht angefordert hast, kannst du diese E-Mail ignorieren.",
		},
		reset: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s-Code zum Zurücksetzen des Passworts: %s", appName, code) },
			heading: "Passwort zurücksetzen",
			intro:   "Gib diesen Code ein, um ein neues Passwort festzulegen:",
			expiry:  func(m int) string { return fmt.Sprintf("Dieser Code läuft in %d Minuten ab.", m) },
			ignore:  "Falls du kein Zurücksetzen angefordert hast, kannst du diese E-Mail ignorieren.",
		},
		otpLogin: emailCopy{
			dir:     "ltr",
			subject: func(appName, code string) string { return fmt.Sprintf("%s-Anmeldecode: %s", appName, code) },
			heading: "Dein Einmal-Anmeldecode",
			intro:   "Gib diesen Code ein, um dich bei deinem Konto anzumelden:",
			expiry:  func(m int) string { return fmt.Sprintf("Dieser Code läuft in %d Minuten ab.", m) },
			ignore:  "Falls du nicht versucht hast, dich anzumelden, kannst du diese E-Mail ignorieren.",
		},
	},
}

func resolveRequestLocale(r *http.Request, cfg EmailAuthConfig) string {
	if cfg.LocaleFromRequest != nil && r != nil {
		if loc := strings.TrimSpace(cfg.LocaleFromRequest(r)); loc != "" {
			return loc
		}
	}
	if r != nil {
		if primary := parseAcceptLanguagePrimary(r.Header.Get("Accept-Language")); primary != "" {
			return primary
		}
	}
	return "en"
}

func parseAcceptLanguagePrimary(header string) string {
	bestTag := ""
	bestQ := -1.0
	for _, part := range strings.Split(header, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		tag := part
		q := 1.0
		if semi := strings.IndexByte(part, ';'); semi >= 0 {
			tag = strings.TrimSpace(part[:semi])
			params := strings.Split(part[semi+1:], ";")
			for _, p := range params {
				p = strings.TrimSpace(p)
				if strings.HasPrefix(strings.ToLower(p), "q=") {
					if parsed, err := strconv.ParseFloat(strings.TrimSpace(p[2:]), 64); err == nil {
						q = parsed
					}
				}
			}
		}
		if tag == "" || tag == "*" || q <= 0 {
			continue
		}
		if q > bestQ {
			bestQ = q
			bestTag = tag
		}
	}
	if bestTag == "" {
		return ""
	}
	return primaryLanguageTag(bestTag)
}

func primaryLanguageTag(tag string) string {
	cleaned := strings.ReplaceAll(strings.TrimSpace(tag), "_", "-")
	if cleaned == "" {
		return "en"
	}
	if dash := strings.IndexByte(cleaned, '-'); dash >= 0 {
		cleaned = cleaned[:dash]
	}
	cleaned = strings.ToLower(cleaned)
	if cleaned == "" {
		return "en"
	}
	return cleaned
}

func renderEmail(cfg EmailAuthConfig, ctx EmailTemplateContext) (subject, htmlBody, textBody string) {
	if cfg.RenderEmail != nil {
		if subj, h, txt, ok := cfg.RenderEmail(ctx); ok {
			return subj, h, txt
		}
	}
	return DefaultEmailTemplate(ctx)
}

// DefaultEmailTemplate renders pbauth's built-in localized HTML and plain-text OTP email
// for en, tr, ar (RTL), es, fr, and de, falling back to English for unknown locales.
func DefaultEmailTemplate(ctx EmailTemplateContext) (subject, htmlBody, textBody string) {
	lang := primaryLanguageTag(ctx.Locale)
	pack, ok := builtInEmailLocales[lang]
	if !ok {
		lang = "en"
		pack = builtInEmailLocales["en"]
	}

	var copy emailCopy
	switch ctx.Purpose {
	case EmailPurposeReset:
		copy = pack.reset
	case EmailPurposeOTPLogin:
		copy = pack.otpLogin
	default:
		copy = pack.verify
	}

	appName := cmp.Or(strings.TrimSpace(ctx.AppName), "pbauth")
	minutes := int((ctx.Expires + time.Minute - 1) / time.Minute)
	if minutes < 1 {
		minutes = 1
	}

	subject = copy.subject(appName, ctx.Code)
	expiryLine := copy.expiry(minutes)

	escapedApp := html.EscapeString(appName)
	escapedHeading := html.EscapeString(copy.heading)
	escapedIntro := html.EscapeString(copy.intro)
	escapedCode := html.EscapeString(ctx.Code)
	escapedExpiry := html.EscapeString(expiryLine)
	escapedIgnore := html.EscapeString(copy.ignore)

	align := "left"
	if copy.dir == "rtl" {
		align = "right"
	}

	htmlBody = fmt.Sprintf(`<!doctype html>
<html lang="%s" dir="%s">
<body dir="%s" style="margin:0;padding:24px;background:#f8fafc;color:#111827;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:%s;">
  <div style="max-width:460px;margin:0 auto;padding:28px;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;">
    <p style="margin:0 0 8px;font-size:13px;font-weight:600;color:#6b7280;">%s</p>
    <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;color:#111827;">%s</h1>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#374151;">%s</p>
    <div dir="ltr" style="margin:0 0 18px;padding:14px 16px;background:#f3f4f6;border-radius:8px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;font-weight:700;letter-spacing:0.25em;color:#111827;">%s</div>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#4b5563;">%s</p>
    <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">%s</p>
  </div>
</body>
</html>`, lang, copy.dir, copy.dir, align, escapedApp, escapedHeading, escapedIntro, escapedCode, escapedExpiry, escapedIgnore)

	textBody = fmt.Sprintf("%s\n\n%s\n%s\n\n%s\n%s\n%s\n", appName, copy.heading, copy.intro, ctx.Code, expiryLine, copy.ignore)
	return subject, htmlBody, textBody
}
