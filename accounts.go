package pbauth

import (
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"strings"

	"github.com/golang-jwt/jwt/v5"
	"github.com/pocketbase/dbx"
	"github.com/pocketbase/pocketbase/apis"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/router"
	"github.com/pocketbase/pocketbase/tools/security"
)

// ConnectedAccount represents one linked _externalAuths identity returned by GET <RoutePrefix>/accounts.
type ConnectedAccount struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
	Email    string `json:"email"`
	Created  string `json:"created"`
}

// AccountsResponse is the payload returned by GET <RoutePrefix>/accounts.
type AccountsResponse struct {
	Accounts       []ConnectedAccount `json:"accounts"`
	Providers      map[string]bool    `json:"providers"`
	MaxPerProvider map[string]int     `json:"max_per_provider,omitempty"`
}

func bindAccountDeleteGuard(app core.App, cfg Config) {
	colName := cfg.collectionName()
	app.OnRecordDeleteRequest(core.CollectionNameExternalAuths).BindFunc(func(e *core.RecordRequestEvent) error {
		col, err := e.App.FindCachedCollectionByNameOrId(colName)
		if err != nil {
			return err
		}
		if e.Record.GetString("collectionRef") != col.Id {
			return e.Next()
		}
		return e.App.RunInTransaction(func(tx core.App) error {
			owner, err := tx.FindRecordById(e.Record.GetString("collectionRef"), e.Record.GetString("recordRef"))
			if err != nil {
				return err
			}
			links, err := tx.FindAllExternalAuthsByRecord(owner)
			if err != nil {
				return err
			}
			if len(links) <= 1 && !canUnlinkLast(col, owner, cfg) {
				return e.BadRequestError("Keep at least one sign-in account connected.", nil)
			}
			original := e.App
			e.App = tx
			defer func() { e.App = original }()
			return e.Next()
		})
	})
}

func canUnlinkLast(col *core.Collection, owner *core.Record, cfg Config) bool {
	if !cfg.AllowUnlinkLastWhenPasswordSet || col == nil || owner == nil {
		return false
	}
	if !col.PasswordAuth.Enabled {
		return false
	}
	if owner.Email() == "" || owner.GetString(core.FieldNamePassword+":hash") == "" {
		return false
	}
	if !cfg.EmailAuth.DisableEmailVerification && !owner.Verified() {
		return false
	}
	return true
}

var (
	reservedProofClaims = map[string]struct{}{
		"provider": {}, "identity": {}, "email": {}, "owner": {},
		"exp": {}, "iat": {}, "nbf": {}, "sub": {},
	}
	reservedProofMeta = map[string]struct{}{
		"proof": {}, "owner": {}, "email": {}, "provider": {},
	}
)

