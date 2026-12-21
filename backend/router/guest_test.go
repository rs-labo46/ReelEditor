package router

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/golang-jwt/jwt/v5"
)

// 認証済みでもプロジェクト・素材のAPIを公開しない。
func TestGuestRoutes(t *testing.T) {
	key := []byte(strings.Repeat("k", 32))
	e := testRouter(key)
	// Echoの未登録ルート用Middlewareの挙動に依存せず、API登録自体も検証する。
	for _, route := range e.Routes() {
		if strings.HasPrefix(route.Path, "/api/projects") {
			t.Fatalf("project route must not be registered: %s %s", route.Method, route.Path)
		}
	}
	csrfResponse := httptest.NewRecorder()
	e.ServeHTTP(csrfResponse, httptest.NewRequest(http.MethodGet, "/api/csrf", nil))
	var csrf struct {
		Token string `json:"csrf_token"`
	}
	if csrfResponse.Code != http.StatusOK || json.Unmarshal(csrfResponse.Body.Bytes(), &csrf) != nil || len(csrf.Token) != 43 {
		t.Fatalf("unexpected csrf response: %d", csrfResponse.Code)
	}
	var cookie *http.Cookie
	for _, c := range csrfResponse.Result().Cookies() {
		if c.Name == "_csrf" {
			cookie = c
		}
	}
	if cookie == nil || cookie.Value != csrf.Token || !cookie.HttpOnly {
		t.Fatal("missing or invalid CSRF cookie")
	}

	// 有効なJWTを用意し、ゲストと認証済みの両方で確認する。
	now := time.Now()
	claims := usecase.AccessClaims{Version: 2, RegisteredClaims: jwt.RegisteredClaims{
		Issuer: "reeleditor", Subject: "1", ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)), IssuedAt: jwt.NewNumericDate(now),
	}}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		method, path string
	}{
		{http.MethodGet, "/api/projects"},
		{http.MethodPost, "/api/projects"},
		{http.MethodGet, "/api/projects/1"},
		{http.MethodPatch, "/api/projects/1"},
		{http.MethodDelete, "/api/projects/1"},
		{http.MethodPost, "/api/projects/1/sources"},
		{http.MethodGet, "/api/projects/1/sources/1"},
		{http.MethodPost, "/api/projects/1/sources/1/complete"},
		{http.MethodPost, "/api/projects/1/sources/1/read-url"},
		{http.MethodDelete, "/api/projects/1/sources/1"},
		{http.MethodPut, "/api/projects/1/edit"},
	} {
		for _, auth := range []bool{false, true} {
			name := "guest"
			if auth {
				name = "authenticated"
			}
			t.Run(name+"/"+tc.method+tc.path, func(t *testing.T) {
				r := httptest.NewRequest(tc.method, tc.path, nil)
				r.AddCookie(cookie)
				r.Header.Set("X-CSRF-Token", csrf.Token)
				if auth {
					r.Header.Set("Authorization", "Bearer "+token)
				}
				w := httptest.NewRecorder()
				e.ServeHTTP(w, r)
				var got model.ErrorResponse
				if json.Unmarshal(w.Body.Bytes(), &got) != nil {
					t.Fatalf("expected JSON error: %d %s", w.Code, w.Body.String())
				}
				// Echoの未登録ルートに認証Middlewareが適用される場合、
				// ゲストは404の前に401となる。認証済みでは404を必須とする。
				if !auth && w.Code == http.StatusUnauthorized && got.Code == "AUTH_REQUIRED" {
					return
				}
				if w.Code != http.StatusNotFound || got.Code != "NOT_FOUND" {
					t.Fatalf("expected unpublished route (404 NOT_FOUND): %d %s", w.Code, w.Body.String())
				}
			})
		}
	}
}

func TestGuestMe(t *testing.T) {
	e := testRouter([]byte(strings.Repeat("k", 32)))
	w := httptest.NewRecorder()
	e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/me", nil))
	var got model.ErrorResponse
	if w.Code != http.StatusUnauthorized || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Code != "AUTH_REQUIRED" {
		t.Fatalf("expected 401 AUTH_REQUIRED: %d %s", w.Code, w.Body.String())
	}
}
