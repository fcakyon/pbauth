package oauth_test

import (
	"fmt"
	"os"
	"sync"
	"testing"

	"github.com/fcakyon/pbauth/oauth"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
)

const testBcryptMinCost = 4 // bcrypt.MinCost (avoids adding direct golang.org/x/crypto dep in go.mod)

var (
	oauthTemplateOnce sync.Once
	oauthTemplateDir  string
	oauthTemplateErr  error
)

func TestMain(m *testing.M) {
	code := m.Run()
	if oauthTemplateDir != "" {
		_ = os.RemoveAll(oauthTemplateDir)
	}
	os.Exit(code)
}

func getOAuthTemplateDir(t *testing.T) string {
	t.Helper()
	oauthTemplateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "pbauth_oauth_test_template_*")
		if err != nil {
			oauthTemplateErr = err
			return
		}
		if err := buildOAuthTestTemplate(dir); err != nil {
			_ = os.RemoveAll(dir)
			oauthTemplateErr = err
			return
		}
		oauthTemplateDir = dir
	})
	if oauthTemplateErr != nil {
		t.Fatalf("init oauth test template dir: %v", oauthTemplateErr)
	}
	return oauthTemplateDir
}

func buildOAuthTestTemplate(dir string) error {
	app := core.NewBaseApp(core.BaseAppConfig{
		DataDir:       dir,
		EncryptionEnv: "pb_test_env",
	})
	if err := app.Bootstrap(); err != nil {
		return fmt.Errorf("bootstrap oauth template app: %w", err)
	}
	defer func() { _ = app.ClearBootstrap() }()

	// Run system migrations and create default OAuth collections directly without mutating global core.AppMigrations.
	if err := app.RunAllMigrations(); err != nil {
		return fmt.Errorf("run oauth template migrations: %w", err)
	}
	if err := oauth.EnsureCollections(app); err != nil {
		return fmt.Errorf("ensure oauth collections: %w", err)
	}

	usersCol, err := app.FindCollectionByNameOrId("users")
	if err != nil {
		return fmt.Errorf("find users collection: %w", err)
	}
	if pw, ok := usersCol.Fields.GetByName(core.FieldNamePassword).(*core.PasswordField); ok && pw != nil {
		pw.Cost = testBcryptMinCost
		if err := app.SaveNoValidate(usersCol); err != nil {
			return fmt.Errorf("set test bcrypt cost on users: %w", err)
		}
	}

	if _, err := app.DB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute(); err != nil {
		return fmt.Errorf("checkpoint main DB WAL: %w", err)
	}
	if _, err := app.AuxDB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute(); err != nil {
		return fmt.Errorf("checkpoint aux DB WAL: %w", err)
	}

	if err := app.ClearBootstrap(); err != nil {
		return fmt.Errorf("clear oauth template bootstrap: %w", err)
	}
	return nil
}

func newClonedOAuthTestApp(t *testing.T) *tests.TestApp {
	t.Helper()
	app, err := tests.NewTestApp(getOAuthTemplateDir(t))
	if err != nil {
		t.Fatalf("new cloned oauth test app: %v", err)
	}
	t.Cleanup(app.Cleanup)
	return app
}
