package middleware

import (
	"context"
	"errors"
	"net/http/httptest"
	"reeleditor/model"
	"reeleditor/usecase"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
)

type versionStub struct {
	usecase.IUserUsecase
	err   error
	got   model.Session
	calls int
}

func (s *versionStub) ValidateTokenVersion(_ context.Context, v model.Session) (model.UserResponse, error) {
	s.calls++
	s.got = v
	return model.UserResponse{ID: v.UserID}, s.err
}
func TestTokenVersion(t *testing.T) {
	now := time.Now()
	valid := func() *jwt.Token {
		return &jwt.Token{Valid: true, Method: jwt.SigningMethodHS256, Claims: &usecase.AccessClaims{Version: 2, RegisteredClaims: jwt.RegisteredClaims{Issuer: "reeleditor", Subject: "1", IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour))}}}
	}
	for _, tc := range []struct {
		name      string
		mutate    func(*jwt.Token)
		missing   bool
		err, want error
	}{{"valid", func(*jwt.Token) {}, false, nil, nil}, {"missing", func(*jwt.Token) {}, true, nil, model.ErrAuth}, {"invalid", func(v *jwt.Token) { v.Valid = false }, false, nil, model.ErrAuth}, {"wrong algorithm", func(v *jwt.Token) { v.Method = jwt.SigningMethodHS384 }, false, nil, model.ErrAuth}, {"wrong claims", func(v *jwt.Token) { v.Claims = jwt.MapClaims{} }, false, nil, model.ErrAuth}, {"nil claims", func(v *jwt.Token) { v.Claims = (*usecase.AccessClaims)(nil) }, false, nil, model.ErrAuth}, {"expired", func(v *jwt.Token) {
		v.Claims.(*usecase.AccessClaims).ExpiresAt = jwt.NewNumericDate(now.Add(-time.Hour))
	}, false, nil, model.ErrAuth}, {"missing exp", func(v *jwt.Token) { v.Claims.(*usecase.AccessClaims).ExpiresAt = nil }, false, nil, model.ErrAuth}, {"wrong issuer", func(v *jwt.Token) { v.Claims.(*usecase.AccessClaims).Issuer = "evil" }, false, nil, model.ErrAuth}, {"invalid ID", func(v *jwt.Token) { v.Claims.(*usecase.AccessClaims).Subject = "abc" }, false, nil, model.ErrAuth}, {"zero ID", func(v *jwt.Token) { v.Claims.(*usecase.AccessClaims).Subject = "0" }, false, nil, model.ErrAuth}, {"db failure", func(*jwt.Token) {}, false, model.ErrUnavailable, model.ErrUnavailable}, {"revoked", func(*jwt.Token) {}, false, model.ErrAuth, model.ErrAuth}} {
		t.Run(tc.name, func(t *testing.T) {
			token := valid()
			tc.mutate(token)
			c := echo.New().NewContext(httptest.NewRequest("GET", "/api/me", nil), httptest.NewRecorder())
			if !tc.missing {
				c.Set("user", token)
			}
			stub := &versionStub{err: tc.err}
			called := false
			err := NewTokenVersionMiddleware(stub).Check(func(c echo.Context) error {
				called = true
				if c.Get("session") != (model.Session{UserID: 1, Version: 2}) || c.Get("profile") != (model.UserResponse{ID: 1}) {
					t.Fatal("session not set")
				}
				return nil
			})(c)
			if !errors.Is(err, tc.want) || called != (tc.want == nil) {
				t.Fatalf("err=%v called=%v", err, called)
			}
			if tc.want == nil || tc.err != nil {
				if stub.calls != 1 || stub.got.UserID != 1 || stub.got.Version != 2 {
					t.Fatal("validation not called")
				}
			} else if stub.calls != 0 {
				t.Fatal("invalid token reached usecase")
			}
		})
	}
}
