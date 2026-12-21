package pbauth

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/hook"
	"github.com/pocketbase/pocketbase/tools/security"
	"golang.org/x/oauth2"
)

const (
	oauthStateCookieName = "__pbauth_oauth_state"
	oauthStateCookiePath = "/api/oauth2-redirect"
	oauthStatePrefix     = "pbauth_"
	oauthTxStorePrefix   = "__pbauth_st_"
	oauthTkStorePrefix   = "__pbauth_tk_"
	appleNameStorePrefix = "@redirect_name_"
	oauthTxTTL           = 10 * time.Minute
	oauthTicketTTL       = 60 * time.Second
	// A start keeps return_to in memory for oauthTxTTL, so one over this cap keeps only its path, or "/" if that is over too.
	// 3 KB keeps the callback headers inside nginx's default 4 KB proxy_buffer_size.
	maxReturnToLen = 3072
)

var (
	oauthTxMu     sync.Mutex
	oauthTicketMu sync.Mutex
)

type pendingOAuthTx struct {
	Provider          string
	CanonicalProvider string
	CodeVerifier      string
	RedirectURL       string
	ReturnTo          string
	Mode              string
	CookieHash        string
	AppleName         string
	ExpiresAt         time.Time
}

type pendingOAuthTicket struct {
	Provider          string
	CanonicalProvider string
	Code              string
	CodeVerifier      string
	RedirectURL       string
	Mode              string
	ExpiresAt         time.Time
}

func registerRedirectRoutes(se *core.ServeEvent, cfg Config) {
	if se == nil || se.Router == nil {
		return
	}

	prefix := cfg.routePrefix()
	routerRef := se.Router
	serverRef := se.Server
	var fallbackMux http.Handler
	var muxOnce sync.Once

	dispatchInternal := func() http.Handler {
		if serverRef != nil && serverRef.Handler != nil {
			return serverRef.Handler
		}
		muxOnce.Do(func() {
			fallbackMux, _ = routerRef.BuildMux()
		})
		return fallbackMux
	}

	// The start URL can hold a login_hint email and the redirect the provider's code.
	skipLog := apis.SkipSuccessActivityLog()
	se.Router.Bind(&hook.Handler[*core.RequestEvent]{
		// The handler below answers without Next, so PocketBase's own skip middleware on this route never runs.
		Id:       "pbauthSameTabRedirectLog_" + cfg.collectionName(),
		Priority: apis.DefaultRateLimitMiddlewarePriority + 1,
		Func: func(e *core.RequestEvent) error {
			if e.Request.URL.Path != oauthStateCookiePath {
				return e.Next()
			}
			return skipLog.Func(e)
		},
	}, &hook.Handler[*core.RequestEvent]{
		Id:       "pbauthSameTabRedirect_" + cfg.collectionName(),
		Priority: apis.DefaultRateLimitMiddlewarePriority + 1,
		Func: func(e *core.RequestEvent) error {
			if e.Request.URL.Path != oauthStateCookiePath {
				return e.Next()
			}
			return handleSameTabOAuthRedirect(e)
		},
	})

	se.Router.GET(prefix+"/oauth/{provider}/start", func(e *core.RequestEvent) error {
		return handleOAuthStart(e, cfg)
	}).Bind(skipLog)

	se.Router.POST(prefix+"/oauth/exchange", func(e *core.RequestEvent) error {
		return handleOAuthExchange(e, cfg, dispatchInternal())
	})
}

