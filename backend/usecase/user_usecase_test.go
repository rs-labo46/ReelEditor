package usecase

import (
	"context"
	"errors"
	"reeleditor/model"
	"reeleditor/validator"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

type authRepo struct {
	user                                                                                     model.User
	token                                                                                    model.RefreshToken
	created                                                                                  model.RefreshToken
	createUserErr, lookupErr, lockErr, idErr, createTokenErr, markErr, revokeErr, versionErr error
	findErrors                                                                               []error
	finds, marks, revokes, versions                                                          int
}

func (r *authRepo) CreateUser(_ context.Context, u *model.User) error {
	if r.createUserErr != nil {
		return r.createUserErr
	}
	u.ID = 1
	r.user = *u
	return nil
}
func (r *authRepo) GetUserByEmail(_ context.Context, email string) (model.User, error) {
	if r.lookupErr != nil {
		return model.User{}, r.lookupErr
	}
	if email != r.user.Email {
		return model.User{}, model.ErrNotFound
	}
	return r.user, nil
}
func (r *authRepo) GetByID(_ context.Context, _ uint64) (model.User, error) { return r.user, r.idErr }
func (r *authRepo) LockUser(_ context.Context, _ uint64) (model.User, error) {
	return r.user, r.lockErr
}
func (r *authRepo) IncrementTokenVersion(_ context.Context, _ uint64) error {
	r.versions++
	if r.versionErr != nil {
		return r.versionErr
	}
	r.user.TokenVersion++
	return nil
}
func (r *authRepo) Create(_ context.Context, t *model.RefreshToken) error {
	r.created = *t
	return r.createTokenErr
}
func (r *authRepo) FindByHash(_ context.Context, _ string) (model.RefreshToken, error) {
	i := r.finds
	r.finds++
	if i < len(r.findErrors) && r.findErrors[i] != nil {
		return model.RefreshToken{}, r.findErrors[i]
	}
	return r.token, nil
}
func (r *authRepo) MarkUsed(_ context.Context, _ uint64, _ time.Time) error {
	r.marks++
	return r.markErr
}
func (r *authRepo) RevokeAll(_ context.Context, _ uint64, _ time.Time) error {
	r.revokes++
	return r.revokeErr
}
func (r *authRepo) DeleteExpired(context.Context, time.Time) error { return nil }

type directTx struct{ err error }

func (tx directTx) Within(ctx context.Context, fn func(context.Context) error) error {
	if tx.err != nil {
		return tx.err
	}
	return fn(ctx)
}

func fixture(t *testing.T) (*userUsecase, *authRepo) {
	t.Helper()
	hash, err := bcrypt.GenerateFromPassword([]byte("Password123!"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	r := &authRepo{user: model.User{ID: 1, Name: "Test", Email: "test@example.com", Status: "active", PasswordHash: string(hash), TokenVersion: 2}, token: model.RefreshToken{ID: 9, UserID: 1, FamilyID: "family", ExpiresAt: time.Now().Add(time.Hour)}}
	uu := NewUserUsecase(r, r, directTx{}, validator.NewUserValidator(), []byte(strings.Repeat("k", 32)), []byte(strings.Repeat("h", 32))).(*userUsecase)
	return uu, r
}
func assertAuthError(t *testing.T, got, want error) {
	t.Helper()
	if !errors.Is(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
func assertTokens(t *testing.T, uu *userUsecase, r *authRepo, tokens AuthTokens) {
	t.Helper()
	if len(tokens.RefreshToken) != 43 || tokens.User.ID != r.user.ID || r.created.TokenHash != hashToken(uu.hashKey, tokens.RefreshToken) || r.created.TokenHash == tokens.RefreshToken || r.created.FamilyID == "" || !tokens.RefreshTokenExpiresAt.Equal(r.created.ExpiresAt) {
		t.Fatal("invalid token persistence")
	}
	claims := &AccessClaims{}
	parsed, err := jwt.ParseWithClaims(tokens.AccessToken, claims, func(*jwt.Token) (interface{}, error) { return uu.signingKey, nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("reeleditor"), jwt.WithExpirationRequired())
	if err != nil || !parsed.Valid || claims.Subject != "1" || claims.Version != r.user.TokenVersion || !claims.ExpiresAt.Time.Equal(tokens.AccessTokenExpiresAt) {
		t.Fatalf("invalid access claims: %v", err)
	}
}
func TestSignupUsecase(t *testing.T) {
	fail := errors.New("database down")
	for _, tc := range []struct {
		name   string
		adjust func(*userUsecase, *authRepo, *model.SignupInput)
		want   error
	}{
		{"success", func(*userUsecase, *authRepo, *model.SignupInput) {}, nil},
		{"invalid", func(_ *userUsecase, _ *authRepo, in *model.SignupInput) { in.Name = "" }, model.ErrInvalid},
		{"duplicate", func(_ *userUsecase, r *authRepo, _ *model.SignupInput) { r.createUserErr = model.ErrEmailUsed }, model.ErrEmailUsed},
		{"create failure", func(_ *userUsecase, r *authRepo, _ *model.SignupInput) { r.createUserErr = fail }, fail},
		{"token failure", func(_ *userUsecase, r *authRepo, _ *model.SignupInput) { r.createTokenErr = fail }, fail},
		{"transaction failure", func(u *userUsecase, _ *authRepo, _ *model.SignupInput) { u.tx = directTx{fail} }, fail},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r := fixture(t)
			in := model.SignupInput{Name: " Test ", Email: " TEST@example.com ", Password: "Password123!"}
			tc.adjust(u, r, &in)
			out, err := u.SignUp(context.Background(), in)
			assertAuthError(t, err, tc.want)
			if err == nil {
				assertTokens(t, u, r, out)
				if r.user.Email != "test@example.com" || r.user.Name != "Test" || bcrypt.CompareHashAndPassword([]byte(r.user.PasswordHash), []byte(in.Password)) != nil {
					t.Fatal("normalization/hash failed")
				}
			}
		})
	}
}
func TestLoginUsecase(t *testing.T) {
	fail := errors.New("database down")
	for _, tc := range []struct {
		name   string
		adjust func(*authRepo, *model.LoginInput)
		want   error
	}{
		{"success", func(*authRepo, *model.LoginInput) {}, nil},
		{"invalid", func(_ *authRepo, in *model.LoginInput) { in.Email = "bad" }, model.ErrLogin},
		{"not registered", func(_ *authRepo, in *model.LoginInput) { in.Email = "missing@example.com" }, model.ErrLogin},
		{"lookup failure", func(r *authRepo, _ *model.LoginInput) { r.lookupErr = fail }, fail},
		{"wrong password", func(_ *authRepo, in *model.LoginInput) { in.Password = "wrong" }, model.ErrLogin},
		{"inactive", func(r *authRepo, _ *model.LoginInput) { r.user.Status = "deleting" }, model.ErrLogin},
		{"lock missing", func(r *authRepo, _ *model.LoginInput) { r.lockErr = model.ErrNotFound }, model.ErrAuth},
		{"lock failure", func(r *authRepo, _ *model.LoginInput) { r.lockErr = fail }, fail},
		{"token failure", func(r *authRepo, _ *model.LoginInput) { r.createTokenErr = fail }, fail},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r := fixture(t)
			in := model.LoginInput{Email: " TEST@example.com ", Password: "Password123!"}
			tc.adjust(r, &in)
			out, err := u.Login(context.Background(), in)
			assertAuthError(t, err, tc.want)
			if err == nil {
				assertTokens(t, u, r, out)
			} else if out.AccessToken != "" {
				t.Fatal("token returned on failure")
			}
		})
	}
}
func TestRefreshUsecase(t *testing.T) {
	fail := errors.New("database down")
	now := time.Now()
	for _, tc := range []struct {
		name                     string
		adjust                   func(*authRepo, *string)
		want                     error
		marks, revokes, versions int
	}{
		{"rotate", func(*authRepo, *string) {}, nil, 1, 0, 0},
		{"length", func(_ *authRepo, s *string) { *s = "bad" }, model.ErrAuth, 0, 0, 0},
		{"missing", func(r *authRepo, _ *string) { r.findErrors = []error{model.ErrNotFound} }, model.ErrAuth, 0, 0, 0},
		{"lookup failure", func(r *authRepo, _ *string) { r.findErrors = []error{fail} }, fail, 0, 0, 0},
		{"lock missing", func(r *authRepo, _ *string) { r.lockErr = model.ErrNotFound }, model.ErrAuth, 0, 0, 0},
		{"lock failure", func(r *authRepo, _ *string) { r.lockErr = fail }, fail, 0, 0, 0},
		{"reread missing", func(r *authRepo, _ *string) { r.findErrors = []error{nil, model.ErrNotFound} }, model.ErrAuth, 0, 0, 0},
		{"reread failure", func(r *authRepo, _ *string) { r.findErrors = []error{nil, fail} }, fail, 0, 0, 0},
		{"inactive", func(r *authRepo, _ *string) { r.user.Status = "deleting" }, model.ErrAuth, 0, 0, 0},
		{"revoked", func(r *authRepo, _ *string) { r.token.RevokedAt = &now }, model.ErrAuth, 0, 0, 0},
		{"expired", func(r *authRepo, _ *string) { r.token.ExpiresAt = now.Add(-time.Minute) }, model.ErrAuth, 0, 0, 0},
		{"reuse", func(r *authRepo, _ *string) { r.token.UsedAt = &now }, model.ErrAuth, 0, 1, 1},
		{"revoke failure", func(r *authRepo, _ *string) { r.token.UsedAt = &now; r.revokeErr = fail }, fail, 0, 1, 0},
		{"version failure", func(r *authRepo, _ *string) { r.token.UsedAt = &now; r.versionErr = fail }, fail, 0, 1, 1},
		{"mark failure", func(r *authRepo, _ *string) { r.markErr = fail }, fail, 1, 0, 0},
		{"issue failure", func(r *authRepo, _ *string) { r.createTokenErr = fail }, fail, 1, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r := fixture(t)
			raw := strings.Repeat("A", 43)
			tc.adjust(r, &raw)
			out, err := u.Refresh(context.Background(), raw)
			assertAuthError(t, err, tc.want)
			if r.marks != tc.marks || r.revokes != tc.revokes || r.versions != tc.versions {
				t.Fatal("unexpected mutation")
			}
			if err == nil {
				assertTokens(t, u, r, out)
				if r.created.FamilyID != r.token.FamilyID || !r.created.ExpiresAt.Equal(r.token.ExpiresAt) || out.RefreshToken == raw {
					t.Fatal("rotation invariant failed")
				}
			} else if out.AccessToken != "" {
				t.Fatal("token returned on failure")
			}
		})
	}
}
func TestValidateAndLogoutUsecase(t *testing.T) {
	fail := errors.New("db error")
	for _, tc := range []struct {
		name   string
		adjust func(*authRepo, *model.Session)
		want   error
	}{
		{"valid", func(*authRepo, *model.Session) {}, nil},
		{"missing", func(r *authRepo, _ *model.Session) { r.idErr = model.ErrNotFound; r.lockErr = model.ErrNotFound }, model.ErrAuth},
		{"db error", func(r *authRepo, _ *model.Session) { r.idErr = fail; r.lockErr = fail }, fail},
		{"wrong id", func(_ *authRepo, s *model.Session) { s.UserID = 2 }, model.ErrAuth},
		{"wrong version", func(_ *authRepo, s *model.Session) { s.Version = 1 }, model.ErrAuth},
		{"inactive", func(r *authRepo, _ *model.Session) { r.user.Status = "deleting" }, model.ErrAuth},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r := fixture(t)
			s := model.Session{UserID: 1, Version: 2}
			tc.adjust(r, &s)
			profile, err := u.ValidateTokenVersion(context.Background(), s)
			assertAuthError(t, err, tc.want)
			if err == nil && profile != r.user.Response() {
				t.Fatal("wrong profile")
			}
			assertAuthError(t, u.Logout(context.Background(), s), tc.want)
			if tc.want == nil {
				if r.revokes != 1 || r.user.TokenVersion != 3 {
					t.Fatal("logout did not revoke")
				}
				_, err = u.ValidateTokenVersion(context.Background(), s)
				assertAuthError(t, err, model.ErrAuth)
			} else if r.revokes != 0 {
				t.Fatal("invalid session revoked tokens")
			}
		})
	}
}
