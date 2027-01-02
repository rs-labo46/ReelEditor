package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"reeleditor/db"
	"reeleditor/model"
	"strings"
	"testing"
	"time"
)

func migrationDSN(t *testing.T) string {
	t.Helper()
	raw := os.Getenv("REELEDITOR_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("set REELEDITOR_TEST_DATABASE_URL for isolated PostgreSQL tests")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() != "127.0.0.1" || u.Port() != "55432" || u.Path != "/reeleditor_coverage" || u.User == nil || u.User.Username() != "reeltest" {
		t.Fatal("only the isolated local coverage database is allowed")
	}
	u = &url.URL{Scheme: "postgres", Host: "127.0.0.1:55432", Path: "/reeleditor_coverage", User: u.User, RawQuery: "sslmode=disable"}
	base, err := db.NewDB(u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(base) })
	var random [12]byte
	rand.Read(random[:])
	schema := "coverage_migrate_" + hex.EncodeToString(random[:])
	if err := base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	return u.String()
}

func migrationEnv(t *testing.T, dsn string) {
	t.Helper()
	t.Setenv("APP_ENV", "development")
	t.Setenv("PORT", "8080")
	t.Setenv("FE_URL", "http://localhost:3000")
	t.Setenv("JWT_SECRET", strings.Repeat("j", 32))
	t.Setenv("REFRESH_HASH_KEY", strings.Repeat("r", 32))
	t.Setenv("RATE_HASH_KEY", strings.Repeat("k", 32))
	t.Setenv("DATABASE_URL", dsn)
}

func TestMigrationMainSuccess(t *testing.T) {
	dsn := migrationDSN(t)
	// Test run before invoking main so failures are reported rather than exiting the test process.
	if err := run(dsn); err != nil {
		t.Fatal(err)
	}
	migrationEnv(t, dsn)
	main() // repeat migration through actual entry point (must be idempotent)
	conn, err := db.NewDB(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.CloseDB(conn)
	if !conn.Migrator().HasTable(&model.User{}) || !conn.Migrator().HasTable(&model.RefreshToken{}) || !conn.Migrator().HasTable(&model.RateLimit{}) || !conn.Migrator().HasTable(&model.Project{}) || !conn.Migrator().HasTable(&model.Source{}) || !conn.Migrator().HasTable(&model.SourceFile{}) || !conn.Migrator().HasTable(&model.Clip{}) {
		t.Fatal("migration did not create all tables")
	}
}

func TestMigrationFailure(t *testing.T) {
	dsn := migrationDSN(t)
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("default_transaction_read_only", "on")
	u.RawQuery = q.Encode()
	// A real PostgreSQL read-only transaction must reject schema changes.
	if err := run(u.String()); err == nil || err.Error() != "マイグレーションに失敗しました" {
		t.Fatalf("expected migration failure: %v", err)
	}
}

func TestMigrationFatalHelper(t *testing.T) {
	if os.Getenv("REELEDITOR_MIGRATION_FATAL_HELPER") != "1" {
		return
	}
	if os.Getenv("DATABASE_URL") != "postgres://%invalid" {
		t.Fatal("fatal helper requires the intentionally invalid DSN")
	}
	main()
}

func TestMigrationMainDBFailure(t *testing.T) {
	migrationEnv(t, "postgres://%invalid")
	t.Setenv("REELEDITOR_MIGRATION_FATAL_HELPER", "1")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestMigrationFatalHelper$")
	out, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(string(out), "マイグレーション用DB接続に失敗しました") {
		t.Fatalf("unexpected migration result: %v %s", err, out)
	}
}