func handleOAuthStart(e *core.RequestEvent, cfg Config) error {
	q := e.Request.URL.Query()
	returnTo := sanitizeReturnTo(cmp.Or(q.Get("return_to"), q.Get("returnTo")))
	mode := normalizeOAuthMode(q.Get("mode"))
	loginHint := strings.TrimSpace(q.Get("login_hint"))
	prompt := strings.TrimSpace(q.Get("prompt"))

	rawProvider := e.Request.PathValue("provider")
	pbProvider := PocketBaseProviderName(rawProvider)
	canonical := CanonicalProviderKey(pbProvider)

	if !cfg.isProviderAllowed(pbProvider) {
		if wantsJSON(e.Request) {
			return e.ForbiddenError("This sign-in provider is not enabled.", nil)
		}
		return redirectError(e, returnTo, "failed", canonical)
	}

	col, err := e.App.FindCachedCollectionByNameOrId(cfg.collectionName())
	if err != nil || col == nil || !col.OAuth2.Enabled {
		if wantsJSON(e.Request) {
			return e.NotFoundError("Sign-in provider is not available.", nil)
		}
		return redirectError(e, returnTo, "failed", canonical)
	}

	providerConfig, ok := col.OAuth2.GetProviderConfig(pbProvider)
	if !ok {
		if wantsJSON(e.Request) {
			return e.NotFoundError("Sign-in provider is not available.", nil)
		}
		return redirectError(e, returnTo, "failed", canonical)
	}

	provider, err := providerConfig.InitProvider()
	if err != nil {
		if wantsJSON(e.Request) {
			return e.InternalServerError("Failed to initialize sign-in provider.", err)
		}
		authFailure("error", "provider_init")
		return redirectError(e, returnTo, "failed", canonical)
	}

	redirectURL := resolveBaseURL(e) + "/api/oauth2-redirect"
	provider.SetRedirectURL(redirectURL)
	provider.SetScopes(defaultScopesForProvider(pbProvider, provider.Scopes()))

	state := oauthStatePrefix + security.RandomString(40)
	codeVerifier := security.RandomString(64)

	var opts []oauth2.AuthCodeOption
	if provider.PKCE() {
		opts = append(opts,
			oauth2.SetAuthURLParam("code_challenge", s256Challenge(codeVerifier)),
			oauth2.SetAuthURLParam("code_challenge_method", "S256"),
		)
	}
	if pbProvider == ProviderApple {
		opts = append(opts, oauth2.SetAuthURLParam("response_mode", "form_post"))
	}
	if supportsLoginHintAndPrompt(pbProvider) {
		if loginHint != "" {
			opts = append(opts, oauth2.SetAuthURLParam("login_hint", loginHint))
		} else if prompt != "" {
			opts = append(opts, oauth2.SetAuthURLParam("prompt", prompt))
		}
	} else if pbProvider == ProviderGitHub && loginHint != "" {
		opts = append(opts, oauth2.SetAuthURLParam("login", loginHint))
	}

	authURL := provider.BuildAuthURL(state, opts...)

	cookieToken := security.RandomString(32)
	tx := pendingOAuthTx{
		Provider:          pbProvider,
		CanonicalProvider: canonical,
		CodeVerifier:      codeVerifier,
		RedirectURL:       redirectURL,
		ReturnTo:          returnTo,
		Mode:              mode,
		CookieHash:        sha256Hex(cookieToken),
		ExpiresAt:         time.Now().Add(oauthTxTTL),
	}

	now := time.Now()
	oauthTxMu.Lock()
	pruneExpiredOAuthEntries(e.App, now)
	e.App.Store().Set(oauthTxStorePrefix+state, tx)
	oauthTxMu.Unlock()

	e.SetCookie(&http.Cookie{
		Name:     oauthStateCookieName,
		Value:    cookieToken,
		Path:     oauthStateCookiePath,
		MaxAge:   int(oauthTxTTL.Seconds()),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPSRequest(e.Request, trustsProxyHeaders(e.App)) || strings.HasPrefix(strings.ToLower(redirectURL), "https://"),
	})
	e.Response.Header().Set("Cache-Control", "no-store")
	e.Response.Header().Set("Pragma", "no-cache")

	return e.Redirect(http.StatusFound, authURL)
}

