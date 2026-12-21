package router

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"reeleditor/controller"
	"reeleditor/middleware"
	"reeleditor/model"
	"reeleditor/usecase"
	"reeleditor/validator"

	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
)

// DBに接続せず、Routerの認証・容量制限・接続だけを確認する。
type allowAll struct{}

func (allowAll) Allow(context.Context, string, string, int, time.Duration) (int, error) {
	return 0, nil
}

type authStub struct {
	usecase.IUserUsecase
}

func (authStub) ValidateTokenVersion(_ context.Context, s model.Session) (model.UserResponse, error) {
	if s.UserID != 1 || s.Version != 2 {
		return model.UserResponse{}, model.ErrAuth
	}
	return model.UserResponse{ID: 1, Name: "test", Email: "test@example.com"}, nil
}

func (authStub) Login(
	ctx context.Context,
	in model.LoginInput,
) (usecase.AuthTokens, error) {
	return usecase.AuthTokens{}, model.ErrLogin
}

func testRouter(key []byte) *echo.Echo {
	uu := authStub{}
	uc := controller.NewUserController(uu, false)
	cc := controller.NewConfigController(model.ConfigResponse{Stage: 2, MinPassword: validator.MinPassword})
	return NewRouter(uc, cc, middleware.NewRateLimitMiddleware(allowAll{}),
		middleware.NewTokenVersionMiddleware(uu), key, "http://localhost:3000", false)
}

func TestConfigRoute(t *testing.T) {
	e := testRouter([]byte(strings.Repeat("k", 32)))
	w := httptest.NewRecorder()
	e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/config", nil))
	var got model.ConfigResponse
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil ||
		got.Stage != 2 || got.MinPassword != validator.MinPassword || got.StorageOrigin != "" || got.Saves || got.Reads {
		t.Fatalf("unexpected config: %d %s", w.Code, w.Body.String())
	}
}

func TestProtectedMe(t *testing.T) {
	key := []byte(strings.Repeat("k", 32))
	e := testRouter(key)
	now := time.Now()
	for _, tc := range []struct {
		name, issuer    string
		expires, issued *jwt.NumericDate
		status          int
	}{
		{"valid", "reeleditor", jwt.NewNumericDate(now.Add(time.Minute)), jwt.NewNumericDate(now), 200},
		{"wrong issuer", "other", jwt.NewNumericDate(now.Add(time.Minute)), jwt.NewNumericDate(now), 401},
		{"missing exp", "reeleditor", nil, jwt.NewNumericDate(now), 401},
		{"missing iat", "reeleditor", jwt.NewNumericDate(now.Add(time.Minute)), nil, 401},
		{"future iat", "reeleditor", jwt.NewNumericDate(now.Add(time.Hour)), jwt.NewNumericDate(now.Add(time.Minute)), 401},
		{"expired", "reeleditor", jwt.NewNumericDate(now.Add(-time.Minute)), jwt.NewNumericDate(now.Add(-time.Hour)), 401},
	} {
		t.Run(tc.name, func(t *testing.T) {
			claims := usecase.AccessClaims{Version: 2, RegisteredClaims: jwt.RegisteredClaims{
				Issuer: tc.issuer, Subject: "1", ExpiresAt: tc.expires, IssuedAt: tc.issued,
			}}
			token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			e.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("got %d, want %d: %s", w.Code, tc.status, w.Body.String())
			}
		})
	}
}

func TestSignupBodyLimit(t *testing.T) {
	e := testRouter([]byte(strings.Repeat("k", 32)))
	for _, unknownLength := range []bool{false, true} {
		r := httptest.NewRequest(http.MethodPost, "/api/signup", strings.NewReader(strings.Repeat("x", 16*1024+1)))
		if unknownLength {
			r.ContentLength = -1
		}
		r.Header.Set("Content-Type", "application/json")
		csrf := strings.Repeat("A", 43)
		r.AddCookie(&http.Cookie{Name: "_csrf", Value: csrf})
		r.Header.Set("X-CSRF-Token", csrf)
		w := httptest.NewRecorder()
		e.ServeHTTP(w, r)
		if w.Code != http.StatusRequestEntityTooLarge {
			t.Fatalf("unknown length=%v: got %d, want 413: %s", unknownLength, w.Code, w.Body.String())
		}
	}
}

func TestLoginBodyLimitBoundary(t *testing.T) {
	e := testRouter([]byte(strings.Repeat("k", 32)))

	tests := []struct {
		name   string
		size   int
		status int
	}{
		{"16000 bytes", 16000, http.StatusUnauthorized},
		{"16001 bytes", 16001, http.StatusUnauthorized},
		{"16383 bytes", 16383, http.StatusUnauthorized},
		{"16384 bytes", 16384, http.StatusUnauthorized},
		{"16385 bytes", 16385, http.StatusRequestEntityTooLarge},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			body := `{"email":"test@example.com","password":"TestPassword123!"}`

			body += strings.Repeat(" ", tc.size-len(body))

			r := httptest.NewRequest(
				http.MethodPost,
				"/api/login",
				strings.NewReader(body),
			)

			r.Header.Set("Content-Type", "application/json")

			csrf := strings.Repeat("A", 43)

			r.AddCookie(&http.Cookie{
				Name:  "_csrf",
				Value: csrf,
			})

			r.Header.Set("X-CSRF-Token", csrf)

			w := httptest.NewRecorder()

			e.ServeHTTP(w, r)

			if w.Code != tc.status {
				t.Fatalf(
					"size=%d: got %d, want %d: %s",
					tc.size,
					w.Code,
					tc.status,
					w.Body.String(),
				)
			}
		})
	}
}

// CSRFで拒否されるリクエストもAPI全体のIP制限を通過する。
type rateRecorder struct {
	actions []string
	limited bool
}

func (r *rateRecorder) Allow(_ context.Context, action, _ string, _ int, _ time.Duration) (int, error) {
	r.actions = append(r.actions, action)
	if r.limited {
		return 30, model.ErrLimited
	}
	return 0, nil
}

func TestRateLimitBeforeCSRF(t *testing.T) {
	for _, tc := range []struct {
		name    string
		limited bool
		status  int
	}{
		{"missing csrf", false, http.StatusForbidden},
		{"rate limited", true, http.StatusTooManyRequests},
	} {
		t.Run(tc.name, func(t *testing.T) {
			uu := authStub{}
			rl := &rateRecorder{limited: tc.limited}
			e := NewRouter(
				controller.NewUserController(uu, false),
				controller.NewConfigController(model.ConfigResponse{Stage: 2, MinPassword: validator.MinPassword}),
				middleware.NewRateLimitMiddleware(rl),
				middleware.NewTokenVersionMiddleware(uu),
				[]byte(strings.Repeat("k", 32)),
				"http://localhost:3000", false,
			)
			r := httptest.NewRequest(http.MethodPost, "/api/login", nil)
			w := httptest.NewRecorder()
			e.ServeHTTP(w, r)
			if w.Code != tc.status {
				t.Fatalf("got %d, want %d: %s", w.Code, tc.status, w.Body.String())
			}
			if len(rl.actions) != 1 || rl.actions[0] != "api" {
				t.Fatalf("unexpected rate limit actions: %v", rl.actions)
			}
			if tc.limited && w.Header().Get("Retry-After") != "30" {
				t.Fatalf("missing Retry-After: %q", w.Header().Get("Retry-After"))
			}
		})
	}
}
