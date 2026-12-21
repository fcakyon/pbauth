package oauth

import (
	"fmt"
	"strings"
	"sync"

	"github.com/pocketbase/pocketbase/core"
)

const (
	// OAuthCollectionsMigrationFile is the PocketBase migration filename registered by RegisterMigrations.
	OAuthCollectionsMigrationFile = "202612020001_pbauth_oauth_collections.go"
)

var migrationsMu sync.Mutex

// RegisterMigrations registers the OAuth collections migration on PocketBase's global
// AppMigrations list. Safe to call multiple times.
func RegisterMigrations(names ...CollectionNames) {
	var raw CollectionNames
	if len(names) > 0 {
		raw = names[0]
	}
	resolved := raw.withDefaults("")
	file := OAuthCollectionsMigrationFile
	if resolved.Clients != DefaultClientsCollection || resolved.Codes != DefaultCodesCollection ||
		resolved.Tokens != DefaultTokensCollection || resolved.JTIs != DefaultJTIsCollection {
		file = fmt.Sprintf("202612020001_pbauth_oauth_%s.go", sanitizeIndexSegment(resolved.Tokens))
	}

	migrationsMu.Lock()
	defer migrationsMu.Unlock()

	for _, item := range core.AppMigrations.Items() {
		if item.File == file {
			return
		}
	}

	core.AppMigrations.Register(
		func(txApp core.App) error {
			return EnsureCollections(txApp, resolved)
		},
		func(txApp core.App) error {
			for _, name := range []string{resolved.JTIs, resolved.Tokens, resolved.Codes, resolved.Clients} {
				if col, err := txApp.FindCollectionByNameOrId(name); err == nil && col != nil {
					if err := txApp.Delete(col); err != nil {
						return err
					}
				}
			}
			return nil
		},
		file,
	)
}