func handleSameTabOAuthRedirect(e *core.RequestEvent) error {
	if e.Request.Method == http.MethodPost {
		return redirectFormPostToGet(e)
	}

	q := e.Request.URL.Query()
	state := q.Get("state")
	if !strings.HasPrefix(state, oauthStatePrefix) {
		return e.Next()
	}
	code, errParam := q.Get("code"), q.Get("error")

	e.SetCookie(&http.Cookie{
		Name:     oauthStateCookieName,
		Value:    "",
		Path:     oauthStateCookiePath,
		MaxAge:   -1,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   isHTTPSRequest(e.Request, trustsProxyHeaders(e.App)) || strings.HasPrefix(strings.ToLower(resolveBaseURL(e)), "https://"),
	})
	e.Response.Header().Set("Cache-Control", "no-store")
	e.Response.Header().Set("Pragma", "no-cache")

	tx, ok := takePendingTx(e.App, state)
	if !ok || time.Now().After(tx.ExpiresAt) {
		return redirectError(e, "/", "expired", "")
	}

	cookie, err := e.Request.Cookie(oauthStateCookieName)
	if err != nil || cookie == nil || cookie.Value == "" {
		return redirectError(e, tx.ReturnTo, "expired", tx.CanonicalProvider)
	}
	if subtle.ConstantTimeCompare([]byte(sha256Hex(cookie.Value)), []byte(tx.CookieHash)) != 1 {
		return redirectError(e, tx.ReturnTo, "expired", tx.CanonicalProvider)
	}

	if errParam != "" || strings.TrimSpace(code) == "" {
		if errParam == "server_error" || errParam == "temporarily_unavailable" {
			authFailure("warn", "provider_unavailable")
		}
		return redirectError(e, tx.ReturnTo, mapOAuthErrorReason(errParam), tx.CanonicalProvider)
	}

	if tx.AppleName != "" {
		e.App.Store().Set(appleNameStorePrefix+code, tx.AppleName)
	}

	ticket := security.RandomString(40)
	oauthTicketMu.Lock()
	pruneExpiredOAuthEntries(e.App, time.Now())
	e.App.Store().Set(oauthTkStorePrefix+ticket, pendingOAuthTicket{
		Provider:          tx.Provider,
		CanonicalProvider: tx.CanonicalProvider,
		Code:              code,
		CodeVerifier:      tx.CodeVerifier,
		RedirectURL:       tx.RedirectURL,
		Mode:              tx.Mode,
		ExpiresAt:         time.Now().Add(oauthTicketTTL),
	})
	oauthTicketMu.Unlock()

	frag := url.Values{
		"pbauth_ticket":   {ticket},
		"pbauth_mode":     {tx.Mode},
		"pbauth_provider": {tx.CanonicalProvider},
	}.Encode()

	return e.Redirect(http.StatusSeeOther, appendFragment(tx.ReturnTo, frag))
}

// redirectFormPostToGet answers an Apple form_post with a 303 GET, which carries the SameSite=Lax binding
// cookie that the cross-site POST omits. Apple's user JSON stays out of the URL, only its name is kept on the tx.
func redirectFormPostToGet(e *core.RequestEvent) error {
	rawBody, err := io.ReadAll(io.LimitReader(e.Request.Body, 1<<20))
	if err != nil {
		return e.Next()
	}
	values, err := url.ParseQuery(string(rawBody))
	if err != nil || !strings.HasPrefix(values.Get("state"), oauthStatePrefix) {
		e.Request.Body = io.NopCloser(bytes.NewReader(rawBody))
		return e.Next()
	}
	if name := parseAppleUserName(values.Get("user")); name != "" {
		key := oauthTxStorePrefix + values.Get("state")
		oauthTxMu.Lock()
		if tx, ok := e.App.Store().Get(key).(pendingOAuthTx); ok {
			tx.AppleName = name
			e.App.Store().Set(key, tx)
		}
		oauthTxMu.Unlock()
	}
	params := url.Values{"state": values["state"], "code": values["code"], "error": values["error"]}
	e.Response.Header().Set("Cache-Control", "no-store")
	e.Response.Header().Set("Pragma", "no-cache")
	return e.Redirect(http.StatusSeeOther, oauthStateCookiePath+"?"+params.Encode())
}

