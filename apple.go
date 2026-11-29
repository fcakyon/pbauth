package pbauth

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/auth"
	"github.com/pocketbase/pocketbase/tools/types"
	"github.com/spf13/cast"
	"golang.org/x/oauth2"
)

const (
	// AppleClientSecretMaxTTL is the default 150-day lifetime used for ES256 Apple client secrets.
	AppleClientSecretMaxTTL = 150 * 24 * time.Hour

	appleAudience       = "https://appleid.apple.com"
	appleMaxAllowedTTL  = 180 * 24 * time.Hour
	defaultIDTokenGrace = 5 * time.Minute
)

func init() {
	if origFactory, ok := auth.Providers[auth.NameApple]; ok {
		auth.Providers[auth.NameApple] = func() auth.Provider {
			base := origFactory()
			if apple, ok := base.(*auth.Apple); ok {
				return &appleProvider{Apple: apple}
			}
			return base
		}
	}
}

// GenerateAppleClientSecret mints a signed ES256 client secret JWT for Sign in with Apple.
// Literal "\n" sequences in privateKeyPEM are normalized before parsing.
func GenerateAppleClientSecret(teamID, keyID, clientID, privateKeyPEM string, ttl time.Duration) (string, error) {
	teamID = strings.TrimSpace(teamID)
	keyID = strings.TrimSpace(keyID)
	clientID = strings.TrimSpace(clientID)
	normalizedPEM := normalizePEM(privateKeyPEM)

	if teamID == "" {
		return "", errors.New("apple team ID is required")
	}
	if keyID == "" {
		return "", errors.New("apple key ID is required")
	}
	if clientID == "" {
		return "", errors.New("apple client ID is required")
	}
	if normalizedPEM == "" {
		return "", errors.New("apple private key is required")
	}

	if ttl <= 0 {
		ttl = AppleClientSecretMaxTTL
	}
	if ttl > appleMaxAllowedTTL {
		return "", fmt.Errorf("apple client secret TTL %s exceeds 180 days", ttl)
	}

	ecKey, err := jwt.ParseECPrivateKeyFromPEM([]byte(normalizedPEM))
	if err != nil {
		return "", fmt.Errorf("parse apple private key: %w", err)
	}
	if ecKey.Curve != elliptic.P256() {
		return "", fmt.Errorf("apple client secret requires P-256 EC key, got %s", ecKey.Curve.Params().Name)
	}

	now := time.Now().UTC()
	token := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{
		"iss": teamID,
		"iat": now.Unix(),
		"exp": now.Add(ttl).Unix(),
		"aud": appleAudience,
		"sub": clientID,
	})
	token.Header["kid"] = keyID

	signed, err := token.SignedString(ecKey)
	if err != nil {
		return "", fmt.Errorf("sign apple client secret: %w", err)
	}
	return signed, nil
}

// ResolveAppleClientSecret returns APPLE_CLIENT_SECRET when set, or mints a 150-day
// ES256 client secret from APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_CLIENT_ID, and APPLE_PRIVATE_KEY.
func ResolveAppleClientSecret() (string, error) {
	if secret := strings.TrimSpace(os.Getenv("APPLE_CLIENT_SECRET")); secret != "" {
		return secret, nil
	}

	clientID := strings.TrimSpace(os.Getenv("APPLE_CLIENT_ID"))
	teamID := strings.TrimSpace(os.Getenv("APPLE_TEAM_ID"))
	keyID := strings.TrimSpace(os.Getenv("APPLE_KEY_ID"))
	privateKey := os.Getenv("APPLE_PRIVATE_KEY")

	if teamID == "" && keyID == "" && strings.TrimSpace(privateKey) == "" {
		return "", nil
	}

	var missing []string
	if clientID == "" {
		missing = append(missing, "APPLE_CLIENT_ID")
	}
	if teamID == "" {
		missing = append(missing, "APPLE_TEAM_ID")
	}
	if keyID == "" {
		missing = append(missing, "APPLE_KEY_ID")
	}
	if strings.TrimSpace(privateKey) == "" {
		missing = append(missing, "APPLE_PRIVATE_KEY")
	}
	if len(missing) > 0 {
		return "", fmt.Errorf("incomplete Apple .p8 credentials, missing: %s", strings.Join(missing, ", "))
	}

	return GenerateAppleClientSecret(teamID, keyID, clientID, privateKey, AppleClientSecretMaxTTL)
}

