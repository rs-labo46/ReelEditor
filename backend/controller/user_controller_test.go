package controller

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reeleditor/model"
	"reeleditor/usecase"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
)

type controllerAuth struct {
	tokens usecase.AuthTokens
	err    error
	calls  int
}

func (s *controllerAuth) SignUp(context.Context, model.SignupInput) (usecase.AuthTokens, error) {
	s.calls++
	return s.tokens, s.err
}
func (s *controllerAuth) Login(context.Context, model.LoginInput) (usecase.AuthTokens, error) {
	s.calls++
	return s.tokens, s.err
}
func (s *controllerAuth) Refresh(context.Context, string) (usecase.AuthTokens, error) {
	s.calls++
	return s.tokens, s.err
}
func (s *controllerAuth) Logout(context.Context, model.Session) error { s.calls++; return s.err }
func (s *controllerAuth) ValidateTokenVersion(context.Context, model.Session) (model.UserResponse, error) {
	return s.tokens.User, s.err
}
func newContext(body, contentType string) (echo.Context, *httptest.ResponseRecorder) {
	e := echo.New()
	r := httptest.NewRequest(http.MethodPost, "/api/test", strings.NewReader(body))
	r.Header.Set("Content-Type", contentType)
	w := httptest.NewRecorder()
	return e.NewContext(r, w), w
}
func checkCookie(t *testing.T, w *httptest.ResponseRecorder, production, clear bool) {
	t.Helper()
	cs := w.Result().Cookies()
	if len(cs) != 1 {
		t.Fatalf("cookies=%v", cs)
	}
	c := cs[0]
	want := http.SameSiteLaxMode
	if production {
		want = http.SameSiteNoneMode
	}
	if c.Name != "refresh_token" || c.Path != "/api/refresh" || !c.HttpOnly || c.Secure != production || c.SameSite != want {
		t.Fatal("unsafe refresh cookie")
	}
	if clear {
		if c.MaxAge >= 0 || c.Value != "" {
			t.Fatal("cookie not cleared")
		}
	} else if c.Value != "test-refresh" || !c.Expires.After(time.Now()) {
		t.Fatal("invalid refresh cookie")
	}
}
func TestAuthController(t *testing.T) {
	for _, production := range []bool{false, true} {
		stub := &controllerAuth{tokens: usecase.AuthTokens{AccessToken: "test-access", RefreshToken: "test-refresh", RefreshTokenExpiresAt: time.Now().Add(time.Hour), User: model.UserResponse{ID: 1, Name: "test", Email: "test@example.com"}}}
		uc := NewUserController(stub, production)
		for _, tc := range []struct {
			name    string
			handler echo.HandlerFunc
			body    string
			status  int
		}{{"signup", uc.SignUp, `{"name":"test","email":"test@example.com","password":"Password123!"}`, 201}, {"login", uc.Login, `{"email":"test@example.com","password":"Password123!"}`, 200}} {
			t.Run(tc.name, func(t *testing.T) {
				c, w := newContext(tc.body, "application/json; charset=utf-8")
				stub.err = nil
				if err := tc.handler(c); err != nil || w.Code != tc.status {
					t.Fatalf("status %d err %v", w.Code, err)
				}
				checkCookie(t, w, production, false)
				var out model.AuthResponse
				if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.AccessToken != "test-access" || out.ExpiresIn != 900 || out.TokenType != "Bearer" || out.User.ID != 1 || strings.Contains(w.Body.String(), "test-refresh") || w.Header().Get("Cache-Control") != "no-store" {
					t.Fatal("invalid auth response")
				}
				stub.err = model.ErrUnavailable
				c, _ = newContext(tc.body, "application/json")
				if err := tc.handler(c); !errors.Is(err, stub.err) {
					t.Fatalf("error=%v", err)
				}
				stub.err = nil
				for _, bad := range []struct{ body, typ string }{{tc.body, "text/plain"}, {tc.body, ""}, {`{`, "application/json"}, {`{"unexpected":1}`, "application/json"}, {tc.body + ` {}`, "application/json"}} {
					before := stub.calls
					c, _ = newContext(bad.body, bad.typ)
					if err := tc.handler(c); !errors.Is(err, model.ErrInvalid) || stub.calls != before {
						t.Fatalf("bad body was accepted: %v", err)
					}
				}
			})
		}
		for _, tc := range []struct {
			name      string
			cookies   []string
			err, want error
			clear     bool
		}{{"valid", []string{"raw"}, nil, nil, false}, {"missing", nil, nil, model.ErrAuth, false}, {"empty", []string{""}, nil, model.ErrAuth, false}, {"duplicate", []string{"a", "b"}, nil, model.ErrAuth, false}, {"invalid", []string{"raw"}, model.ErrAuth, model.ErrAuth, true}, {"db failure", []string{"raw"}, model.ErrUnavailable, model.ErrUnavailable, false}} {
			t.Run(tc.name, func(t *testing.T) {
				c, w := newContext("", "")
				for _, raw := range tc.cookies {
					c.Request().AddCookie(&http.Cookie{Name: "refresh_token", Value: raw})
				}
				stub.err = tc.err
				if err := uc.Refresh(c); !errors.Is(err, tc.want) {
					t.Fatalf("err=%v", err)
				}
				if tc.want == nil || tc.clear {
					checkCookie(t, w, production, tc.clear)
				} else if len(w.Result().Cookies()) != 0 {
					t.Fatal("unexpected cookie mutation")
				}
			})
		}
		c, w := newContext("", "")
		stub.err = nil
		if err := uc.Logout(c); !errors.Is(err, model.ErrAuth) {
			t.Fatal(err)
		}
		c.Set("session", model.Session{UserID: 1})
		stub.err = model.ErrUnavailable
		if err := uc.Logout(c); !errors.Is(err, stub.err) {
			t.Fatal(err)
		}
		stub.err = nil
		if err := uc.Logout(c); err != nil || w.Code != 204 {
			t.Fatalf("logout: %v", err)
		}
		checkCookie(t, w, production, true)
		c, w = newContext("", "")
		if err := uc.Me(c); !errors.Is(err, model.ErrAuth) {
			t.Fatal(err)
		}
		c.Set("profile", model.UserResponse{})
		if err := uc.Me(c); !errors.Is(err, model.ErrAuth) {
			t.Fatal(err)
		}
		c.Set("profile", stub.tokens.User)
		if err := uc.Me(c); err != nil || w.Code != 200 || !strings.Contains(w.Body.String(), "test@example.com") {
			t.Fatal("profile")
		}
		c, w = newContext("", "")
		if err := uc.CsrfToken(c); !errors.Is(err, model.ErrUnavailable) {
			t.Fatal(err)
		}
		c.Set("csrf", "")
		if err := uc.CsrfToken(c); !errors.Is(err, model.ErrUnavailable) {
			t.Fatal(err)
		}
		c.Set("csrf", "test-csrf")
		if err := uc.CsrfToken(c); err != nil || w.Code != 200 || !strings.Contains(w.Body.String(), "test-csrf") {
			t.Fatal("csrf")
		}
	}
}
func TestErrorHandler(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{{model.ErrInvalid, 400, "INVALID_INPUT"}, {model.ErrAuth, 401, "AUTH_REQUIRED"}, {model.ErrLogin, 401, "AUTH_FAILED"}, {model.ErrCSRF, 403, "CSRF_INVALID"}, {model.ErrNotFound, 404, "NOT_FOUND"}, {model.ErrEmailUsed, 409, "EMAIL_USED"}, {model.ErrLimited, 429, "RATE_LIMITED"}, {model.ErrUnavailable, 503, "UNAVAILABLE"}, {echo.NewHTTPError(404), 404, "NOT_FOUND"}, {echo.NewHTTPError(413), 413, "INVALID_INPUT"}, {errors.New("SECRET_INTERNAL_SQL"), 500, "UNAVAILABLE"}, {echo.NewHTTPError(500), 500, "UNAVAILABLE"}} {
		c, w := newContext("", "")
		c.Response().Header().Set("X-Request-ID", "request-1")
		ErrorHandler(tc.err, c)
		var out model.ErrorResponse
		if w.Code != tc.status || json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Code != tc.code || out.RequestID != "request-1" || strings.Contains(w.Body.String(), "SECRET_INTERNAL_SQL") {
			t.Fatalf("unexpected error: %d %s", w.Code, w.Body.String())
		}
		body := w.Body.String()
		ErrorHandler(model.ErrInvalid, c)
		if w.Body.String() != body {
			t.Fatal("committed response modified")
		}
	}
}

func (s *controllerAuth) Retire(context.Context, model.Session, model.RetireInput) error {
	s.calls++
	return s.err
}

func TestRetireCookie(t *testing.T) {
	for _, production := range []bool{true, false} {
		stub := &controllerAuth{}
		uc := NewUserController(stub, production)
		bad, _ := newContext(`{"password":"testing","confirm":true,"id":"2"}`, "application/json")
		if err := uc.Retire(bad); !errors.Is(err, model.ErrInvalid) || stub.calls != 0 {
			t.Fatal("退会対象を入力から指定できません")
		}
		c, w := newContext(`{"password":"testing","confirm":true}`, "application/json")
		if err := uc.Retire(c); err != nil || w.Code != http.StatusAccepted || stub.calls != 1 {
			t.Fatalf("退会受付 = %d, %v", w.Code, err)
		}
		checkCookie(t, w, production, true)
		stub.err = model.ErrPassword
		c, w = newContext(`{"password":"wrong","confirm":true}`, "application/json")
		if err := uc.Retire(c); !errors.Is(err, model.ErrPassword) || len(w.Result().Cookies()) != 0 {
			t.Fatal("失敗時にCookieを変更しました")
		}
	}
}
