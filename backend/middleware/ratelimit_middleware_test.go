package middleware

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reeleditor/model"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
)

type rateSpy struct {
	actions, keys []string
	failAt        int
	err           error
}

func (s *rateSpy) Allow(_ context.Context, action, key string, _ int, _ time.Duration) (int, error) {
	s.actions = append(s.actions, action)
	s.keys = append(s.keys, key)
	if len(s.actions) == s.failAt {
		return 12, s.err
	}
	return 0, nil
}

type errorReader struct{ err error }

func (r errorReader) Read([]byte) (int, error) { return 0, r.err }
func TestAuthLimiter(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		failAt     int
		err        error
		calls      int
		want       error
	}{{"allowed", `{"email":" TEST@example.com "}`, 0, nil, 2, nil}, {"invalid", `{`, 0, nil, 1, model.ErrInvalid}, {"ip limit", `{`, 1, model.ErrLimited, 1, model.ErrLimited}, {"email limit", `{"email":"test@example.com"}`, 2, model.ErrLimited, 2, model.ErrLimited}, {"db error", `{`, 1, model.ErrUnavailable, 1, model.ErrUnavailable}} {
		t.Run(tc.name, func(t *testing.T) {
			spy := &rateSpy{failAt: tc.failAt, err: tc.err}
			r := httptest.NewRequest("POST", "/api/login", strings.NewReader(tc.body))
			w := httptest.NewRecorder()
			c := echo.New().NewContext(r, w)
			called := false
			err := NewRateLimitMiddleware(spy).LoginLimiter(3, time.Minute)(func(c echo.Context) error {
				called = true
				b, e := io.ReadAll(c.Request().Body)
				if e != nil || string(b) != tc.body {
					t.Fatal("body not restored")
				}
				return nil
			})(c)
			if !errors.Is(err, tc.want) || called != (tc.want == nil) || len(spy.actions) != tc.calls || spy.actions[0] != "login" {
				t.Fatalf("err %v actions %v", err, spy.actions)
			}
			if tc.calls == 2 && (spy.actions[1] != "login-email" || spy.keys[1] != "test@example.com") {
				t.Fatal("email key")
			}
			if tc.failAt > 0 && w.Header().Get("Retry-After") != "12" {
				t.Fatal("retry header")
			}
		})
	}
}
func TestExtractEmail(t *testing.T) {
	for _, tc := range []struct {
		name   string
		body   io.ReadCloser
		want   error
		status int
	}{{"nil", nil, model.ErrInvalid, 0}, {"read error", io.NopCloser(errorReader{errors.New("read")}), model.ErrInvalid, 0}, {"body limit error", io.NopCloser(errorReader{echo.NewHTTPError(413)}), nil, 413}, {"large", io.NopCloser(strings.NewReader(strings.Repeat("x", maxAuthBodySize+1))), nil, 413}, {"empty email", io.NopCloser(strings.NewReader(`{"email":" "}`)), model.ErrInvalid, 0}, {"long email", io.NopCloser(strings.NewReader(`{"email":"` + strings.Repeat("a", 255) + `"}`)), model.ErrInvalid, 0}} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/", nil)
			r.Body = tc.body
			c := echo.New().NewContext(r, httptest.NewRecorder())
			_, err := extractEmailFromJSONBody(c)
			if tc.status != 0 {
				var he *echo.HTTPError
				if !errors.As(err, &he) || he.Code != tc.status {
					t.Fatalf("err=%v", err)
				}
			} else if !errors.Is(err, tc.want) {
				t.Fatalf("err=%v", err)
			}
		})
	}
}

func TestRetirementUserLimiter(t *testing.T) {
	spy := &rateSpy{}
	mw := NewRateLimitMiddleware(spy)
	calls := 0
	limit := mw.UserLimiter("retire-user", 5, 15*time.Minute)(func(echo.Context) error {
		calls++
		return nil
	})
	c := echo.New().NewContext(httptest.NewRequest(http.MethodDelete, "/api/me", nil), httptest.NewRecorder())
	if err := limit(c); !errors.Is(err, model.ErrAuth) || len(spy.keys) != 0 || calls != 0 {
		t.Fatal("認証情報なしで退会処理を呼び出しました")
	}
	c.Set("session", model.Session{UserID: 42})
	if err := limit(c); err != nil || len(spy.keys) != 1 || spy.keys[0] != "42" || spy.actions[0] != "retire-user" || calls != 1 {
		t.Fatal("認証済みの利用者IDによる回数制限が機能していません")
	}
	spy.failAt, spy.err = 2, model.ErrLimited
	c.Request().RemoteAddr = "192.0.2.30:5000"
	if err := limit(c); !errors.Is(err, model.ErrLimited) || calls != 1 || len(spy.keys) != 2 || spy.keys[1] != "42" || c.Response().Header().Get("Retry-After") != "12" {
		t.Fatal("接続元の変更後も同じ利用者の試行回数を制限する必要があります")
	}
}
