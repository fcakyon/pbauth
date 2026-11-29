package pbauth

import (
	"errors"
	"strings"
	"sync"

	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tools/dbutils"
)

const (
	// ExternalAuthsMigrationFile is the PocketBase migration filename registered by RegisterMigrations.
	ExternalAuthsMigrationFile = "202611290001_pbauth_external_auths.go"

	idxExternalAuthsRecordProvider = "idx_externalAuths_record_provider"
)

var migrationsMu sync.Mutex

// RegisterMigrations registers pbauth's _externalAuths schema migration on PocketBase's
// global AppMigrations list. Safe to call multiple times.
func RegisterMigrations() {
	migrationsMu.Lock()
	defer migrationsMu.Unlock()

	for _, item := range core.AppMigrations.Items() {
		if item.File == ExternalAuthsMigrationFile {
			return
		}
	}

	core.AppMigrations.Register(
		func(txApp core.App) error {
			return ApplyExternalAuthsSchema(txApp)
		},
		func(txApp core.App) error {
			var dupes int
			err := txApp.DB().NewQuery(
				`SELECT COUNT(*) FROM (
					SELECT 1 FROM {{_externalAuths}}
					GROUP BY [[collectionRef]], [[recordRef]], [[provider]]
					HAVING COUNT(*) > 1
				)`,
			).Row(&dupes)
			if err != nil {
				return err
			}
			if dupes > 0 {
				return errors.New("cannot revert _externalAuths index while users have multiple accounts for one provider")
			}

			external, err := txApp.FindCollectionByNameOrId(core.CollectionNameExternalAuths)
			if err != nil {
				return err
			}
			external.RemoveIndex(idxExternalAuthsRecordProvider)
			external.AddIndex(idxExternalAuthsRecordProvider, true, "collectionRef, recordRef, provider", "")
			external.Fields.RemoveByName("email")
			return txApp.SaveNoValidate(external)
		},
		ExternalAuthsMigrationFile,
	)
}

// ApplyExternalAuthsSchema updates PocketBase's _externalAuths collection so one user can
// connect multiple accounts per provider (while keeping (collectionRef, provider, providerId)
// globally unique), adds an email field, and backfills single-link existing users' emails.
func ApplyExternalAuthsSchema(app core.App) error {
	external, err := app.FindCollectionByNameOrId(core.CollectionNameExternalAuths)
	if err != nil {
		return err
	}

	changed := false

	rawIdx := ""
	for _, idx := range external.Indexes {
		if strings.EqualFold(dbutils.ParseIndex(idx).IndexName, idxExternalAuthsRecordProvider) {
			rawIdx = idx
			break
		}
	}
	if rawIdx == "" || dbutils.ParseIndex(rawIdx).Unique {
		external.RemoveIndex(idxExternalAuthsRecordProvider)
		external.AddIndex(idxExternalAuthsRecordProvider, false, "collectionRef, recordRef, provider", "")
		changed = true
	}

	if external.Fields.GetByName("email") == nil {
		external.Fields.Add(&core.EmailField{Name: "email"})
		changed = true
	}

	if changed {
		// PocketBase protects system indexes in its standard validator.
		if err := app.SaveNoValidate(external); err != nil {
			return err
		}
	}

	return backfillSingleLinkEmails(app)
}

func backfillSingleLinkEmails(app core.App) error {
	rows, err := app.FindAllRecords(core.CollectionNameExternalAuths)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	type ownerKey struct {
		collectionRef string
		recordRef     string
	}
	byOwner := make(map[ownerKey][]*core.Record, len(rows))
	for _, row := range rows {
		key := ownerKey{
			collectionRef: row.GetString("collectionRef"),
			recordRef:     row.GetString("recordRef"),
		}
		byOwner[key] = append(byOwner[key], row)
	}

	for key, links := range byOwner {
		if len(links) != 1 {
			continue
		}
		link := links[0]
		if link.GetString("email") != "" {
			continue
		}
		owner, err := app.FindRecordById(key.collectionRef, key.recordRef)
		if err != nil || owner.Email() == "" {
			continue
		}
		link.Set("email", owner.Email())
		if err := app.Save(link); err != nil {
			return err
		}
	}
	return nil
}
