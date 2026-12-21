package usecase

import (
	"context"
	"errors"
	"reeleditor/model"
	"reeleditor/validator"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// Validatorの契約が壊れた場合もbcryptのエラーを無視しないことを検証する。
type permissiveValidator struct{}

func (permissiveValidator) UserValidate(model.SignupInput) error { return nil }
func (permissiveValidator) LoginValidate(model.LoginInput) error { return nil }

func TestSignupHashFailure(t *testing.T) {
	u, r := fixture(t)
	u.uv = permissiveValidator{}
	before := r.user
	out, err := u.SignUp(context.Background(), model.SignupInput{Name: "Test", Email: "new@example.com", Password: strings.Repeat("a", 73)})
	if !errors.Is(err, bcrypt.ErrPasswordTooLong) || out.AccessToken != "" || out.RefreshToken != "" || r.user != before || r.created.TokenHash != "" {
		t.Fatal("bcrypt failure must not create a user or issue tokens")
	}
}

func TestUserUsecaseInitializationFailure(t *testing.T) {
	defer func() {
		if got := recover(); got != "bcrypt初期化失敗" {
			t.Fatalf("expected fail-closed startup, got %v", got)
		}
	}()
	newUserUsecase(nil, nil, nil, validator.NewUserValidator(), nil, nil, func([]byte, int) ([]byte, error) { return nil, errors.New("hash unavailable") })
}

func TestIssueSigningFailure(t *testing.T) {
	u, r := fixture(t)
	fail := errors.New("signing unavailable")
	called := false
	out, err := u.issueWithSigner(context.Background(), r.user, "family", time.Now().Add(time.Hour), func(claims AccessClaims, key []byte) (string, error) {
		called = true
		if claims.Subject != "1" || claims.Version != r.user.TokenVersion || string(key) != string(u.signingKey) {
			t.Fatal("invalid signing input")
		}
		return "", fail
	})
	if !called || !errors.Is(err, fail) || out.AccessToken != "" || out.RefreshToken != "" || r.created.TokenHash != "" {
		t.Fatal("signing failure must not persist or return tokens")
	}
}
