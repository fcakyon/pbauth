package mockidp_test

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/fcakyon/pbauth/mockidp"
)

func TestMockIDPEndpoints(t *testing.T) {
	idp := mockidp.New(t)
	if got := len(idp.Providers()); got != 6 {
		t.Fatalf("expected 6 provider configs, got %d", got)
	}

	client := &http.Client{
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	res, err := client.Get(idp.URL + "/google/authorize?redirect_uri=" + url.QueryEscape("http://localhost/cb") + "&state=xyz&code=abc")
	if err != nil {
		t.Fatal(err)
	}
	_ = res.Body.Close()
	if res.StatusCode != http.StatusFound || !strings.Contains(res.Header.Get("Location"), "code=abc") {
		t.Fatalf("unexpected authorize redirect: status=%d loc=%s", res.StatusCode, res.Header.Get("Location"))
	}

	for _, tc := range []struct {
		path string
		kty  string
		alg  string
	}{
		{"/apple/keys", "EC", "ES256"},
		{"/chatgpt/keys", "RSA", "RS256"},
	} {
		r, err := http.Get(idp.URL + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		var body struct {
			Keys []map[string]any `json:"keys"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			_ = r.Body.Close()
			t.Fatal(err)
		}
		_ = r.Body.Close()
		if len(body.Keys) != 1 || body.Keys[0]["kty"] != tc.kty || body.Keys[0]["alg"] != tc.alg {
			t.Fatalf("%s returned unexpected JWKS: %+v", tc.path, body.Keys)
		}
	}
}