func handleOAuthExchange(e *core.RequestEvent, cfg Config, nextHandler http.Handler) error {
	e.Response.Header().Set("Cache-Control", "no-store")
	e.Response.Header().Set("Pragma", "no-cache")
	if e.Request.Header.Get("X-PBAuth-Internal") != "" {
		return e.BadRequestError("Invalid OAuth exchange request.", nil)
	}

	var in struct {
		Ticket string `json:"ticket"`
	}
	if err := e.BindBody(&in); err != nil || strings.TrimSpace(in.Ticket) == "" {
		return e.BadRequestError("Sign-in session expired. Please try again.", nil)
	}

	tk, ok := takePendingTicket(e.App, strings.TrimSpace(in.Ticket))
	if !ok || time.Now().After(tk.ExpiresAt) {
		return e.BadRequestError("Sign-in session expired. Please try again.", nil)
	}

	payload, err := json.Marshal(map[string]string{
		"provider":     tk.Provider,
		"code":         tk.Code,
		"codeVerifier": tk.CodeVerifier,
		"redirectURL":  tk.RedirectURL,
	})
	if err != nil {
		return err
	}

	if nextHandler == nil {
		return e.InternalServerError("OAuth exchange handler is not ready.", nil)
	}

	targetPath := "/api/collections/" + url.PathEscape(cfg.collectionName()) + "/auth-with-oauth2"
	innerReq := e.Request.Clone(e.Request.Context())
	innerReq.Method = http.MethodPost
	innerReq.URL.Path = targetPath
	innerReq.URL.RawPath = ""
	innerReq.URL.RawQuery = ""
	innerReq.URL.Fragment = ""
	innerReq.RequestURI = targetPath
	innerReq.ContentLength = int64(len(payload))
	innerReq.Body = io.NopCloser(bytes.NewReader(payload))
	innerReq.GetBody = func() (io.ReadCloser, error) {
		return io.NopCloser(bytes.NewReader(payload)), nil
	}

	// The outer response is already gzipped by apis.Gzip(), so the inner one must stay plain.
	innerReq.Header.Del("Accept-Encoding")
	for _, hdr := range cfg.proofHeaders() {
		innerReq.Header.Del(hdr)
	}
	innerReq.Header.Set("Content-Type", "application/json")
	innerReq.Header.Set("Accept", "application/json")
	innerReq.Header.Set("X-PBAuth-Internal", "1")
	if tk.Mode == "connect" {
		innerReq.Header.Set(cfg.proofHeaders()[0], "1")
	} else {
		innerReq.Header.Del("Authorization")
	}

	nextHandler.ServeHTTP(e.Response, innerReq)
	return nil
}

func takePendingTx(app core.App, state string) (pendingOAuthTx, bool) {
	key := oauthTxStorePrefix + state
	oauthTxMu.Lock()
	defer oauthTxMu.Unlock()
	raw := app.Store().Get(key)
	app.Store().Remove(key)
	tx, ok := raw.(pendingOAuthTx)
	return tx, ok
}

func takePendingTicket(app core.App, ticket string) (pendingOAuthTicket, bool) {
	key := oauthTkStorePrefix + ticket
	oauthTicketMu.Lock()
	defer oauthTicketMu.Unlock()
	raw := app.Store().Get(key)
	app.Store().Remove(key)
	tk, ok := raw.(pendingOAuthTicket)
	return tk, ok
}

