package oauth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const (
	// MaxCIMDBytes bounds CIMD and DCR metadata document payloads at 64 KiB.
	MaxCIMDBytes     = 64 * 1024
	MaxRedirectURILen = 200
	MaxClientNameLen = 80
	MaxClientURILen  = 512
	MaxClientScopeLen = 512
	CIMDCacheTTL     = 15 * time.Minute
	CIMDHTTPTimeout  = 5 * time.Second
)

var (
	// ErrSSRFBlocked indicates an outbound metadata or JWKS fetch targeted a non-public address.
	ErrSSRFBlocked = errors.New("outbound fetch blocked by SSRF address policy")
	// ErrInvalidCIMDClient indicates the remote client metadata document is malformed or invalid.
	ErrInvalidCIMDClient = errors.New("invalid client metadata document")
	// ErrCIMDUnavailable indicates the remote CIMD endpoint could not be reached or returned 5xx, 403 or 429.
	ErrCIMDUnavailable = errors.New("client metadata document unavailable")

	blockedSSRFPrefixes = []netip.Prefix{
		netip.MustParsePrefix("0.0.0.0/8"),
		netip.MustParsePrefix("100.64.0.0/10"),
		netip.MustParsePrefix("198.18.0.0/15"),
		netip.MustParsePrefix("240.0.0.0/4"),
		netip.MustParsePrefix("64:ff9b::/96"),
		netip.MustParsePrefix("64:ff9b:1::/48"),
	}
)

// IsCIMDClientID reports whether clientID is a valid URL-formatted Client ID Metadata Document
// identifier (HTTPS, non-root path without dot segments, and no userinfo, query, or fragment).
func IsCIMDClientID(clientID string, allowLoopbackHTTP bool, maxLen ...int) bool {
	limit := DefaultMaxClientIDLen
	if len(maxLen) > 0 && maxLen[0] > 0 {
		limit = maxLen[0]
	}
	if clientID == "" || strings.TrimSpace(clientID) != clientID || len(clientID) > limit {
		return false
	}
	u, err := url.Parse(clientID)
	if err != nil || u.Host == "" || u.Hostname() == "" {
		return false
	}
	if u.User != nil || u.Fragment != "" || u.RawQuery != "" {
		return false
	}
	if u.Path == "" || u.Path == "/" {
		return false
	}
	if hasDotSegment(u.Path) || hasDotSegment(u.EscapedPath()) {
		return false
	}
	if strings.EqualFold(u.Scheme, "https") {
		return true
	}
	if allowLoopbackHTTP && strings.EqualFold(u.Scheme, "http") {
		return isLoopbackHostname(u.Hostname())
	}
	return false
}

func hasDotSegment(path string) bool {
	for _, seg := range strings.Split(path, "/") {
		lower := strings.ToLower(seg)
		if lower == "." || lower == ".." || lower == "%2e" || lower == "%2e%2e" || lower == ".%2e" || lower == "%2e." {
			return true
		}
		if decoded, err := url.PathUnescape(seg); err == nil && (decoded == "." || decoded == "..") {
			return true
		}
	}
	return false
}

// IsBlockedSSRFIP returns true if ip is loopback, private, link-local, multicast, unspecified,
// 0.0.0.0/8, CGNAT (100.64.0.0/10), benchmarking (198.18.0.0/15), reserved (240.0.0.0/4),
// or NAT64 (64:ff9b::/96, 64:ff9b:1::/48). IPv4-mapped IPv6 addresses are unmapped first.
func IsBlockedSSRFIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	return isBlockedSSRFAddr(addr)
}

func isBlockedSSRFAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() || addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() || addr.IsInterfaceLocalMulticast() || addr.IsMulticast() ||
		addr.IsUnspecified() || !addr.IsGlobalUnicast() {
		return true
	}
	for _, prefix := range blockedSSRFPrefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// NewSSRFSafeHTTPClient returns an HTTP client that disables proxies and redirects, resolves DNS
