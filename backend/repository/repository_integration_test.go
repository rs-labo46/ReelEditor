package repository_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/url"
	"os"
	"reeleditor/db"
	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/usecase"
	"reeleditor/validator"
	"strings"
	"testing"
	"time"

	"gorm.io/gorm"
)

func testDB(t *testing.T) *gorm.DB {
	t.Helper()
	raw := os.Getenv("REELEDITOR_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("set REELEDITOR_TEST_DATABASE_URL for isolated PostgreSQL integration tests")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Path != "/reeleditor_coverage" || u.Hostname() != "127.0.0.1" || u.Port() != "55432" || u.User == nil || u.User.Username() != "reeltest" {
		t.Fatal("only the isolated local coverage database is allowed")
	}
	base, err := db.NewDB(raw)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(base) })
	var random [12]byte
	if _, err := rand.Read(random[:]); err != nil {
		t.Fatal(err)
	}
	schema := "coverage_" + hex.EncodeToString(random[:])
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
	conn, err := db.NewDB(u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(conn) })
	if err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	return conn
}
func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func wantErr(t *testing.T, err, want error) {
	t.Helper()
	if !errors.Is(err, want) {
		t.Fatalf("got %v want %v", err, want)
	}
}
func TestRepositories(t *testing.T) {
	conn := testDB(t)
	ctx := context.Background()
	now := time.Now().UTC().Truncate(time.Microsecond)
	ur := repository.NewUserRepository(conn)
	rr := repository.NewRefreshTokenRepository(conn)
	rate := repository.NewRateLimitRepository(conn)
	tx := repository.NewTransaction(conn)
	u := model.User{Name: "test", Email: "test@example.com", Status: "active", PasswordHash: "test-only", CreatedAt: now, UpdatedAt: now}
	must(t, ur.CreateUser(ctx, &u))
	if u.ID == 0 {
		t.Fatal("no id")
	}
	duplicate := u
	duplicate.ID = 0
	wantErr(t, ur.CreateUser(ctx, &duplicate), model.ErrEmailUsed)
	got, err := ur.GetUserByEmail(ctx, u.Email)
	must(t, err)
	if got.ID != u.ID {
		t.Fatal("wrong user")
	}
	_, err = ur.GetUserByEmail(ctx, "missing@example.com")
	wantErr(t, err, model.ErrNotFound)
	_, err = ur.GetByID(ctx, u.ID+1)
	wantErr(t, err, model.ErrNotFound)
	rollback := errors.New("intentional rollback")
	wantErr(t, tx.Within(ctx, func(c context.Context) error {
		locked, err := ur.LockUser(c, u.ID)
		if err != nil {
			return err
		}
		if locked.ID != u.ID {
			return errors.New("wrong lock")
		}
		if err := ur.IncrementTokenVersion(c, u.ID); err != nil {
			return err
		}
		return rollback
	}), rollback)
	got, err = ur.GetByID(ctx, u.ID)
	must(t, err)
	if got.TokenVersion != 0 {
		t.Fatal("rollback failed")
	}
	must(t, tx.Within(ctx, func(c context.Context) error { return ur.IncrementTokenVersion(c, u.ID) }))
	got, err = ur.GetByID(ctx, u.ID)
	must(t, err)
	if got.TokenVersion != 1 {
		t.Fatal("commit failed")
	}
	token := model.RefreshToken{UserID: u.ID, TokenHash: strings.Repeat("a", 64), FamilyID: "family", ExpiresAt: now.Add(time.Hour)}
	must(t, rr.Create(ctx, &token))
	found, err := rr.FindByHash(ctx, token.TokenHash)
	must(t, err)
	if found.ID != token.ID {
		t.Fatal("wrong token")
	}
	_, err = rr.FindByHash(ctx, "missing")
	wantErr(t, err, model.ErrNotFound)
	must(t, rr.MarkUsed(ctx, token.ID, now))
	wantErr(t, rr.MarkUsed(ctx, token.ID, now), model.ErrAuth)
	must(t, rr.RevokeAll(ctx, u.ID, now))
	found, err = rr.FindByHash(ctx, token.TokenHash)
	must(t, err)
	if found.UsedAt == nil || found.RevokedAt == nil {
		t.Fatal("not invalidated")
	}
	expired := model.RefreshToken{UserID: u.ID, TokenHash: strings.Repeat("b", 64), FamilyID: "family", ExpiresAt: now.Add(-time.Minute)}
	must(t, rr.Create(ctx, &expired))
	must(t, rr.DeleteExpired(ctx, now))
	_, err = rr.FindByHash(ctx, expired.TokenHash)
	wantErr(t, err, model.ErrNotFound)
	_, err = rr.FindByHash(ctx, token.TokenHash)
	must(t, err)
	for i := 1; i <= 3; i++ {
		hits, err := rate.Hit(ctx, "active", now.Add(time.Hour))
		must(t, err)
		if hits != i {
			t.Fatalf("hits=%d want %d", hits, i)
		}
	}
	_, err = rate.Hit(ctx, "expired", now.Add(-time.Minute))
	must(t, err)
	must(t, rate.DeleteExpired(ctx, now))
	var count int64
	must(t, conn.Model(&model.RateLimit{}).Where("key = ?", "expired").Count(&count).Error)
	if count != 0 {
		t.Fatal("expired rate retained")
	}
	hits, err := rate.Hit(ctx, "active", now.Add(time.Hour))
	must(t, err)
	if hits != 4 {
		t.Fatal("active rate deleted")
	}
	// A cancelled DB context must not be turned into a successful mutation.
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if err := rr.MarkUsed(canceled, token.ID, now); err == nil {
		t.Fatal("cancelled DB operation succeeded")
	}
}
func TestAuthTransactionAndReuse(t *testing.T) {
	conn := testDB(t)
	ctx := context.Background()
	ur := repository.NewUserRepository(conn)
	rr := repository.NewRefreshTokenRepository(conn)
	tx := repository.NewTransaction(conn)
	uv := validator.NewUserValidator()
	key := []byte(strings.Repeat("k", 32))
	hash := []byte(strings.Repeat("h", 32))
	uc := usecase.NewUserUsecase(ur, rr, tx, uv, key, hash)
	in := model.SignupInput{Name: "test", Email: "test@example.com", Password: "Password123!"}
	first, err := uc.SignUp(ctx, in)
	must(t, err)
	second, err := uc.Refresh(ctx, first.RefreshToken)
	must(t, err)
	if first.RefreshToken == second.RefreshToken || !first.RefreshTokenExpiresAt.Equal(second.RefreshTokenExpiresAt) {
		t.Fatal("rotation")
	}
	_, err = uc.Refresh(ctx, first.RefreshToken)
	wantErr(t, err, model.ErrAuth)
	_, err = uc.Refresh(ctx, second.RefreshToken)
	wantErr(t, err, model.ErrAuth)
	_, err = uc.ValidateTokenVersion(ctx, model.Session{UserID: first.User.ID, Version: 0})
	wantErr(t, err, model.ErrAuth)
	third, err := uc.Login(ctx, model.LoginInput{Email: in.Email, Password: in.Password})
	must(t, err)
	must(t, uc.Logout(ctx, model.Session{UserID: third.User.ID, Version: 1}))
	_, err = uc.Refresh(ctx, third.RefreshToken)
	wantErr(t, err, model.ErrAuth)
	// Force token creation to fail with a real DB constraint; signup must roll back.
	must(t, conn.Exec("ALTER TABLE refresh_tokens ADD CONSTRAINT reject_new_token CHECK (false) NOT VALID").Error)
	in.Email = "rollback@example.com"
	if _, err := uc.SignUp(ctx, in); err == nil {
		t.Fatal("expected token insert failure")
	}
	_, err = ur.GetUserByEmail(ctx, in.Email)
	wantErr(t, err, model.ErrNotFound)
}