func sanitizeReturnTo(raw string) string {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return "/"
	}
	if !strings.HasPrefix(raw, "/") || strings.HasPrefix(raw, "//") || strings.HasPrefix(raw, `/\`) {
		return "/"
	}
	for i := 0; i < len(raw); i++ {
		b := raw[i]
		if b <= 0x1f || b == 0x7f || b == '\\' {
			return "/"
		}
	}
	lower := strings.ToLower(raw)
	if strings.Contains(lower, "%5c") || strings.HasPrefix(lower, "/%2f") {
		return "/"
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "" || u.Host != "" || u.User != nil {
		return "/"
	}
	path := u.EscapedPath()
	if !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return "/"
	}
	out := path
	if u.RawQuery != "" {
		out += "?" + u.RawQuery
	}
	if frag := u.EscapedFragment(); frag != "" {
		out += "#" + frag
	}
	if len(out) <= maxReturnToLen {
		return out
	}
	// Keep the path, which is usually the sign-in page that finishes the return.
	if len(path) <= maxReturnToLen {
		return path
	}
	return "/"
}

func normalizeOAuthMode(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), "connect") {
		return "connect"
	}
	return "login"
}

func mapOAuthErrorReason(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "access_denied", "cancel", "cancelled", "canceled", "user_cancelled", "user_canceled", "user_cancelled_authorize", "user_cancelled_login", "oauth_cancelled", "oauth_canceled":
		return "cancelled"
	case "expired", "oauth_expired", "state_expired", "expired_state", "session_expired", "invalid_state":
		return "expired"
	default:
		return "failed"
	}
}

func authFailure(level, code string) {
	_ = json.NewEncoder(os.Stderr).Encode(map[string]any{
		"openship": "application.failure", "level": level, "journey": "pbauth", "code": code,
	})
}

func redirectError(e *core.RequestEvent, returnTo, reason, provider string) error {
	params := url.Values{"auth_error": {reason}}
	if provider != "" {
		params.Set("auth_provider", provider)
	}
	return e.Redirect(http.StatusSeeOther, appendQuery(returnTo, params))
}

func appendQuery(target string, add url.Values) string {
	base, frag, hasFrag := strings.Cut(target, "#")
	sep := "?"
	if strings.Contains(base, "?") {
		sep = "&"
	}
	out := base + sep + add.Encode()
	if hasFrag {
		out += "#" + frag
	}
	return out
}

func appendFragment(target, fragParams string) string {
	base, existingFrag, _ := strings.Cut(target, "#")
	if existingFrag != "" {
		return base + "#" + existingFrag + "&" + fragParams
	}
	return base + "#" + fragParams
}

func trustsProxyHeaders(app core.App) bool {
	return app != nil && len(app.Settings().TrustedProxy.Headers) > 0
}

func resolveBaseURL(e *core.RequestEvent) string {
	if pub := strings.TrimRight(strings.TrimSpace(os.Getenv("PUBLIC_URL")), "/"); pub != "" {
		return pub
	}
	if e != nil && e.App != nil {
		if appURL := strings.TrimRight(strings.TrimSpace(e.App.Settings().Meta.AppURL), "/"); appURL != "" && !strings.Contains(appURL, "localhost") && !strings.HasSuffix(appURL, ".local") {
			return appURL
		}
	}
	trustProxy := false
	if e != nil {
		trustProxy = trustsProxyHeaders(e.App)
	}
	scheme := "http"
	var host string
	if e != nil && e.Request != nil {
		if isHTTPSRequest(e.Request, trustProxy) {
			scheme = "https"
		}
		host = strings.TrimSpace(e.Request.Host)
		if trustProxy {
			if fwdHost := strings.TrimSpace(strings.Split(e.Request.Header.Get("X-Forwarded-Host"), ",")[0]); fwdHost != "" {
				host = fwdHost
			}
		}
	}
	if host == "" {
		host = "127.0.0.1:8090"
	}
	return scheme + "://" + host
}

func isHTTPSRequest(r *http.Request, trustProxy bool) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	if !trustProxy {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]), "https")
}

func wantsJSON(r *http.Request) bool {
	if r == nil {
		return false
	}
	accept := strings.ToLower(r.Header.Get("Accept"))
	return strings.Contains(accept, "application/json") && !strings.Contains(accept, "text/html")
}

func defaultScopesForProvider(pbProvider string, existing []string) []string {
	var defaults []string
	var pbStock [][]string
	switch pbProvider {
	case ProviderGoogle:
		defaults = []string{"openid", "email", "profile"}
		pbStock = [][]string{
			{"https://www.googleapis.com/auth/userinfo.profile", "https://www.googleapis.com/auth/userinfo.email"},
		}
	case ProviderMicrosoft:
		defaults = []string{"openid", "email", "profile", "User.Read"}
		pbStock = [][]string{
			{"User.Read"},
			{"User.Read", "openid"},
		}
	case ProviderGitHub:
		defaults = []string{"read:user", "user:email"}
	case ProviderApple:
		defaults = []string{"name", "email"}
	case ProviderHuggingFace:
		defaults = []string{"openid", "profile", "email"}
		pbStock = [][]string{
			{"openid", "email", "profile"},
		}
	case ProviderChatGPT:
		defaults = []string{"openid", "email", "profile"}
	default:
		return slices.Clone(existing)
	}
	if len(existing) == 0 || matchesScopeSet(existing, defaults) {
		return slices.Clone(defaults)
	}
	for _, stock := range pbStock {
		if matchesScopeSet(existing, stock) {
			return slices.Clone(defaults)
		}
	}
	return slices.Clone(existing)
}

func matchesScopeSet(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for _, item := range a {
		if !slices.Contains(b, item) {
			return false
		}
	}
	return true
}

func supportsLoginHintAndPrompt(pbProvider string) bool {
	switch pbProvider {
	case ProviderGoogle, ProviderMicrosoft, ProviderHuggingFace, ProviderChatGPT:
		return true
	default:
		return false
	}
}

func parseAppleUserName(raw string) string {
	var payload struct {
		Name struct {
			FirstName string `json:"firstName"`
			LastName  string `json:"lastName"`
		} `json:"name"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return ""
	}
	var parts []string
	if f := strings.TrimSpace(payload.Name.FirstName); f != "" {
		parts = append(parts, f)
	}
	if l := strings.TrimSpace(payload.Name.LastName); l != "" {
		parts = append(parts, l)
	}
	return strings.Join(parts, " ")
}