func normalizePEM(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, `\n`, "\n")
	return s
}

func refreshAppleClientSecret(app core.App, cfg Config) error {
	if strings.TrimSpace(os.Getenv("APPLE_CLIENT_SECRET")) != "" {
		return nil
	}
	if strings.TrimSpace(os.Getenv("APPLE_CLIENT_ID")) == "" {
		return nil
	}
	secret, err := ResolveAppleClientSecret()
	if err != nil || secret == "" {
		return err
	}

	col, err := app.FindCollectionByNameOrId(cfg.collectionName())
	if err != nil {
		return err
	}
	updated := false
	for i := range col.OAuth2.Providers {
		if col.OAuth2.Providers[i].Name == ProviderApple {
			col.OAuth2.Providers[i].ClientSecret = secret
			updated = true
		}
	}
	if !updated {
		return nil
	}
	return app.Save(col)
}

// appleProvider extends PocketBase's built-in Apple provider to honor an optional
// Extra["jwksURL"] override (supporting ES256, RS256, and EdDSA JWKS in mockidp and custom proxies)
// while delegating untouched to PocketBase's default Apple verifier when Extra["jwksURL"] is empty.
type appleProvider struct {
	*auth.Apple
}

func (p *appleProvider) FetchRawUserInfo(token *oauth2.Token) ([]byte, error) {
	jwksURL := strings.TrimSpace(cast.ToString(p.Extra()["jwksURL"]))
	if jwksURL == "" {
		return p.Apple.FetchRawUserInfo(token)
	}

	idToken, _ := token.Extra("id_token").(string)
	claims, err := parseAndVerifyAppleIDToken(p.Context(), idToken, p.ClientId(), jwksURL)
	if err != nil {
		return nil, err
	}
	return json.Marshal(claims)
}

func (p *appleProvider) FetchAuthUser(token *oauth2.Token) (*auth.AuthUser, error) {
	jwksURL := strings.TrimSpace(cast.ToString(p.Extra()["jwksURL"]))
	if jwksURL == "" {
		return p.Apple.FetchAuthUser(token)
	}

	data, err := p.FetchRawUserInfo(token)
	if err != nil {
		return nil, err
	}

	rawUser := map[string]any{}
	if err := json.Unmarshal(data, &rawUser); err != nil {
		return nil, err
	}

	extracted := struct {
		EmailVerified any    `json:"email_verified"`
		Email         string `json:"email"`
		ID            string `json:"sub"`
		Name          string `json:"name"`
	}{}
	if err := json.Unmarshal(data, &extracted); err != nil {
		return nil, err
	}

	user := &auth.AuthUser{
		Id:           extracted.ID,
		Name:         extracted.Name,
		RawUser:      rawUser,
		AccessToken:  token.AccessToken,
		RefreshToken: token.RefreshToken,
	}
	user.Expiry, _ = types.ParseDateTime(token.Expiry)
	if cast.ToBool(extracted.EmailVerified) {
		user.Email = extracted.Email
	}
	return user, nil
}

func idTokenLeeway() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("PB_ID_TOKEN_LEEWAY")); raw != "" {
		if sec, err := strconv.Atoi(raw); err == nil && sec >= 0 {
			return time.Duration(sec) * time.Second
		}
	}
	return defaultIDTokenGrace
}