func handleAccountProof(e *core.RecordAuthWithOAuth2RequestEvent, cfg Config) error {
	if e.Auth == nil || e.Auth.Collection().Id != e.Collection.Id {
		return e.UnauthorizedError("Sign in to your account before connecting another.", nil)
	}
	if !cfg.EmailAuth.DisableEmailVerification && !e.Auth.Verified() {
		return e.UnauthorizedError("Sign in to your account before connecting another.", nil)
	}
	if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Auth) {
		return e.UnauthorizedError("Sign in to your account before connecting another.", nil)
	}
	if cfg.AllowEmail != nil && !cfg.AllowEmail(e.Auth.Email()) {
		return e.ForbiddenError("This email address is not allowed.", nil)
	}

	identity, err := e.App.FindFirstExternalAuthByExpr(dbx.HashExp{
		"collectionRef": e.Collection.Id,
		"provider":      e.ProviderName,
		"providerId":    e.OAuth2User.Id,
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	owner := ""
	var ownerRecord *core.Record
	if identity != nil {
		record, err := e.App.FindRecordById(e.Collection.Id, identity.RecordRef())
		if err != nil {
			return err
		}
		if (!cfg.EmailAuth.DisableEmailVerification && !record.Verified()) ||
			(cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(record)) {
			return e.BadRequestError("This account needs recovery before it can be connected.", nil)
		}
		owner = record.Id
		ownerRecord = record
	}

	proofEmail := strings.TrimSpace(e.OAuth2User.Email)
	if proofEmail == "" && identity != nil {
		proofEmail = strings.TrimSpace(identity.GetString("email"))
	}

	claims := jwt.MapClaims{
		"provider": e.ProviderName,
		"identity": e.OAuth2User.Id,
		"email":    proofEmail,
		"owner":    owner,
	}
	meta := map[string]any{
		"owner":    owner,
		"email":    proofEmail,
		"provider": CanonicalProviderKey(e.ProviderName),
	}

	if cfg.OnAccountProof != nil {
		extraClaims, extraMeta, err := cfg.OnAccountProof(e, ownerRecord)
		if err != nil {
			return err
		}
		for k, v := range extraClaims {
			if _, reserved := reservedProofClaims[k]; !reserved {
				claims[k] = v
			}
		}
		for k, v := range extraMeta {
			if _, reserved := reservedProofMeta[k]; !reserved {
				meta[k] = v
			}
		}
	}

	proof, err := security.NewJWT(claims, e.Auth.TokenKey()+cfg.proofSecretSuffix(), cfg.proofTTL())
	if err != nil {
		return err
	}
	meta["proof"] = proof

	return apis.RecordAuthResponse(e.RequestEvent, e.Auth, core.MFAMethodOAuth2, meta)
}

func registerAccountRoutes(r *router.Router[*core.RequestEvent], cfg Config) {
	prefix := cfg.routePrefix()
	colName := cfg.collectionName()

	if cfg.ExposeMethodsRoute {
		r.GET(prefix+"/methods", func(e *core.RequestEvent) error {
			e.Response.Header().Set("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
			return e.JSON(http.StatusOK, PublicMethods(e.App, cfg))
		})
	}

	accounts := r.Group(prefix + "/accounts").
		Bind(apis.RequireAuth(colName)).
		BindFunc(func(e *core.RequestEvent) error {
			e.Response.Header().Set("Cache-Control", "private, no-store")
			e.Response.Header().Set("Pragma", "no-cache")
			e.Response.Header().Set("Vary", "Authorization")
			return e.Next()
		})
	accounts.GET("", func(e *core.RequestEvent) error {
		return listAccountsHandler(e, cfg)
	})
	accounts.POST("/connect", func(e *core.RequestEvent) error {
		return connectAccountHandler(e, cfg)
	})
	accounts.DELETE("/{id}", func(e *core.RequestEvent) error {
		return deleteAccountHandler(e, cfg)
	})
}

func listAccountsHandler(e *core.RequestEvent, cfg Config) error {
	if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Auth) {
		return e.ForbiddenError("This account is not authorized.", nil)
	}
	accounts, err := listConnectedAccounts(e.App, e.Auth)
	if err != nil {
		return err
	}
	return e.JSON(http.StatusOK, AccountsResponse{
		Accounts:       accounts,
		Providers:      EnabledProviders(e.App, cfg),
		MaxPerProvider: normalizeMaxPerProvider(cfg.MaxPerProvider),
	})
}

func listConnectedAccounts(app core.App, owner *core.Record) ([]ConnectedAccount, error) {
	links, err := app.FindAllExternalAuthsByRecord(owner)
	if err != nil {
		return nil, err
	}
	out := make([]ConnectedAccount, 0, len(links))
	for _, link := range links {
		out = append(out, ConnectedAccount{
			ID:       link.Id,
			Provider: CanonicalProviderKey(link.Provider()),
			Email:    link.GetString("email"),
			Created:  link.Created().String(),
		})
	}
	return out, nil
}

func connectAccountHandler(e *core.RequestEvent, cfg Config) error {
	if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Auth) {
		return e.ForbiddenError("This account is not authorized.", nil)
	}

	var in struct {
		Proof        string          `json:"proof"`
		CurrentProof string          `json:"currentProof"`
		Merge        bool            `json:"merge"`
		Extra        json.RawMessage `json:"extra"`
	}
	if err := e.BindBody(&in); err != nil || strings.TrimSpace(in.Proof) == "" {
		return e.BadRequestError("Connect a sign-in account first.", nil)
	}

	secret := e.Auth.TokenKey() + cfg.proofSecretSuffix()
	claims, err := security.ParseJWT(in.Proof, secret)
	if err != nil {
		return e.BadRequestError("Connect the account again. Its confirmation expired.", nil)
	}

	providerRaw, _ := claims["provider"].(string)
	provider := PocketBaseProviderName(providerRaw)
	identity, _ := claims["identity"].(string)
	owner, _ := claims["owner"].(string)
	emailRaw, _ := claims["email"].(string)
	email := strings.TrimSpace(emailRaw)

	if provider == "" || identity == "" || !cfg.isProviderAllowed(provider) {
		return e.BadRequestError("Invalid account confirmation.", nil)
	}
	if cfg.AllowEmail != nil && !cfg.AllowEmail(e.Auth.Email()) {
		return e.ForbiddenError("This email address is not allowed.", nil)
	}

	var canonical *core.Record
	err = e.App.RunInTransaction(func(tx core.App) error {
		col, err := tx.FindCachedCollectionByNameOrId(cfg.collectionName())
		if err != nil {
			return err
		}
		current, err := tx.FindRecordById(col.Id, e.Auth.Id)
		if err != nil {
			return err
		}
		if (!cfg.EmailAuth.DisableEmailVerification && !current.Verified()) ||
			(cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(current)) {
			return e.ForbiddenError("Sign in again before connecting accounts.", nil)
		}

		link, err := tx.FindFirstExternalAuthByExpr(dbx.HashExp{
			"collectionRef": col.Id,
			"provider":      provider,
			"providerId":    identity,
		})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if (link == nil && owner != "") || (link != nil && link.RecordRef() != owner) {
			return e.BadRequestError("This sign-in account changed. Connect it again.", nil)
		}

		canonical = current
		if owner != "" && owner != current.Id {
			if cfg.OnMerge == nil {
				return apis.NewApiError(http.StatusConflict, "This sign-in account already belongs to another user.", nil)
			}
			if !in.Merge {
				return e.BadRequestError("Confirm both accounts before combining them.", nil)
			}

			first, err := security.ParseJWT(in.CurrentProof, secret)
			if err != nil || first["owner"] != current.Id {
				return e.ForbiddenError("Confirm your current account with its connected sign-in first.", nil)
			}
			firstProviderRaw, _ := first["provider"].(string)
			firstProvider := PocketBaseProviderName(firstProviderRaw)
			firstIdentity, _ := first["identity"].(string)
			firstEmailRaw, _ := first["email"].(string)
			firstEmail := strings.TrimSpace(firstEmailRaw)

			firstLink, err := tx.FindFirstExternalAuthByExpr(dbx.HashExp{
				"collectionRef": col.Id,
				"provider":      firstProvider,
				"providerId":    firstIdentity,
				"recordRef":     current.Id,
			})
			if err != nil || firstLink == nil {
				return e.ForbiddenError("Confirm your current sign-in account again.", nil)
			}
			if firstEmail != "" {
				firstLink.Set("email", firstEmail)
				if err := tx.Save(firstLink); err != nil {
					return err
				}
			}

			other, err := tx.FindRecordById(col.Id, owner)
			if err != nil {
				return err
			}
			if (!cfg.EmailAuth.DisableEmailVerification && !other.Verified()) ||
				(cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(other)) {
				return e.BadRequestError("This account has already changed. Connect it again.", nil)
			}

			canonical, err = cfg.OnMerge(tx, current, other)
			if err != nil {
				return err
			}
			if canonical == nil {
				return errors.New("OnMerge returned a nil canonical record")
			}

			// Refresh link after OnMerge in case OnMerge already reassigned _externalAuths rows.
			refreshed, err := tx.FindFirstExternalAuthByExpr(dbx.HashExp{
				"collectionRef": col.Id,
				"provider":      provider,
				"providerId":    identity,
			})
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if refreshed != nil {
				link = refreshed
			}
			link.SetRecordRef(canonical.Id)
		}

		if link == nil {
			if limit, limited := cfg.maxPerProviderFor(provider); limited {
				existing, err := tx.FindAllExternalAuthsByRecord(canonical)
				if err != nil {
					return err
				}
				count := 0
				for _, row := range existing {
					if CanonicalProviderKey(row.Provider()) == CanonicalProviderKey(provider) {
						count++
					}
				}
				if count >= limit {
					return e.BadRequestError("Maximum connected accounts reached for this provider.", nil)
				}
			}
			link = core.NewExternalAuth(tx)
			link.SetCollectionRef(canonical.Collection().Id)
			link.SetRecordRef(canonical.Id)
			link.SetProvider(provider)
			link.SetProviderId(identity)
		}

		if email != "" || link.GetString("email") == "" {
			link.Set("email", email)
		}
		if err := tx.Save(link); err != nil {
			return err
		}

		if err := enforceMaxPerProviderForRecord(tx, canonical, cfg); err != nil {
			return err
		}

		if cfg.OnAccountConnect != nil {
			if err := cfg.OnAccountConnect(tx, canonical, maps.Clone(claims), in.Extra); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}

	accounts, err := listConnectedAccounts(e.App, canonical)
	if err != nil {
		return err
	}
	if err := apis.EnrichRecord(e, canonical); err != nil {
		return err
	}
	token, err := canonical.NewAuthToken()
	if err != nil {
		return e.InternalServerError("Failed to create auth token.", err)
	}

	return e.JSON(http.StatusOK, map[string]any{
		"accounts": accounts,
		"record":   canonical,
		"token":    token,
	})
}

func enforceMaxPerProviderForRecord(app core.App, owner *core.Record, cfg Config) error {
	if len(cfg.MaxPerProvider) == 0 {
		return nil
	}
	links, err := app.FindAllExternalAuthsByRecord(owner)
	if err != nil {
		return err
	}
	counts := make(map[string]int, len(links))
	for _, link := range links {
		key := CanonicalProviderKey(link.Provider())
		counts[key]++
		if limit, limited := cfg.maxPerProviderFor(key); limited && counts[key] > limit {
			return apis.NewBadRequestError("Maximum connected accounts reached for this provider.", nil)
		}
	}
	return nil
}

func deleteAccountHandler(e *core.RequestEvent, cfg Config) error {
	if cfg.IsAuthorizedUser != nil && !cfg.IsAuthorizedUser(e.Auth) {
		return e.ForbiddenError("This account is not authorized.", nil)
	}
	id := strings.TrimSpace(e.Request.PathValue("id"))
	if id == "" {
		return e.NotFoundError("Connected account not found.", nil)
	}

	err := e.App.RunInTransaction(func(tx core.App) error {
		col, err := tx.FindCachedCollectionByNameOrId(cfg.collectionName())
		if err != nil {
			return err
		}
		link, err := tx.FindRecordById(core.CollectionNameExternalAuths, id)
		if err != nil || link.GetString("collectionRef") != col.Id || link.GetString("recordRef") != e.Auth.Id {
			return e.NotFoundError("Connected account not found.", nil)
		}

		owner, err := tx.FindRecordById(col.Id, e.Auth.Id)
		if err != nil {
			return err
		}
		links, err := tx.FindAllExternalAuthsByRecord(owner)
		if err != nil {
			return err
		}
		if len(links) <= 1 && !canUnlinkLast(col, owner, cfg) {
			return e.BadRequestError("Keep at least one sign-in account connected.", nil)
		}

		return tx.Delete(link)
	})
	if err != nil {
		return err
	}
	return e.NoContent(http.StatusNoContent)
}
