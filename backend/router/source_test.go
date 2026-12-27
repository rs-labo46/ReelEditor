package router

import (
	"context"
	"encoding/json"
	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
	"net/http"
	"net/http/httptest"
	"reeleditor/controller"
	"reeleditor/middleware"
	"reeleditor/model"
	"reeleditor/usecase"
	"strings"
	"testing"
	"time"
)

type sourceRouteSpy struct {
	calls int
	sess  model.Session
}

func (s *sourceRouteSpy) hit(c echo.Context) error {
	s.calls++
	s.sess, _ = c.Get("session").(model.Session)
	return c.NoContent(200)
}
func (s *sourceRouteSpy) Reserve(c echo.Context) error      { return s.hit(c) }
func (s *sourceRouteSpy) GetSource(c echo.Context) error    { return s.hit(c) }
func (s *sourceRouteSpy) Complete(c echo.Context) error     { return s.hit(c) }
func (s *sourceRouteSpy) ReadURL(c echo.Context) error      { return s.hit(c) }
func (s *sourceRouteSpy) SaveEdit(c echo.Context) error     { return s.hit(c) }
func (s *sourceRouteSpy) DeleteSource(c echo.Context) error { return s.hit(c) }
func (s *sourceRouteSpy) Upload(c echo.Context) error       { return s.hit(c) }
func (s *sourceRouteSpy) Read(c echo.Context) error         { return s.hit(c) }

type stage4Limiter struct {
	allowAll
	action string
}

func (l stage4Limiter) Allow(_ context.Context, action, _ string, _ int, _ time.Duration) (int, error) {
	if l.action == action {
		return 45, model.ErrLimited
	}
	return 0, nil
}
func TestSourceRoutes(t *testing.T) {
	key := []byte(strings.Repeat("k", 32))
	auth := authStub{}
	now := time.Now()
	token := func(v uint64) string {
		claims := usecase.AccessClaims{Version: v, RegisteredClaims: jwt.RegisteredClaims{Issuer: "reeleditor", Subject: "1", IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute))}}
		s, e := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
		if e != nil {
			t.Fatal(e)
		}
		return s
	}
	valid, stale := token(2), token(1)
	for _, tc := range []struct {
		name, method, path, token, limit string
		csrf, large                      bool
		status, calls                    int
		code                             string
	}{
		{"reserve", "POST", "/api/projects/1/sources", valid, "", true, false, 200, 1, ""}, {"get", "GET", "/api/projects/1/sources/1", valid, "", false, false, 200, 1, ""}, {"complete", "POST", "/api/projects/1/sources/1/complete", valid, "", true, false, 200, 1, ""}, {"read url", "POST", "/api/projects/1/sources/1/read-url", valid, "", true, false, 200, 1, ""}, {"save", "PUT", "/api/projects/1/edit", valid, "", true, false, 200, 1, ""}, {"delete", "DELETE", "/api/projects/1/sources/1", valid, "", true, false, 200, 1, ""},
		{"anonymous reserve", "POST", "/api/projects/1/sources", "", "", true, false, 401, 0, "AUTH_REQUIRED"}, {"anonymous get", "GET", "/api/projects/1/sources/1", "", "", false, false, 401, 0, "AUTH_REQUIRED"}, {"anonymous complete", "POST", "/api/projects/1/sources/1/complete", "", "", true, false, 401, 0, "AUTH_REQUIRED"}, {"anonymous read url", "POST", "/api/projects/1/sources/1/read-url", "", "", true, false, 401, 0, "AUTH_REQUIRED"}, {"anonymous save", "PUT", "/api/projects/1/edit", "", "", true, false, 401, 0, "AUTH_REQUIRED"}, {"anonymous delete", "DELETE", "/api/projects/1/sources/1", "", "", true, false, 401, 0, "AUTH_REQUIRED"},
		{"csrf reserve", "POST", "/api/projects/1/sources", valid, "", false, false, 403, 0, "CSRF_INVALID"}, {"csrf complete", "POST", "/api/projects/1/sources/1/complete", valid, "", false, false, 403, 0, "CSRF_INVALID"}, {"csrf read url", "POST", "/api/projects/1/sources/1/read-url", valid, "", false, false, 403, 0, "CSRF_INVALID"}, {"csrf save", "PUT", "/api/projects/1/edit", valid, "", false, false, 403, 0, "CSRF_INVALID"}, {"csrf delete", "DELETE", "/api/projects/1/sources/1", valid, "", false, false, 403, 0, "CSRF_INVALID"}, {"stale token", "PUT", "/api/projects/1/edit", stale, "", true, false, 401, 0, "AUTH_REQUIRED"}, {"oversize", "PUT", "/api/projects/1/edit", valid, "", true, true, 413, 0, "INVALID_INPUT"},
		{"reserve rate", "POST", "/api/projects/1/sources", valid, "reserve", true, false, 429, 0, "RATE_LIMITED"}, {"probe rate", "POST", "/api/projects/1/sources/1/complete", valid, "probe", true, false, 429, 0, "RATE_LIMITED"}, {"transfer rate", "PUT", "/__local-storage/1", "", "transfer", false, false, 429, 0, "RATE_LIMITED"}, {"transfer upload no jwt", "PUT", "/__local-storage/1", "", "", false, false, 200, 1, ""}, {"transfer read no jwt", "GET", "/__local-storage/1", "", "", false, false, 200, 1, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &sourceRouteSpy{}
			e := NewRouter(controller.NewUserController(auth, false), controller.NewConfigController(model.ConfigResponse{Stage: 4}), middleware.NewRateLimitMiddleware(stage4Limiter{action: tc.limit}), middleware.NewTokenVersionMiddleware(auth), key, "http://localhost:3000", false, SourceRoutes(s))
			w := httptest.NewRecorder()
			e.ServeHTTP(w, httptest.NewRequest("GET", "/api/csrf", nil))
			var cookie *http.Cookie
			for _, c := range w.Result().Cookies() {
				if c.Name == "_csrf" {
					cookie = c
				}
			}
			if cookie == nil {
				t.Fatal("csrf missing")
			}
			body := "{}"
			if tc.large {
				body = strings.Repeat("x", 16385)
			}
			r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(body))
			r.Header.Set("Content-Type", "application/json")
			if tc.csrf {
				r.AddCookie(cookie)
				r.Header.Set("X-CSRF-Token", cookie.Value)
			}
			if tc.token != "" {
				r.Header.Set("Authorization", "Bearer "+tc.token)
			}
			w = httptest.NewRecorder()
			e.ServeHTTP(w, r)
			if w.Code != tc.status || s.calls != tc.calls {
				t.Fatalf("status=%d calls=%d body=%s", w.Code, s.calls, w.Body.String())
			}
			if tc.code != "" {
				var out model.ErrorResponse
				if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Code != tc.code {
					t.Fatal(w.Body.String())
				}
			}
			if tc.limit != "" && w.Header().Get("Retry-After") != "45" {
				t.Fatal("retry-after missing")
			}
			if tc.calls == 1 && strings.HasPrefix(tc.path, "/api/") && s.sess != (model.Session{UserID: 1, Version: 2}) {
				t.Fatal("session missing")
			}
		})
	}
}
