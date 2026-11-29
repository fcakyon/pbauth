package pbauth_test

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/fcakyon/pbauth"
	"github.com/fcakyon/pbauth/mockidp"
	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/pocketbase/core"
)

func generateP8PEM(t *testing.T) (string, *ecdsa.PrivateKey) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	block := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
	return string(block), priv
}

func TestGenerateAndResolveAppleClientSecret(t *testing.T) {
	p8, priv := generateP8PEM(t)
	escapedP8 := strings.ReplaceAll(strings.TrimSpace(p8), "\n", `\n`)

	secret, err := pbauth.GenerateAppleClientSecret("TEAM123456", "KEY1234567", "com.example.web", escapedP8, 150*24*time.Hour)
	if err != nil {
		t.Fatalf("GenerateAppleClientSecret failed: %v", err)
	}

	parsed, err := jwt.Parse(secret, func(tok *jwt.Token) (any, error) {
		return &priv.PublicKey, nil
	}, jwt.WithValidMethods([]string{"ES256"}))
	if err != nil || !parsed.Valid {
		t.Fatalf("generated Apple client_secret failed verification: %v", err)
	}
	if parsed.Header["kid"] != "KEY1234567" {
		t.Fatalf("header kid = %v, want KEY1234567", parsed.Header["kid"])
	}
	claims := parsed.Claims.(jwt.MapClaims)
	if claims["iss"] != "TEAM123456" || claims["sub"] != "com.example.web" || claims["aud"] != "https://appleid.apple.com" {
		t.Fatalf("unexpected claims: %v", claims)
	}
	iat := int64(claims["iat"].(float64))
	exp := int64(claims["exp"].(float64))
	if diff := exp - iat; diff != int64((150 * 24 * time.Hour).Seconds()) {
		t.Fatalf("TTL = %ds, want %ds", diff, int64((150*24*time.Hour).Seconds()))
	}

	// Rejects TTL > 180 days
	if _, err := pbauth.GenerateAppleClientSecret("TEAM123456", "KEY1234567", "com.example.web", p8, 181*24*time.Hour); err == nil {
		t.Fatalf("expected error for TTL > 180 days")
	}

	// ResolveAppleClientSecret from env with escaped \n
	t.Setenv("APPLE_CLIENT_ID", "com.example.web")
	t.Setenv("APPLE_TEAM_ID", "TEAM123456")
	t.Setenv("APPLE_KEY_ID", "KEY1234567")
	t.Setenv("APPLE_PRIVATE_KEY", escapedP8)
	resolved, err := pbauth.ResolveAppleClientSecret()
	if err != nil || resolved == "" {
		t.Fatalf("ResolveAppleClientSecret failed: %v", err)
	}

	// Direct APPLE_CLIENT_SECRET takes precedence
	t.Setenv("APPLE_CLIENT_SECRET", "direct-secret")
	direct, err := pbauth.ResolveAppleClientSecret()
	if err != nil || direct != "direct-secret" {
		t.Fatalf("expected direct-secret, got %q (%v)", direct, err)
	}

	// Incomplete .p8 config errors cleanly
	t.Setenv("APPLE_CLIENT_SECRET", "")
	t.Setenv("APPLE_KEY_ID", "")
	if _, err := pbauth.ResolveAppleClientSecret(); err == nil {
		t.Fatalf("expected error when APPLE_KEY_ID is missing")
	}
}

func TestAppleP8ValidationAndWeeklyRefreshCron(t *testing.T) {
	p8, _ := generateP8PEM(t)
	otherP8, _ := generateP8PEM(t)

	idp := mockidp.New(t)
	idp.Register("apple-p8", mockidp.User{Subject: "ap-p8", Email: "p8@privaterelay.appleid.com", HideMyEmail: true})
	if err := idp.RequireAppleSecret("TEAM123456", "KEY1234567", "com.example.web", p8); err != nil {
		t.Fatal(err)
	}

	t.Setenv("APPLE_CLIENT_ID", "com.example.web")
	t.Setenv("APPLE_TEAM_ID", "TEAM123456")
	t.Setenv("APPLE_KEY_ID", "KEY1234567")
	t.Setenv("APPLE_PRIVATE_KEY", strings.ReplaceAll(strings.TrimSpace(p8), "\n", `\n`))

	secret, err := pbauth.ResolveAppleClientSecret()
	if err != nil {
		t.Fatal(err)
	}

	app, h := setupTestServer(t, pbauth.Config{
		Providers: []core.OAuth2ProviderConfig{
			idp.AppleConfig("com.example.web", secret),
		},
	})

	// Valid .p8 signed client_secret succeeds end-to-end
	res := oauthSignIn(t, h, pbauth.ProviderApple, "apple-p8", "", false, http.StatusOK)
	if res["record"].(map[string]any)["email"] != "p8@privaterelay.appleid.com" {
		t.Fatalf("unexpected Apple email: %v", res["record"].(map[string]any)["email"])
	}

	// Wrong .p8 key is rejected by mockidp
	wrongSecret, err := pbauth.GenerateAppleClientSecret("TEAM123456", "KEY1234567", "com.example.web", otherP8, 0)
	if err != nil {
		t.Fatal(err)
	}
	col, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		t.Fatal(err)
	}
	col.OAuth2.Providers = []core.OAuth2ProviderConfig{idp.AppleConfig("com.example.web", wrongSecret)}
	if err := app.Save(col); err != nil {
		t.Fatal(err)
	}
	oauthSignIn(t, h, pbauth.ProviderApple, "apple-p8", "", false, http.StatusBadRequest)

	// Cron job is registered and running it rotates back to the env .p8 key so sign-in recovers
	jobs := app.Cron().Jobs()
	found := false
	for _, job := range jobs {
		if job.Id() == "pbauthAppleSecretRefresh_users" {
			found = true
			if job.Expression() != "0 3 * * 0" {
				t.Fatalf("cron expression = %q, want 0 3 * * 0", job.Expression())
			}
			job.Run()
		}
	}
	if !found {
		t.Fatalf("pbauthAppleSecretRefresh_users cron job missing")
	}

	// After cron refresh, sign-in succeeds again
	oauthSignIn(t, h, pbauth.ProviderApple, "apple-p8", "", false, http.StatusOK)
}