func parseAndVerifyAppleIDToken(ctx context.Context, idToken, clientID, jwksURL string) (jwt.MapClaims, error) {
	if idToken == "" {
		return nil, errors.New("empty id_token")
	}

	claims := jwt.MapClaims{}
	parsedUnverified, _, err := jwt.NewParser().ParseUnverified(idToken, claims)
	if err != nil {
		return nil, err
	}

	validator := jwt.NewValidator(
		jwt.WithExpirationRequired(),
		jwt.WithIssuedAt(),
		jwt.WithLeeway(idTokenLeeway()),
		jwt.WithIssuer(appleAudience),
		jwt.WithAudience(clientID),
	)
	if err := validator.Validate(claims); err != nil {
		return nil, err
	}

	kid, _ := parsedUnverified.Header["kid"].(string)
	if kid == "" {
		return nil, errors.New("missing kid header value")
	}

	jwkKey, err := fetchJWK(ctx, jwksURL, kid)
	if err != nil {
		return nil, err
	}

	pubKey, err := jwkKey.publicKey()
	if err != nil {
		return nil, err
	}

	methods := []string{jwkKey.Alg}
	if jwkKey.Alg == "" {
		if hdrAlg, _ := parsedUnverified.Header["alg"].(string); hdrAlg != "" {
			methods = []string{hdrAlg}
		} else {
			methods = nil
		}
	}

	var opts []jwt.ParserOption
	if len(methods) > 0 && methods[0] != "" {
		opts = append(opts, jwt.WithValidMethods(methods))
	}
	opts = append(opts, jwt.WithLeeway(idTokenLeeway()), jwt.WithIssuer(appleAudience), jwt.WithAudience(clientID))

	verifiedToken, err := jwt.NewParser(opts...).Parse(idToken, func(t *jwt.Token) (any, error) {
		return pubKey, nil
	})
	if err != nil {
		return nil, fmt.Errorf("id_token validation failed: %w", err)
	}
	if !verifiedToken.Valid {
		return nil, errors.New("id_token is invalid")
	}

	return claims, nil
}

type rawJWK struct {
	Kty string `json:"kty"`
	Kid string `json:"kid"`
	Use string `json:"use"`
	Alg string `json:"alg"`
	E   string `json:"e"`
	N   string `json:"n"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	Y   string `json:"y"`
}

func (k *rawJWK) publicKey() (any, error) {
	switch k.Kty {
	case "EC":
		var curve elliptic.Curve
		switch k.Crv {
		case "P-256":
			curve = elliptic.P256()
		case "P-384":
			curve = elliptic.P384()
		case "P-521":
			curve = elliptic.P521()
		default:
			return nil, fmt.Errorf("unsupported EC curve %q", k.Crv)
		}
		xb, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.X, "="))
		if err != nil {
			return nil, err
		}
		yb, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.Y, "="))
		if err != nil {
			return nil, err
		}
		x := new(big.Int).SetBytes(xb)
		y := new(big.Int).SetBytes(yb)
		if !curve.IsOnCurve(x, y) {
			return nil, errors.New("EC JWK point is not on curve")
		}
		return &ecdsa.PublicKey{Curve: curve, X: x, Y: y}, nil
	case "RSA":
		eb, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.E, "="))
		if err != nil {
			return nil, err
		}
		nb, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.N, "="))
		if err != nil {
			return nil, err
		}
		return &rsa.PublicKey{
			E: int(new(big.Int).SetBytes(eb).Uint64()),
			N: new(big.Int).SetBytes(nb),
		}, nil
	case "OKP":
		if k.Crv != "Ed25519" {
			return nil, fmt.Errorf("unsupported OKP curve %q", k.Crv)
		}
		xb, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(k.X, "="))
		if err != nil {
			return nil, err
		}
		if len(xb) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("invalid Ed25519 key length %d", len(xb))
		}
		return ed25519.PublicKey(xb), nil
	default:
		return nil, fmt.Errorf("unsupported JWK key type %q", k.Kty)
	}
}

func fetchJWK(ctx context.Context, jwksURL, kid string) (*rawJWK, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, jwksURL, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()

	body, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, err
	}
	if res.StatusCode >= 400 {
		return nil, fmt.Errorf("failed to fetch JWKS from %s (%d): %s", jwksURL, res.StatusCode, string(body))
	}

	var jwks struct {
		Keys []*rawJWK `json:"keys"`
	}
	if err := json.Unmarshal(body, &jwks); err != nil {
		return nil, err
	}
	for _, key := range jwks.Keys {
		if key.Kid == kid {
			return key, nil
		}
	}
	return nil, fmt.Errorf("missing JWK with kid %q", kid)
}
