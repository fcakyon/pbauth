package pbauth

import (
	"os"
	"slices"
	"strings"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/auth"
)

const (
	// ProviderGoogle is PocketBase's provider name for Google OAuth2.
	ProviderGoogle = auth.NameGoogle
	// ProviderMicrosoft is PocketBase's provider name for Microsoft OAuth2.
	ProviderMicrosoft = auth.NameMicrosoft
	// ProviderGitHub is PocketBase's provider name for GitHub OAuth2.
	ProviderGitHub = auth.NameGithub
	// ProviderApple is PocketBase's provider name for Sign in with Apple.
	ProviderApple = auth.NameApple
	// ProviderHuggingFace is PocketBase's OIDC slot used for Hugging Face.
	ProviderHuggingFace = auth.NameOIDC
	// ProviderChatGPT is PocketBase's second OIDC slot used for ChatGPT / OpenAI OAuth.
	ProviderChatGPT = auth.NameOIDC + "2"
)

// CanonicalProviderKey maps a PocketBase provider name (such as "oidc" or "oidc2")
// to its stable canonical key ("huggingface", "chatgpt", "google", "microsoft", "github", "apple").
func CanonicalProviderKey(pbProvider string) string {
	trimmed := strings.TrimSpace(pbProvider)
	switch strings.ToLower(trimmed) {
	case "google":
		return "google"
	case "microsoft":
		return "microsoft"
	case "github":
		return "github"
	case "apple":
		return "apple"
	case "oidc", "huggingface", "hf":
		return "huggingface"
	case "oidc2", "chatgpt", "openai":
		return "chatgpt"
	default:
		return trimmed
	}
}

// PocketBaseProviderName maps a canonical provider key (or PocketBase name)
// to the underlying PocketBase OAuth2 provider name.
func PocketBaseProviderName(key string) string {
	trimmed := strings.TrimSpace(key)
	switch strings.ToLower(trimmed) {
	case "google":
		return ProviderGoogle
	case "microsoft":
		return ProviderMicrosoft
	case "github":
		return ProviderGitHub
	case "apple":
		return ProviderApple
	case "huggingface", "hf", "oidc":
		return ProviderHuggingFace
	case "chatgpt", "openai", "oidc2":
		return ProviderChatGPT
	default:
		return trimmed
	}
}

func firstNonEmptyEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

// ProvidersFromEnv builds PocketBase OAuth2 provider configs for every social
// provider whose credentials are set in the process environment.
func ProvidersFromEnv() ([]core.OAuth2ProviderConfig, error) {
	return providersFromEnv(true)
}

