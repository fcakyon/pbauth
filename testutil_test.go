package pbauth_test

import (
	"fmt"
	"os"
	"sync"
	"testing"

	"github.com/fcakyon/pbauth"
	"github.com/pocketbase/pocketbase/core"
	"github.com/pocketbase/pocketbase/tests"
)

const testBcryptMinCost = 4 // bcrypt.MinCost (avoids adding direct golang.org/x/crypto dep in go.mod)

var (
	testTemplateOnce sync.Once
	testTemplateDir  string
	testTemplateErr  error
)

func TestMain(m *testing.M) {
	code := m.Run()
	if testTemplateDir != "" {
		_ = os.RemoveAll(testTemplateDir)
	}
	os.Exit(code)
}

func getTestTemplateDir(t *testing.T) string {
	t.Helper()
	testTemplateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "pbauth_test_template_*")
		if err != nil {
			testTemplateErr = err
			return
		}
		if err := buildTestTemplate(dir); err != nil {
			_ = os.RemoveAll(dir)
			testTemplateErr = err
			return
		}
		testTemplateDir = dir
	})
	if testTemplateErr != nil {
		t.Fatalf("init test template dir: %v", testTemplateErr)
	}
	return testTemplateDir
}

func buildTestTemplate(dir string) error {
	app := core.NewBaseApp(core.BaseAppConfig{
		DataDir:       dir,
		EncryptionEnv: "pb_test_env",
	})
	if err := app.Bootstrap(); err != nil {
		return fmt.Errorf("bootstrap template app: %w", err)
	}
	defer func() { _ = app.ClearBootstrap() }()

	// Run system migrations and apply pbauth's schema directly without registering onto global core.AppMigrations.
	if err := app.RunAllMigrations(); err != nil {
		return fmt.Errorf("run template migrations: %w", err)
	}
	if err := pbauth.ApplyExternalAuthsSchema(app); err != nil {
		return fmt.Errorf("apply externalAuths schema: %w", err)
	}

	for _, colName := range []string{"users", core.CollectionNameOTPs} {
		col, err := app.FindCollectionByNameOrId(colName)
		if err != nil {
			return fmt.Errorf("find %s collection: %w", colName, err)
		}
		if pw, ok := col.Fields.GetByName(core.FieldNamePassword).(*core.PasswordField); ok && pw != nil {
			pw.Cost = testBcryptMinCost
			if err := app.SaveNoValidate(col); err != nil {
				return fmt.Errorf("set test bcrypt cost on %s: %w", colName, err)
			}
		}
	}

	if _, err := app.DB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute(); err != nil {
		return fmt.Errorf("checkpoint main DB WAL: %w", err)
	}
	if _, err := app.AuxDB().NewQuery("PRAGMA wal_checkpoint(TRUNCATE)").Execute(); err != nil {
		return fmt.Errorf("checkpoint aux DB WAL: %w", err)
	}

	if err := app.ClearBootstrap(); err != nil {
		return fmt.Errorf("clear template bootstrap: %w", err)
	}
	return nil
}

func newClonedTestApp(t *testing.T) *tests.TestApp {
	t.Helper()
	app, err := tests.NewTestApp(getTestTemplateDir(t))
	if err != nil {
		t.Fatalf("new cloned test app: %v", err)
	}
	t.Cleanup(app.Cleanup)
	return app
}