// before dialing, rejects blocked/private/NAT64 IPs (except loopback when allowLoopback is true),
// and checks the peer socket address at connect time.
func NewSSRFSafeHTTPClient(allowLoopback bool) *http.Client {
	dialer := &net.Dialer{
		Timeout:   4 * time.Second,
		KeepAlive: 15 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			ap, err := netip.ParseAddrPort(address)
			if err != nil {
				return fmt.Errorf("%w: invalid address %q", ErrSSRFBlocked, address)
			}
			ip := ap.Addr().Unmap()
			if allowLoopback && ip.IsLoopback() {
				return nil
			}
			if isBlockedSSRFAddr(ip) {
				return fmt.Errorf("%w: address %s", ErrSSRFBlocked, ip)
			}
			return nil
		},
	}
	transport := &http.Transport{
		Proxy: nil,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			if ip, err := netip.ParseAddr(host); err == nil {
				unmapped := ip.Unmap()
				if !(allowLoopback && unmapped.IsLoopback()) && isBlockedSSRFAddr(unmapped) {
					return nil, fmt.Errorf("%w: literal IP %s", ErrSSRFBlocked, unmapped)
				}
				return dialer.DialContext(ctx, network, net.JoinHostPort(unmapped.String(), port))
			}

			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			if len(ips) == 0 {
				return nil, fmt.Errorf("no IP addresses resolved for %s", host)
			}
			for _, ipAddr := range ips {
				addrVal, ok := netip.AddrFromSlice(ipAddr.IP)
				if !ok {
					return nil, fmt.Errorf("%w: invalid resolved IP for %s", ErrSSRFBlocked, host)
				}
				unmapped := addrVal.Unmap()
				if allowLoopback && unmapped.IsLoopback() {
					continue
				}
				if isBlockedSSRFAddr(unmapped) {
					return nil, fmt.Errorf("%w: resolved IP %s for host %s", ErrSSRFBlocked, unmapped, host)
				}
			}

			var lastErr error
			for _, ipAddr := range ips {
				addrVal, _ := netip.AddrFromSlice(ipAddr.IP)
				target := net.JoinHostPort(addrVal.Unmap().String(), port)
				conn, err := dialer.DialContext(ctx, network, target)
				if err == nil {
					return conn, nil
				}
				lastErr = err
			}
			return nil, lastErr
		},
		TLSHandshakeTimeout:   4 * time.Second,
		ResponseHeaderTimeout: 4 * time.Second,
	}
	return &http.Client{
		Timeout:   CIMDHTTPTimeout,
		Transport: transport,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func fetchCIMD(
	ctx context.Context,
	clientID string,
	httpClient *http.Client,
	allowLoopbackHTTP bool,
	maxRedirects int,
	maxClientIDLen int,
	defaultScope string,
) (*ClientMetadata, error) {
	if !IsCIMDClientID(clientID, allowLoopbackHTTP, maxClientIDLen) {
		return nil, fmt.Errorf("%w: client_id %q is not a valid CIMD URL", ErrInvalidCIMDClient, clientID)
	}
	u, err := url.Parse(clientID)
	if err != nil {
		return nil, ErrInvalidCIMDClient
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil {
		if !(allowLoopbackHTTP && ip.IsLoopback()) && IsBlockedSSRFIP(ip) {
			return nil, fmt.Errorf("%w: literal IP %s is disallowed", ErrSSRFBlocked, ip.String())
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, clientID, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "pbauth-oauth/1.0")

	client := *httpClient
	if client.Timeout == 0 {
		client.Timeout = CIMDHTTPTimeout
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrSSRFBlocked) {
			return nil, fmt.Errorf("fetch CIMD %q: %w", clientID, err)
		}
		return nil, fmt.Errorf("%w: fetch CIMD %q: %v", ErrCIMDUnavailable, clientID, err)
	}
	defer resp.Body.Close()

	// Bot challenges (403) and rate limits (429) say nothing about the document, so they count as outages.
	if resp.StatusCode >= 500 || resp.StatusCode == http.StatusForbidden || resp.StatusCode == http.StatusTooManyRequests {
		return nil, fmt.Errorf("%w: status %d from %s", ErrCIMDUnavailable, resp.StatusCode, clientID)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: status %d from %s", ErrInvalidCIMDClient, resp.StatusCode, clientID)
	}

	ct := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if ct != "" && !strings.HasPrefix(ct, "application/json") && !strings.Contains(ct, "+json") {
		return nil, fmt.Errorf("%w: unexpected Content-Type %q", ErrInvalidCIMDClient, ct)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, MaxCIMDBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: read CIMD body: %v", ErrCIMDUnavailable, err)
	}
	if len(raw) > MaxCIMDBytes {
		return nil, fmt.Errorf("%w: document exceeds %d bytes", ErrInvalidCIMDClient, MaxCIMDBytes)
	}

	var doc ClientMetadata
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("%w: invalid JSON: %v", ErrInvalidCIMDClient, err)
	}
	if strings.TrimSpace(doc.ClientID) != clientID {
		return nil, fmt.Errorf("%w: document client_id %q does not match URL %q", ErrInvalidCIMDClient, doc.ClientID, clientID)
	}
	if err := validateClientMetadata(doc.ClientName, doc.ClientURI, doc.Scope, doc.RedirectURIs, doc.GrantTypes, doc.ResponseTypes, maxRedirects, true); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidCIMDClient, err)
	}

	authMethod := strings.TrimSpace(doc.TokenEndpointAuthMethod)
	if authMethod == "" {
		authMethod = "none"
	}
	if strings.HasPrefix(authMethod, "client_secret_") {
		return nil, fmt.Errorf("%w: symmetric auth method %q is forbidden in CIMD", ErrInvalidCIMDClient, authMethod)
	}

	clientName := strings.TrimSpace(doc.ClientName)
	if clientName == "" {
		clientName = u.Hostname()
	}
	grantTypes := slices.Clone(doc.GrantTypes)
	if len(grantTypes) == 0 {
		grantTypes = []string{"authorization_code", "refresh_token"}
	}
	// The server never checks a declared client authentication method such as private_key_jwt, so it treats the
	// client as public and drops jwt-bearer, which must authenticate confidential clients.
	if authMethod != "none" {
		authMethod = "none"
		grantTypes = slices.DeleteFunc(grantTypes, func(gt string) bool { return gt == GrantTypeJWTBearer })
	}
	respTypes := slices.Clone(doc.ResponseTypes)
	if len(respTypes) == 0 {
		respTypes = []string{"code"}
	}
	scope := strings.TrimSpace(doc.Scope)
	if scope == "" {
		scope = defaultScope
	}

	return &ClientMetadata{
		ClientID:                clientID,
		ClientName:              clientName,
		ClientURI:               strings.TrimSpace(doc.ClientURI),
		RedirectURIs:            slices.Clone(doc.RedirectURIs),
		GrantTypes:              grantTypes,
		ResponseTypes:           respTypes,
		TokenEndpointAuthMethod: authMethod,
		Scope:                   scope,
	}, nil
}