func providersFromEnv(strict bool) ([]core.OAuth2ProviderConfig, error) {
	var providers []core.OAuth2ProviderConfig

	if id, secret := firstNonEmptyEnv("GOOGLE_CLIENT_ID"), firstNonEmptyEnv("GOOGLE_CLIENT_SECRET"); id != "" && secret != "" {
		providers = append(providers, core.OAuth2ProviderConfig{
			Name:         ProviderGoogle,
			ClientId:     id,
			ClientSecret: secret,
		})
	}

	if id, secret := firstNonEmptyEnv("MICROSOFT_CLIENT_ID"), firstNonEmptyEnv("MICROSOFT_CLIENT_SECRET"); id != "" && secret != "" {
		providers = append(providers, core.OAuth2ProviderConfig{
			Name:         ProviderMicrosoft,
			ClientId:     id,
			ClientSecret: secret,
			// Prevent nOAuth pre-hijacking: require verified claims across consumer MSA and Entra ID.
			Extra: map[string]any{"idTokenEmailClaim": "any_verified"},
		})
	}

	if id, secret := firstNonEmptyEnv("GITHUB_CLIENT_ID"), firstNonEmptyEnv("GITHUB_CLIENT_SECRET"); id != "" && secret != "" {
		providers = append(providers, core.OAuth2ProviderConfig{
			Name:         ProviderGitHub,
			ClientId:     id,
			ClientSecret: secret,
		})
	}

	if id := firstNonEmptyEnv("APPLE_CLIENT_ID"); id != "" {
		secret, err := ResolveAppleClientSecret()
		if err != nil {
			if strict {
				return nil, err
			}
		} else if secret != "" {
			providers = append(providers, core.OAuth2ProviderConfig{
				Name:         ProviderApple,
				ClientId:     id,
				ClientSecret: secret,
			})
		}
	}

	if id, secret := firstNonEmptyEnv("HF_CLIENT_ID", "HUGGINGFACE_CLIENT_ID"), firstNonEmptyEnv("HF_CLIENT_SECRET", "HUGGINGFACE_CLIENT_SECRET"); id != "" && secret != "" {
		providers = append(providers, core.OAuth2ProviderConfig{
			Name:         ProviderHuggingFace,
			ClientId:     id,
			ClientSecret: secret,
			DisplayName:  "Hugging Face",
			AuthURL:      "https://huggingface.co/oauth/authorize",
			TokenURL:     "https://huggingface.co/oauth/token",
			UserInfoURL:  "https://huggingface.co/oauth/userinfo",
			Extra: map[string]any{
				"issuers": []string{"https://huggingface.co"},
				"jwksURL": "https://huggingface.co/oauth/jwks",
			},
		})
	}

	if id, secret := firstNonEmptyEnv("CHATGPT_CLIENT_ID", "OPENAI_OAUTH_CLIENT_ID"), firstNonEmptyEnv("CHATGPT_CLIENT_SECRET", "OPENAI_OAUTH_CLIENT_SECRET"); id != "" && secret != "" {
		providers = append(providers, core.OAuth2ProviderConfig{
			Name:         ProviderChatGPT,
			ClientId:     id,
			ClientSecret: secret,
			DisplayName:  "ChatGPT",
			AuthURL:      "https://auth.openai.com/api/accounts/authorize",
			TokenURL:     "https://auth.openai.com/api/accounts/oauth/token",
			UserInfoURL:  "https://auth.openai.com/api/accounts/oauth/userinfo",
			Extra: map[string]any{
				"issuers": []string{"https://auth.openai.com"},
				"jwksURL": "https://auth.openai.com/.well-known/jwks.json",
			},
		})
	}

	return providers, nil
}

// ConfiguredProvidersFromEnv returns the canonical provider keys configured in the environment.
func ConfiguredProvidersFromEnv() map[string]bool {
	list, _ := providersFromEnv(false)
	out := make(map[string]bool, len(list))
	for _, p := range list {
		out[CanonicalProviderKey(p.Name)] = true
	}
	return out
}

// EnabledProviders returns the active canonical provider keys configured on the auth collection.
func EnabledProviders(app core.App, cfg Config) map[string]bool {
	out := map[string]bool{}
	if app == nil {
		return out
	}
	col, err := app.FindCachedCollectionByNameOrId(cfg.collectionName())
	if err != nil || col == nil || !col.OAuth2.Enabled {
		return out
	}
	for _, p := range col.OAuth2.Providers {
		if cfg.isProviderAllowed(p.Name) {
			out[CanonicalProviderKey(p.Name)] = true
		}
	}
	return out
}

func filterAllowedProviders(providers []core.OAuth2ProviderConfig, allowed []string) []core.OAuth2ProviderConfig {
	if len(allowed) == 0 {
		return slices.Clone(providers)
	}
	allowedSet := make(map[string]bool, len(allowed))
	for _, name := range allowed {
		allowedSet[CanonicalProviderKey(name)] = true
	}
	var filtered []core.OAuth2ProviderConfig
	for _, p := range providers {
		if allowedSet[CanonicalProviderKey(p.Name)] {
			filtered = append(filtered, p)
		}
	}
	return filtered
}
