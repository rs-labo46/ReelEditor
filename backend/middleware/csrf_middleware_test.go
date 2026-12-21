package middleware

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"reeleditor/model"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestCSRFPolicy(t *testing.T) {
	valid := strings.Repeat("A", 43)
	origin := "http://localhost:3000"
	for _, tc := range []struct {
		name, method, path               string
		origins, sites, cookies, headers []string
		allowed                          bool
	}{
		{"read", "GET", "/api/config", nil, nil, nil, nil, true},
		{"head", "HEAD", "/api/config", nil, nil, nil, nil, true},
		{"preflight", "OPTIONS", "/api/config", nil, nil, nil, nil, true},
		{"trusted cross site", "POST", "/api/login", []string{origin}, []string{"cross-site"}, []string{valid}, []string{valid}, true},
		{"legacy client", "POST", "/api/login", nil, nil, []string{valid}, []string{valid}, true},
		{"wrong origin", "GET", "/api/config", []string{"https://evil.example"}, nil, nil, nil, false},
		{"cross-site missing origin", "POST", "/api/login", nil, []string{"cross-site"}, []string{valid}, []string{valid}, false},
		{"same-site missing origin", "POST", "/api/login", nil, []string{"same-site"}, []string{valid}, []string{valid}, false},
		{"duplicate origin", "GET", "/api/config", []string{origin, origin}, nil, nil, nil, false},
		{"duplicate site", "GET", "/api/config", nil, []string{"same-origin", "same-origin"}, nil, nil, false},
		{"missing cookie", "POST", "/api/login", nil, nil, nil, []string{valid}, false},
		{"duplicate cookie", "POST", "/api/login", nil, nil, []string{valid, valid}, []string{valid}, false},
		{"short cookie", "POST", "/api/login", nil, nil, []string{"A"}, []string{valid}, false},
		{"invalid cookie", "POST", "/api/login", nil, nil, []string{strings.Repeat("!", 43)}, []string{valid}, false},
		{"missing header", "POST", "/api/login", nil, nil, []string{valid}, nil, false},
		{"duplicate header", "POST", "/api/login", nil, nil, []string{valid}, []string{valid, valid}, false},
		{"short header", "POST", "/api/login", nil, nil, []string{valid}, []string{"A"}, false},
		{"mismatch", "POST", "/api/login", nil, nil, []string{valid}, []string{"B" + valid[1:]}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, tc.path, nil)
			for _, v := range tc.origins {
				r.Header.Add("Origin", v)
			}
			for _, v := range tc.sites {
				r.Header.Add("Sec-Fetch-Site", v)
			}
			for _, v := range tc.cookies {
				r.AddCookie(&http.Cookie{Name: "_csrf", Value: v})
			}
			for _, v := range tc.headers {
				r.Header.Add("X-CSRF-Token", v)
			}
			c := echo.New().NewContext(r, httptest.NewRecorder())
			called := false
			err := CSRF(origin, false)(func(echo.Context) error { called = true; return nil })(c)
			if called != tc.allowed || (tc.allowed && err != nil) || (!tc.allowed && !errors.Is(err, model.ErrCSRF)) {
				t.Fatalf("called=%v error=%v", called, err)
			}
		})
	}
	for _, production := range []bool{false, true} {
		for _, existing := range []bool{false, true} {
			r := httptest.NewRequest("GET", "/api/csrf", nil)
			if existing {
				r.AddCookie(&http.Cookie{Name: "_csrf", Value: valid})
			}
			w := httptest.NewRecorder()
			c := echo.New().NewContext(r, w)
			err := CSRF(origin, production)(func(echo.Context) error { return nil })(c)
			if err != nil {
				t.Fatal(err)
			}
			cs := w.Result().Cookies()
			if len(cs) != 1 {
				t.Fatal("cookie missing")
			}
			cookie := cs[0]
			want := http.SameSiteLaxMode
			if production {
				want = http.SameSiteNoneMode
			}
			if cookie.Name != "_csrf" || cookie.Path != "/" || cookie.MaxAge != 86400 || !cookie.HttpOnly || cookie.Secure != production || cookie.SameSite != want || len(cookie.Value) != 43 || cookie.Value != c.Get("csrf") || (existing && cookie.Value != valid) {
				t.Fatal("invalid CSRF cookie")
			}
		}
	}
}