// ValidateRedirectURI verifies that rawURI is an absolute HTTPS URL or loopback HTTP URL
// without userinfo or fragments.
func ValidateRedirectURI(rawURI string) error {
	_, err := parseRedirectURI(rawURI)
	return err
}

func isLoopbackHostname(host string) bool {
	return strings.EqualFold(host, "localhost") || host == "127.0.0.1" || host == "::1"
}

func parseRedirectURI(rawURI string) (*url.URL, error) {
	rawURI = strings.TrimSpace(rawURI)
	if rawURI == "" {
		return nil, errors.New("redirect_uri is empty")
	}
	u, err := url.Parse(rawURI)
	if err != nil {
		return nil, fmt.Errorf("malformed redirect_uri: %w", err)
	}
	if u.User != nil {
		return nil, errors.New("redirect_uri must not contain userinfo")
	}
	if u.Fragment != "" || strings.Contains(rawURI, "#") {
		return nil, errors.New("redirect_uri must not contain a fragment")
	}
	if portStr := u.Port(); portStr != "" {
		port, err := strconv.Atoi(portStr)
		if err != nil || strconv.Itoa(port) != portStr || port < 1 || port > 65535 {
			return nil, fmt.Errorf("invalid port %q in redirect_uri", portStr)
		}
	}
	if (strings.EqualFold(u.Scheme, "https") && u.Hostname() != "") || (strings.EqualFold(u.Scheme, "http") && isLoopbackHostname(u.Hostname())) {
		return u, nil
	}
	return nil, fmt.Errorf("redirect_uri must use https or loopback http (got %q)", rawURI)
}

