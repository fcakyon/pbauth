package pbauth

import (
	"bytes"
	"cmp"
	"fmt"
	"html/template"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// EmailPurpose identifies why pbauth is sending an auth email.
type EmailPurpose string

const (
	// EmailPurposeVerify confirms an account's email address with a code or a link.
	EmailPurposeVerify EmailPurpose = "verify"
	// EmailPurposeReset authorizes a password reset with a code or a link.
	EmailPurposeReset EmailPurpose = "reset"
	// EmailPurposeOTPLogin signs in without a password using a one-time code.
	EmailPurposeOTPLogin EmailPurpose = "otp_login"
	// EmailPurposeEmailChange confirms a new email address with a link sent to that address.
	EmailPurposeEmailChange EmailPurpose = "email_change"
)

// EmailColors holds one color scheme for auth emails as CSS hex colors.
type EmailColors struct {
	Page      string // background behind the card
	Surface   string // card and logo tile background
	Border    string // card, logo tile and code block border
	Ink       string // app name, heading, body text and code
	Muted     string // expiry and did-not-ask note
	Accent    string // button background
	AccentInk string // button text
}

// EmailTheme brands pbauth's auth emails. Empty fields fall back to pbauth's
// neutral palette from DESIGN.md.
type EmailTheme struct {
	// LogoURL is an absolute HTTPS image shown at 28 × 28 px on its own tile
	// beside the app name. Leave it empty to show the app name alone.
	LogoURL string
	// Light colors render by default.
	Light EmailColors
	// Dark colors apply under prefers-color-scheme: dark. Each empty field uses
	// the matching Light field, or pbauth's dark palette when that is empty too,
	// so a one-palette brand keeps its colors in dark mode.
	Dark EmailColors
}

var (
	defaultLightEmailColors = EmailColors{Page: "#f8fafc", Surface: "#ffffff", Border: "#e5e7eb", Ink: "#111827", Muted: "#6b7280", Accent: "#111827", AccentInk: "#ffffff"}
	defaultDarkEmailColors  = EmailColors{Page: "#0b0e12", Surface: "#13161b", Border: "#24282b", Ink: "#f4f4f5", Muted: "#a1a1aa", Accent: "#f4f4f5", AccentInk: "#0b0e12"}
)

func (c EmailColors) or(d EmailColors) EmailColors {
	return EmailColors{
		Page:      cmp.Or(c.Page, d.Page),
		Surface:   cmp.Or(c.Surface, d.Surface),
		Border:    cmp.Or(c.Border, d.Border),
		Ink:       cmp.Or(c.Ink, d.Ink),
		Muted:     cmp.Or(c.Muted, d.Muted),
		Accent:    cmp.Or(c.Accent, d.Accent),
		AccentInk: cmp.Or(c.AccentInk, d.AccentInk),
	}
}

func (t EmailTheme) resolved() EmailTheme {
	t.Dark = t.Dark.or(t.Light).or(defaultDarkEmailColors)
	t.Light = t.Light.or(defaultLightEmailColors)
	return t
}

// EmailTemplateContext carries localized auth email rendering parameters passed to
// EmailAuthConfig.RenderEmail and DefaultEmailTemplate.
type EmailTemplateContext struct {
	AppName string
	AppURL  string
	Email   string
	// Code is the one-time code of code emails. It is empty when Link is set.
	Code  string
	OTPId string
	// Link is the confirmation URL of link emails (link-mode verification and
	// reset, and email change). It is empty for code emails.
	Link    string
	Purpose EmailPurpose
	Locale  string
	Expires time.Duration
	// Theme is EmailAuthConfig.Theme with every empty field filled.
	Theme EmailTheme
}

type emailMessage struct {
	subject string // formats the app name
	heading string
	line    string
	button  string // link emails only
}

type emailLocale struct {
	dir                               string
	verifyCode, resetCode, signInCode emailMessage
	verifyLink, resetLink, changeLink emailMessage
	codeNote, linkNote                string // format the expiry
	span                              func(n int, unit expiryUnit) string
}

type expiryUnit int

const (
	unitMinutes expiryUnit = iota
	unitHours
	unitDays
)

// countedSpan formats a count with singular and plural unit forms per expiryUnit.
func countedSpan(forms [3][2]string) func(int, expiryUnit) string {
	return func(n int, unit expiryUnit) string {
		if n == 1 {
			return fmt.Sprintf("%d %s", n, forms[unit][0])
		}
		return fmt.Sprintf("%d %s", n, forms[unit][1])
	}
}

// arabicSpan follows Arabic counting: a singular or dual noun alone, a plural for 3 to 10 and a singular for 11 and up.
func arabicSpan(n int, unit expiryUnit) string {
	forms := [3][4]string{
		{"دقيقة واحدة", "دقيقتين", "دقائق", "دقيقة"},
		{"ساعة واحدة", "ساعتين", "ساعات", "ساعة"},
		{"يوم واحد", "يومين", "أيام", "يومًا"},
	}[unit]
	switch {
	case n == 1:
		return forms[0]
	case n == 2:
		return forms[1]
	case n%100 >= 3 && n%100 <= 10:
		return fmt.Sprintf("%d %s", n, forms[2])
	}
	return fmt.Sprintf("%d %s", n, forms[3])
}

var builtInEmailLocales = map[string]emailLocale{
	"en": {
		dir:        "ltr",
		verifyCode: emailMessage{subject: "Your %s verification code", heading: "Verify your email", line: "Enter this code to confirm your email address."},
		resetCode:  emailMessage{subject: "Your %s password reset code", heading: "Reset your password", line: "Enter this code to choose a new password."},
		signInCode: emailMessage{subject: "Your %s sign-in code", heading: "Your sign-in code", line: "Enter this code to sign in."},
		verifyLink: emailMessage{subject: "Verify your %s email", heading: "Verify your email", line: "Confirm this address to finish setting up your account.", button: "Verify email"},
		resetLink:  emailMessage{subject: "Reset your %s password", heading: "Reset your password", line: "Choose a new password for your account.", button: "Reset password"},
		changeLink: emailMessage{subject: "Confirm your new %s email", heading: "Confirm your new email", line: "Confirm this address to use it for your account.", button: "Confirm email"},
		codeNote:   "This code expires in %s. If you didn’t ask for it, you can ignore this email.",
		linkNote:   "This link expires in %s. If you didn’t ask for it, you can ignore this email.",
		span:       countedSpan([3][2]string{{"minute", "minutes"}, {"hour", "hours"}, {"day", "days"}}),
	},
	"tr": {
		dir:        "ltr",
		verifyCode: emailMessage{subject: "%s doğrulama kodun", heading: "E-postanı doğrula", line: "E-posta adresini onaylamak için bu kodu gir."},
		resetCode:  emailMessage{subject: "%s şifre sıfırlama kodun", heading: "Şifreni sıfırla", line: "Yeni bir şifre belirlemek için bu kodu gir."},
		signInCode: emailMessage{subject: "%s giriş kodun", heading: "Giriş kodun", line: "Giriş yapmak için bu kodu gir."},
		verifyLink: emailMessage{subject: "%s e-postanı doğrula", heading: "E-postanı doğrula", line: "Hesabını kurmayı bitirmek için bu adresi onayla.", button: "E-postayı doğrula"},
		resetLink:  emailMessage{subject: "%s şifreni sıfırla", heading: "Şifreni sıfırla", line: "Hesabın için yeni bir şifre belirle.", button: "Şifreyi sıfırla"},
		changeLink: emailMessage{subject: "Yeni %s e-postanı onayla", heading: "Yeni e-postanı onayla", line: "Bu adresi hesabında kullanmak için onayla.", button: "E-postayı onayla"},
		codeNote:   "Bu kodun süresi %s sonra dolar. Sen istemediysen bu e-postayı yok sayabilirsin.",
		linkNote:   "Bu bağlantının süresi %s sonra dolar. Sen istemediysen bu e-postayı yok sayabilirsin.",
		span:       countedSpan([3][2]string{{"dakika", "dakika"}, {"saat", "saat"}, {"gün", "gün"}}),
	},
	"ar": {
		dir:        "rtl",
		verifyCode: emailMessage{subject: "رمز التحقق من %s", heading: "تأكيد بريدك الإلكتروني", line: "أدخل هذا الرمز لتأكيد بريدك الإلكتروني."},
		resetCode:  emailMessage{subject: "رمز إعادة تعيين كلمة مرور %s", heading: "إعادة تعيين كلمة المرور", line: "أدخل هذا الرمز لاختيار كلمة مرور جديدة."},
		signInCode: emailMessage{subject: "رمز تسجيل الدخول إلى %s", heading: "رمز تسجيل الدخول", line: "أدخل هذا الرمز لتسجيل الدخول."},
		verifyLink: emailMessage{subject: "تأكيد بريدك الإلكتروني في %s", heading: "تأكيد بريدك الإلكتروني", line: "أكّد هذا العنوان لإكمال إعداد حسابك.", button: "تأكيد البريد الإلكتروني"},
		resetLink:  emailMessage{subject: "إعادة تعيين كلمة مرور %s", heading: "إعادة تعيين كلمة المرور", line: "اختر كلمة مرور جديدة لحسابك.", button: "إعادة تعيين كلمة المرور"},
		changeLink: emailMessage{subject: "تأكيد بريدك الإلكتروني الجديد في %s", heading: "تأكيد بريدك الإلكتروني الجديد", line: "أكّد هذا العنوان لاستخدامه في حسابك.", button: "تأكيد البريد الإلكتروني"},
		codeNote:   "تنتهي صلاحية هذا الرمز خلال %s. إذا لم تطلبه، يمكنك تجاهل هذه الرسالة.",
		linkNote:   "تنتهي صلاحية هذا الرابط خلال %s. إذا لم تطلبه، يمكنك تجاهل هذه الرسالة.",
		span:       arabicSpan,
	},
	"es": {
		dir:        "ltr",
		verifyCode: emailMessage{subject: "Tu código de verificación de %s", heading: "Verifica tu correo", line: "Introduce este código para confirmar tu correo."},
		resetCode:  emailMessage{subject: "Tu código para restablecer la contraseña de %s", heading: "Restablece tu contraseña", line: "Introduce este código para elegir una contraseña nueva."},
		signInCode: emailMessage{subject: "Tu código de acceso a %s", heading: "Tu código de acceso", line: "Introduce este código para iniciar sesión."},
		verifyLink: emailMessage{subject: "Verifica tu correo de %s", heading: "Verifica tu correo", line: "Confirma esta dirección para terminar de configurar tu cuenta.", button: "Verificar correo"},
		resetLink:  emailMessage{subject: "Restablece tu contraseña de %s", heading: "Restablece tu contraseña", line: "Elige una contraseña nueva para tu cuenta.", button: "Restablecer contraseña"},
		changeLink: emailMessage{subject: "Confirma tu nuevo correo de %s", heading: "Confirma tu nuevo correo", line: "Confirma esta dirección para usarla en tu cuenta.", button: "Confirmar correo"},
		codeNote:   "Este código caduca en %s. Si no lo pediste, puedes ignorar este correo.",
		linkNote:   "Este enlace caduca en %s. Si no lo pediste, puedes ignorar este correo.",
		span:       countedSpan([3][2]string{{"minuto", "minutos"}, {"hora", "horas"}, {"día", "días"}}),
	},
	"fr": {
		dir:        "ltr",
		verifyCode: emailMessage{subject: "Votre code de vérification %s", heading: "Vérifiez votre adresse e-mail", line: "Saisissez ce code pour confirmer votre adresse e-mail."},
		resetCode:  emailMessage{subject: "Votre code de réinitialisation %s", heading: "Réinitialisez votre mot de passe", line: "Saisissez ce code pour choisir un nouveau mot de passe."},
		signInCode: emailMessage{subject: "Votre code de connexion %s", heading: "Votre code de connexion", line: "Saisissez ce code pour vous connecter."},
		verifyLink: emailMessage{subject: "Vérifiez votre adresse e-mail %s", heading: "Vérifiez votre adresse e-mail", line: "Confirmez cette adresse pour finir de configurer votre compte.", button: "Vérifier l’adresse"},
		resetLink:  emailMessage{subject: "Réinitialisez votre mot de passe %s", heading: "Réinitialisez votre mot de passe", line: "Choisissez un nouveau mot de passe pour votre compte.", button: "Réinitialiser le mot de passe"},
		changeLink: emailMessage{subject: "Confirmez votre nouvelle adresse e-mail %s", heading: "Confirmez votre nouvelle adresse e-mail", line: "Confirmez cette adresse pour l’utiliser avec votre compte.", button: "Confirmer l’adresse"},
		codeNote:   "Ce code expire dans %s. Si vous ne l’avez pas demandé, vous pouvez ignorer cet e-mail.",
		linkNote:   "Ce lien expire dans %s. Si vous ne l’avez pas demandé, vous pouvez ignorer cet e-mail.",
		span:       countedSpan([3][2]string{{"minute", "minutes"}, {"heure", "heures"}, {"jour", "jours"}}),
	},
	"de": {
		dir:        "ltr",
		verifyCode: emailMessage{subject: "Dein Bestätigungscode für %s", heading: "E-Mail-Adresse bestätigen", line: "Gib diesen Code ein, um deine E-Mail-Adresse zu bestätigen."},
		resetCode:  emailMessage{subject: "Dein Code zum Zurücksetzen des Passworts für %s", heading: "Passwort zurücksetzen", line: "Gib diesen Code ein, um ein neues Passwort festzulegen."},
		signInCode: emailMessage{subject: "Dein Anmeldecode für %s", heading: "Dein Anmeldecode", line: "Gib diesen Code ein, um dich anzumelden."},
		verifyLink: emailMessage{subject: "Bestätige deine E-Mail-Adresse für %s", heading: "E-Mail-Adresse bestätigen", line: "Bestätige diese Adresse, um dein Konto fertig einzurichten.", button: "E-Mail bestätigen"},
		resetLink:  emailMessage{subject: "Setze dein Passwort für %s zurück", heading: "Passwort zurücksetzen", line: "Lege ein neues Passwort für dein Konto fest.", button: "Passwort zurücksetzen"},
		changeLink: emailMessage{subject: "Bestätige deine neue E-Mail-Adresse für %s", heading: "Neue E-Mail-Adresse bestätigen", line: "Bestätige diese Adresse, um sie für dein Konto zu nutzen.", button: "E-Mail bestätigen"},
		codeNote:   "Dieser Code läuft in %s ab. Falls du ihn nicht angefordert hast, kannst du diese E-Mail ignorieren.",
		linkNote:   "Dieser Link läuft in %s ab. Falls du ihn nicht angefordert hast, kannst du diese E-Mail ignorieren.",
		span:       countedSpan([3][2]string{{"Minute", "Minuten"}, {"Stunde", "Stunden"}, {"Tag", "Tagen"}}),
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

// emailLayout follows the email-design skill's layout: a "light only"
// color-scheme meta so Gmail apps keep the colors, a :root light dark rule so
// Apple Mail applies the dark block instead of recoloring, presentation tables
// up to 560 px and inline light colors.
var emailLayout = template.Must(template.New("email").Parse(`<!doctype html>
<html lang="{{.Lang}}" dir="{{.Dir}}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><title>{{.Subject}}</title>
<style>:root{color-scheme:light dark}a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important;font:inherit!important}@media (prefers-color-scheme:dark){.page{background-color:{{.Dark.Page}}!important}.surface{background-color:{{.Dark.Surface}}!important;border-color:{{.Dark.Border}}!important}.ink{color:{{.Dark.Ink}}!important}.muted{color:{{.Dark.Muted}}!important}.code{background-color:{{.Dark.Page}}!important;border-color:{{.Dark.Border}}!important;color:{{.Dark.Ink}}!important}.action{background-color:{{.Dark.Accent}}!important}.action-ink{color:{{.Dark.AccentInk}}!important}}</style></head>
<body class="page" dir="{{.Dir}}" style="margin:0;padding:0;background-color:{{.Light.Page}};color:{{.Light.Ink}};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">{{.Line}}</div>
<table class="page" role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="{{.Light.Page}}" style="background-color:{{.Light.Page}}"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px">
<tr><td style="padding:0 0 20px"><table role="presentation" cellspacing="0" cellpadding="0"><tr>
{{- if .LogoURL}}<td class="surface" bgcolor="{{.Light.Surface}}" style="padding:5px;background-color:{{.Light.Surface}};border:1px solid {{.Light.Border}};border-radius:10px"><img class="ink" src="{{.LogoURL}}" width="28" height="28" alt="{{.AppName}}" style="display:block;width:28px;height:28px;border:0;border-radius:6px;font-size:10px;line-height:28px;text-align:center;color:{{.Light.Ink}}"></td><td style="width:10px"></td>{{end -}}
<td class="ink" style="font-size:17px;line-height:1.3;font-weight:600;color:{{.Light.Ink}}">{{.AppName}}</td></tr></table></td></tr>
<tr><td class="surface" bgcolor="{{.Light.Surface}}" style="padding:32px 28px;background-color:{{.Light.Surface}};border:1px solid {{.Light.Border}};border-radius:14px">
<h1 class="ink" style="margin:0 0 8px;font-size:22px;line-height:1.3;font-weight:600;color:{{.Light.Ink}}">{{.Heading}}</h1>
<p class="ink" style="margin:0 0 24px;font-size:15px;line-height:1.5;color:{{.Light.Ink}}">{{.Line}}</p>
{{if .Link -}}
<table role="presentation" cellspacing="0" cellpadding="0"><tr><td class="action" bgcolor="{{.Light.Accent}}" style="background-color:{{.Light.Accent}};border-radius:8px"><a class="action-ink" href="{{.Link}}" style="display:inline-block;padding:12px 22px;font-size:15px;line-height:1.3;font-weight:600;color:{{.Light.AccentInk}};text-decoration:none">{{.Button}}</a></td></tr></table>
{{- else -}}
<div class="code" dir="ltr" style="padding:16px 8px;background-color:{{.Light.Page}};border:1px solid {{.Light.Border}};border-radius:8px;text-align:center;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:30px;line-height:1.2;font-weight:600;letter-spacing:6px;text-indent:6px;color:{{.Light.Ink}};user-select:all">{{.Code}}</div>
{{- end}}
<p class="muted" style="margin:24px 0 0;font-size:13px;line-height:1.5;color:{{.Light.Muted}}">{{.Note}}</p>
</td></tr></table></td></tr></table>
</body>
</html>`))

// DefaultEmailTemplate renders pbauth's built-in localized HTML and plain-text
// auth email in ctx.Theme for en, tr, ar (RTL), es, fr, and de, falling back to
// English for unknown locales. It shows ctx.Link as a button when set, and
// ctx.Code otherwise.
func DefaultEmailTemplate(ctx EmailTemplateContext) (subject, htmlBody, textBody string) {
	lang := primaryLanguageTag(ctx.Locale)
	loc, ok := builtInEmailLocales[lang]
	if !ok {
		lang = "en"
		loc = builtInEmailLocales["en"]
	}

	msg, note := loc.verifyCode, loc.codeNote
	if ctx.Link != "" {
		msg, note = loc.verifyLink, loc.linkNote
		switch ctx.Purpose {
		case EmailPurposeReset:
			msg = loc.resetLink
		case EmailPurposeEmailChange:
			msg = loc.changeLink
		}
	} else if ctx.Purpose == EmailPurposeReset {
		msg = loc.resetCode
	} else if ctx.Purpose == EmailPurposeOTPLogin {
		msg = loc.signInCode
	}

	appName := cmp.Or(strings.TrimSpace(ctx.AppName), "pbauth")
	subject = fmt.Sprintf(msg.subject, appName)
	note = fmt.Sprintf(note, loc.span(expiryParts(ctx.Expires)))
	theme := ctx.Theme.resolved() // callers may pass their own partial Theme

	var buf bytes.Buffer
	if err := emailLayout.Execute(&buf, map[string]any{
		"Lang": lang, "Dir": loc.dir, "Subject": subject, "AppName": appName, "LogoURL": theme.LogoURL,
		"Heading": msg.heading, "Line": msg.line, "Code": ctx.Code, "Link": ctx.Link, "Button": msg.button, "Note": note,
		"Light": theme.Light, "Dark": theme.Dark,
	}); err != nil {
		panic(err) // the layout only fails on a template bug, which every test render catches
	}

	textBody = fmt.Sprintf("%s\n\n%s\n\n%s\n\n%s\n", msg.heading, msg.line, cmp.Or(ctx.Code, ctx.Link), note)
	return subject, buf.String(), textBody
}

// expiryParts rounds d up to whole minutes and expresses it in the largest unit that divides it evenly.
func expiryParts(d time.Duration) (int, expiryUnit) {
	m := max(int((d+time.Minute-1)/time.Minute), 1)
	switch {
	case m%(24*60) == 0:
		return m / (24 * 60), unitDays
	case m%60 == 0:
		return m / 60, unitHours
	}
	return m, unitMinutes
}