// EnsureCollections creates or updates the PocketBase collections required for OAuth 2.1 clients,
// authorization codes, token grants, and SEP-990 ID-JAG replay JTIs. All OAuth collections have
// nil API rules so they are never readable or writable via /api/collections/*.
func EnsureCollections(app core.App, names ...CollectionNames) error {
	var raw CollectionNames
	if len(names) > 0 {
		raw = names[0]
	}
	resolved := raw.withDefaults("")

	usersCol, err := app.FindCollectionByNameOrId(resolved.Users)
	if err != nil {
		return fmt.Errorf("find %s collection: %w", resolved.Users, err)
	}

	if err := ensureCollection(app, resolved.Clients, func(c *core.Collection) {
		clearCollectionAPIRules(c)
		addMissingFields(c,
			&core.TextField{Name: "client_id", Required: true, Max: 512},
			&core.TextField{Name: "client_secret_hash", Max: 256, Hidden: true},
			&core.TextField{Name: "client_name", Required: true, Max: 256},
			&core.TextField{Name: "client_uri", Max: 1024},
			&core.JSONField{Name: "redirect_uris", Required: true, MaxSize: 65536},
			&core.JSONField{Name: "grant_types", MaxSize: 8192},
			&core.JSONField{Name: "response_types", MaxSize: 8192},
			&core.TextField{Name: "token_endpoint_auth_method", Required: true, Max: 64},
			&core.TextField{Name: "scope", Max: 512},
			&core.BoolField{Name: "is_cimd"},
			&core.BoolField{Name: "is_predefined"},
			&core.DateField{Name: "cimd_fetched_at"},
			&core.AutodateField{Name: "created", OnCreate: true},
			&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
		)
		seg := sanitizeIndexSegment(resolved.Clients)
		c.AddIndex("idx_"+seg+"_client_id", true, "client_id", "")
	}); err != nil {
		return err
	}

	if err := ensureCollection(app, resolved.Codes, func(c *core.Collection) {
		clearCollectionAPIRules(c)
		addMissingFields(c,
			&core.TextField{Name: "code_hash", Required: true, Max: 128, Hidden: true},
			&core.TextField{Name: "client_id", Required: true, Max: 512},
			&core.TextField{Name: "client_name", Max: 256},
			&core.RelationField{
				Name:          "user",
				CollectionId:  usersCol.Id,
				Required:      true,
				MaxSelect:     1,
				CascadeDelete: true,
			},
			&core.TextField{Name: "redirect_uri", Required: true, Max: 2048},
			&core.TextField{Name: "code_challenge", Required: true, Max: 256},
			&core.TextField{Name: "code_challenge_method", Required: true, Max: 32},
			&core.TextField{Name: "resource", Required: true, Max: 1024},
			&core.JSONField{Name: "scopes", Required: true, MaxSize: 8192},
			&core.TextField{Name: "token_id", Max: 128},
			&core.DateField{Name: "expires", Required: true},
			&core.BoolField{Name: "used"},
			&core.AutodateField{Name: "created", OnCreate: true},
			&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
		)
		seg := sanitizeIndexSegment(resolved.Codes)
		c.AddIndex("idx_"+seg+"_code_hash", true, "code_hash", "")
		c.AddIndex("idx_"+seg+"_user", false, "user", "")
		c.AddIndex("idx_"+seg+"_expires", false, "expires", "")
	}); err != nil {
		return err
	}

	if err := ensureCollection(app, resolved.Tokens, func(c *core.Collection) {
		clearCollectionAPIRules(c)
		addMissingFields(c,
			&core.TextField{Name: "token_id", Required: true, Max: 128},
			&core.TextField{Name: "access_token_hash", Required: true, Max: 128, Hidden: true},
			&core.TextField{Name: "refresh_token_hash", Max: 128, Hidden: true},
			&core.TextField{Name: "prev_refresh_token_hash", Max: 128, Hidden: true},
			&core.JSONField{Name: "refresh_token_history", MaxSize: 1048576, Hidden: true},
			&core.TextField{Name: "grant_secret", Max: 128, Hidden: true},
			&core.TextField{Name: "client_id", Required: true, Max: 512},
			&core.TextField{Name: "client_name", Required: true, Max: 256},
			&core.TextField{Name: "label", Max: 120},
			&core.RelationField{
				Name:          "user",
				CollectionId:  usersCol.Id,
				Required:      true,
				MaxSelect:     1,
				CascadeDelete: true,
			},
			&core.TextField{Name: "resource", Required: true, Max: 1024},
			&core.JSONField{Name: "scopes", Required: true, MaxSize: 8192},
			&core.DateField{Name: "access_expires", Required: true},
			&core.DateField{Name: "refresh_expires"},
			&core.DateField{Name: "rotated_at"},
			&core.DateField{Name: "last_used_at"},
			&core.BoolField{Name: "revoked"},
			&core.AutodateField{Name: "created", OnCreate: true},
			&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
		)
		seg := sanitizeIndexSegment(resolved.Tokens)
		c.AddIndex("idx_"+seg+"_token_id", true, "token_id", "")
		c.AddIndex("idx_"+seg+"_access_hash", true, "access_token_hash", "")
		c.AddIndex("idx_"+seg+"_refresh_hash", false, "refresh_token_hash", "")
		c.AddIndex("idx_"+seg+"_prev_refresh_hash", false, "prev_refresh_token_hash", "")
		c.AddIndex("idx_"+seg+"_user", false, "user", "")
	}); err != nil {
		return err
	}

	if err := ensureCollection(app, resolved.JTIs, func(c *core.Collection) {
		clearCollectionAPIRules(c)
		addMissingFields(c,
			&core.TextField{Name: "jti_hash", Required: true, Max: 128, Hidden: true},
			&core.TextField{Name: "issuer", Required: true, Max: 512},
			&core.DateField{Name: "expires", Required: true},
			&core.AutodateField{Name: "created", OnCreate: true},
		)
		seg := sanitizeIndexSegment(resolved.JTIs)
		c.AddIndex("idx_"+seg+"_jti_hash", true, "jti_hash", "")
		c.AddIndex("idx_"+seg+"_expires", false, "expires", "")
	}); err != nil {
		return err
	}

	return nil
}

func clearCollectionAPIRules(c *core.Collection) {
	c.ListRule = nil
	c.ViewRule = nil
	c.CreateRule = nil
	c.UpdateRule = nil
	c.DeleteRule = nil
}

func addMissingFields(c *core.Collection, fields ...core.Field) {
	for _, f := range fields {
		if c.Fields.GetByName(f.GetName()) == nil {
			c.Fields.Add(f)
		}
	}
}

func ensureCollection(app core.App, name string, configure func(c *core.Collection)) error {
	existing, err := app.FindCollectionByNameOrId(name)
	if err == nil && existing != nil {
		configure(existing)
		return app.Save(existing)
	}
	col := core.NewBaseCollection(name)
	configure(col)
	return app.Save(col)
}

func sanitizeIndexSegment(name string) string {
	var b strings.Builder
	for _, r := range name {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := b.String()
	if out == "" {
		return "oauth"
	}
	return out
}