// MatchesRegisteredRedirectURI enforces exact string matching for non-loopback URIs and
// RFC 8252 Section 7.3 loopback port-wildcard matching for localhost, 127.0.0.1, and ::1
// (ignoring port differences even when a port was registered).
func MatchesRegisteredRedirectURI(registeredURIs []string, requestedURI string) bool {
	requestedURI = strings.TrimSpace(requestedURI)
	if requestedURI == "" {
		return false
	}
	reqURL, err := parseRedirectURI(requestedURI)
	if err != nil {
		return false
	}
	if slices.Contains(registeredURIs, requestedURI) {
		return true
	}
	if !strings.EqualFold(reqURL.Scheme, "http") || !isLoopbackHostname(reqURL.Hostname()) {
		return false
	}

	for _, regRaw := range registeredURIs {
		regURL, err := parseRedirectURI(regRaw)
		if err != nil || !strings.EqualFold(regURL.Scheme, "http") || !isLoopbackHostname(regURL.Hostname()) {
			continue
		}
		if strings.EqualFold(regURL.Hostname(), reqURL.Hostname()) &&
			regURL.EscapedPath() == reqURL.EscapedPath() &&
			regURL.RawQuery == reqURL.RawQuery {
			return true
		}
	}
	return false
}

func validateClientMetadata(
	clientName, clientURI, scope string,
	redirectURIs, grantTypes, responseTypes []string,
	maxRedirects int,
	allowJWTBearer bool,
) error {
	if maxRedirects <= 0 {
		maxRedirects = DefaultMaxDCRRedirectURIs
	}
	if len(redirectURIs) == 0 {
		return errors.New("redirect_uris is required")
	}
	if len(redirectURIs) > maxRedirects {
		return fmt.Errorf("redirect_uris must contain at most %d entries", maxRedirects)
	}
	trimmedName := strings.TrimSpace(clientName)
	if utf8.RuneCountInString(trimmedName) > MaxClientNameLen || len(trimmedName) > 256 {
		return fmt.Errorf("client_name must be at most %d characters", MaxClientNameLen)
	}
	trimmedURI := strings.TrimSpace(clientURI)
	if trimmedURI != "" {
		if utf8.RuneCountInString(trimmedURI) > MaxClientURILen || len(trimmedURI) > 1024 {
			return fmt.Errorf("client_uri must be at most %d characters", MaxClientURILen)
		}
		cu, err := url.Parse(trimmedURI)
		if err != nil || !strings.EqualFold(cu.Scheme, "https") || cu.Hostname() == "" || cu.User != nil || cu.Fragment != "" {
			return errors.New("client_uri must be a valid https URL")
		}
	}
	trimmedScope := strings.TrimSpace(scope)
	if trimmedScope != "" && (utf8.RuneCountInString(trimmedScope) > MaxClientScopeLen || len(trimmedScope) > 512) {
		return fmt.Errorf("scope must be at most %d characters", MaxClientScopeLen)
	}
	for _, ruri := range redirectURIs {
		if utf8.RuneCountInString(ruri) > MaxRedirectURILen || len(ruri) > 512 {
			return fmt.Errorf("redirect URI must be at most %d characters", MaxRedirectURILen)
		}
		if err := ValidateRedirectURI(ruri); err != nil {
			return err
		}
	}
	for _, gt := range grantTypes {
		switch gt {
		case "authorization_code", "refresh_token":
		case GrantTypeJWTBearer:
			if !allowJWTBearer {
				return fmt.Errorf("unsupported grant_type %q", gt)
			}
		default:
			return fmt.Errorf("unsupported grant_type %q", gt)
		}
	}
	if len(responseTypes) > 0 && !slices.Contains(responseTypes, "code") {
		return errors.New("response_types must include code")
	}
	return nil
}

func validateDCRMetadata(meta *ClientMetadata, maxRedirects int) error {
	if meta == nil {
		return errors.New("redirect_uris is required")
	}
	if err := validateClientMetadata(meta.ClientName, meta.ClientURI, meta.Scope, meta.RedirectURIs, meta.GrantTypes, meta.ResponseTypes, maxRedirects, false); err != nil {
		return err
	}
	method := strings.TrimSpace(meta.TokenEndpointAuthMethod)
	if method != "" && method != "none" && method != "client_secret_basic" && method != "client_secret_post" {
		return fmt.Errorf("unsupported token_endpoint_auth_method %q", method)
	}
	return nil
}