func s256Challenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func sha256Hex(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func pruneExpiredOAuthEntries(app core.App, now time.Time) {
	if app == nil {
		return
	}
	store := app.Store()
	for _, key := range store.Keys() {
		switch {
		case strings.HasPrefix(key, oauthTxStorePrefix):
			if tx, ok := store.Get(key).(pendingOAuthTx); ok && now.After(tx.ExpiresAt) {
				store.Remove(key)
			}
		case strings.HasPrefix(key, oauthTkStorePrefix):
			if tk, ok := store.Get(key).(pendingOAuthTicket); ok && now.After(tk.ExpiresAt) {
				store.Remove(key)
			}
		}
	}
}

func ensureOAuthRateLimitRules(app core.App, cfg Config) error {
	if app == nil {
		return nil
	}
	prefix := cfg.routePrefix()
	desired := []core.RateLimitRule{
		{Label: "GET " + prefix + "/oauth/", MaxRequests: 60, Duration: 60},
		{Label: "POST " + prefix + "/oauth/exchange", MaxRequests: 40, Duration: 60},
		{Label: "POST " + prefix + "/otp/verify/request", MaxRequests: 5, Duration: 60},
		{Label: "POST " + prefix + "/otp/verify/confirm", MaxRequests: 5, Duration: 180},
		{Label: "POST " + prefix + "/otp/reset/request", MaxRequests: 5, Duration: 60},
		{Label: "POST " + prefix + "/otp/reset/confirm", MaxRequests: 5, Duration: 180},
	}
	settings := app.Settings()
	changed := false
	for _, rule := range desired {
		if !slices.ContainsFunc(settings.RateLimits.Rules, func(r core.RateLimitRule) bool {
			return r.Label == rule.Label && r.Audience == rule.Audience
		}) {
			settings.RateLimits.Rules = append(settings.RateLimits.Rules, rule)
			changed = true
		}
	}
	if !changed {
		return nil
	}
	settings.RateLimits.Enabled = true
	return app.Save(settings)
}
