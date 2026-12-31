package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"reeleditor/db"
	"reeleditor/model"
	"reeleditor/repository"

	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
)

const retireBody = `{"password":"test-only-123","confirm":true}`

type retirementClient struct {
	t                     *testing.T
	db                    *gorm.DB
	e                     *echo.Echo
	csrf, access, refresh string
}

// 既存のテスト専用DBの接続先チェックを通し、テストごとに別のスキーマを使用する。
func newRetirementClient(t *testing.T) *retirementClient {
	t.Helper()
	cfg := serverTestConfig(t)
	u, err := url.Parse(cfg.DatabaseURL)
	if err != nil {
		t.Fatal(err)
	}
	schema := u.Query().Get("search_path")
	if !strings.HasPrefix(schema, "coverage_server_") {
		t.Fatal("テスト用のスキーマがありません")
	}
	u.RawQuery = "sslmode=disable"
	admin, err := db.NewDB(u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(admin) })
	if err := admin.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := admin.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	conn, err := db.NewDB(cfg.DatabaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(conn) })
	if err := db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	e, _ := newAPI(conn, cfg)
	a := &retirementClient{t: t, db: conn, e: e}
	a.call("GET", "/api/csrf", "", 200)
	if a.csrf == "" {
		t.Fatal("CSRF Cookieがありません")
	}
	return a
}

func (a *retirementClient) call(method, path, body string, want int) *httptest.ResponseRecorder {
	a.t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:3000")
	if a.csrf != "" {
		req.AddCookie(&http.Cookie{Name: "_csrf", Value: a.csrf})
		req.Header.Set("X-CSRF-Token", a.csrf)
	}
	if a.access != "" {
		req.Header.Set("Authorization", "Bearer "+a.access)
	}
	if path == "/api/refresh" && a.refresh != "" {
		req.AddCookie(&http.Cookie{Name: "refresh_token", Value: a.refresh})
	}
	w := httptest.NewRecorder()
	a.e.ServeHTTP(w, req)
	if w.Code != want {
		a.t.Fatalf("%s %s = %d, want %d", method, path, w.Code, want)
	}
	for _, c := range w.Result().Cookies() {
		switch c.Name {
		case "_csrf":
			a.csrf = c.Value
		case "refresh_token":
			a.refresh = c.Value
		}
	}
	if want < 300 && (path == "/api/login" || path == "/api/signup" || path == "/api/refresh") {
		var out model.AuthResponse
		if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.AccessToken == "" || a.refresh == "" {
			a.t.Fatal("認証情報がありません")
		}
		a.access = out.AccessToken
	}
	return w
}

func (a *retirementClient) signup(email string) uint64 {
	a.t.Helper()
	w := a.call("POST", "/api/signup", fmt.Sprintf(`{"name":"テスト","email":%q,"password":"test-only-123"}`, email), 201)
	var out model.AuthResponse
	if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.User.ID == 0 {
		a.t.Fatal("利用者IDがありません")
	}
	return out.User.ID
}

func (a *retirementClient) transfer(method, link string, data []byte, want int) {
	a.t.Helper()
	u, err := url.Parse(link)
	if err != nil || u.Host != "localhost:3000" || !strings.HasPrefix(u.Path, "/__local-storage/") {
		a.t.Fatal("転送先が不正です")
	}
	r := httptest.NewRequest(method, u.RequestURI(), bytes.NewReader(data))
	r.Header.Set("Content-Type", "video/mp4")
	w := httptest.NewRecorder()
	a.e.ServeHTTP(w, r)
	if w.Code != want {
		a.t.Fatalf("動画の転送 = %d, want %d", w.Code, want)
	}
}

// 実際の予約・検査・保存APIを通す。プロジェクトIDと素材IDはレスポンスから取得する。
func (a *retirementClient) saveVideo() (string, string) {
	a.t.Helper()
	data, err := os.ReadFile("testdata/stage4-sample.mp4")
	if err != nil {
		a.t.Fatal(err)
	}
	w := a.call("POST", "/api/projects", `{"name":"テスト","create_key":"retire-project"}`, 201)
	var detail model.ProjectDetail
	if json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Project.ID == 0 {
		a.t.Fatal("プロジェクトを作成できません")
	}
	path := fmt.Sprintf("/api/projects/%d", detail.Project.ID)
	w = a.call("POST", path+"/sources", `{"request_key":"retire-video","original_name":"video.mp4"}`, 201)
	var r model.Reservation
	if json.Unmarshal(w.Body.Bytes(), &r) != nil || r.Upload == nil {
		a.t.Fatal("送信先がありません")
	}
	src := fmt.Sprintf("%s/sources/%d", path, r.Source.ID)
	a.transfer("PUT", r.Upload.URL, data, 200)
	a.call("POST", src+"/complete", "", 200)
	body := fmt.Sprintf(`{"version":"%d","clips":[{"source_id":"%d","start_us":0,"end_us":1000000,"crop_x":5000,"crop_y":5000}]}`, detail.Project.Version, r.Source.ID)
	a.call("PUT", path+"/edit", body, 200)
	w = a.call("POST", src+"/read-url", "", 200)
	var link model.Link
	if json.Unmarshal(w.Body.Bytes(), &link) != nil || link.URL == "" {
		a.t.Fatal("読込先がありません")
	}
	return path, link.URL
}

func TestRetire(t *testing.T) {
	a := newRetirementClient(t)
	other, keep := *a, *a
	const login = `{"email":"one@example.com","password":"test-only-123"}`
	id := a.signup("one@example.com")
	_, link := a.saveVideo()
	other.call("POST", "/api/login", login, 200)
	keep.signup("keep@example.com")
	keepPath, keepLink := keep.saveVideo()

	a.call("DELETE", "/api/me", `{"confirm":false,"password":"test-only-123"}`, 400)
	w := a.call("DELETE", "/api/me", `{"confirm":true,"password":"wrong"}`, 401)
	var app model.ErrorResponse
	if json.Unmarshal(w.Body.Bytes(), &app) != nil || app.Code != "PASSWORD_MISMATCH" {
		t.Fatal("パスワード不一致を区別できません")
	}
	a.call("GET", "/api/me", "", 200)
	a.transfer("GET", link, nil, 200)
	w = a.call("DELETE", "/api/me", retireBody, 202)
	var res struct {
		Status string `json:"status"`
	}
	if json.Unmarshal(w.Body.Bytes(), &res) != nil || res.Status != "deleting" || a.refresh != "" {
		t.Fatal("退会の応答またはCookieの削除が不正です")
	}
	a.call("GET", "/api/me", "", 401)
	other.call("GET", "/api/me", "", 401)
	other.call("POST", "/api/refresh", "", 401)
	a.transfer("GET", link, nil, 401)
	a.call("POST", "/api/login", login, 401)
	var u model.User
	if err := a.db.First(&u, id).Error; err != nil || u.Status != "deleting" || u.TokenVersion == 0 {
		t.Fatal("認証失効と削除待ちの記録")
	}
	repo := repository.NewUserRepository(a.db)
	if err := repo.MarkDeleting(t.Context(), id); !errors.Is(err, model.ErrAuth) {
		t.Fatal("退会の重複受付")
	}
	for range 2 {
		if err := repo.DeleteRetired(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	for _, table := range []string{"users", "refresh_tokens", "projects", "sources", "source_files", "clips"} {
		var count int64
		if err := a.db.Table(table).Count(&count).Error; err != nil {
			t.Fatal(err)
		}
		if count != 1 {
			t.Fatalf("%s = %d, 別利用者の1件だけが残る必要があります", table, count)
		}
	}
	keep.call("GET", keepPath, "", 200)
	keep.transfer("GET", keepLink, nil, 200)
	keep.call("POST", "/api/refresh", "", 200)
	a.call("POST", "/api/login", login, 401)
}

func TestRetireLimitAndCSRF(t *testing.T) {
	a := newRetirementClient(t)
	a.call("DELETE", "/api/me", retireBody, 401)
	b := *a
	a.signup("retire@example.com")
	missing := *a
	missing.csrf = ""
	missing.call("DELETE", "/api/me", retireBody, 403)
	a.call("DELETE", "/api/me", strings.Repeat(" ", 16385), 413)
	for range 5 {
		a.call("DELETE", "/api/me", `{"password":"wrong","confirm":true}`, 401)
	}
	w := a.call("DELETE", "/api/me", retireBody, 429)
	if w.Header().Get("Retry-After") == "" {
		t.Fatal("再試行時間がありません")
	}
	a.call("GET", "/api/me", "", 200)
	b.signup("independent@example.com")
	b.call("DELETE", "/api/me", retireBody, 202)
}

func TestRetireRollback(t *testing.T) {
	a := newRetirementClient(t)
	a.signup("rollback@example.com")
	if err := a.db.Exec("ALTER TABLE users ADD CONSTRAINT active_only CHECK (status = 'active')").Error; err != nil {
		t.Fatal(err)
	}
	a.call("DELETE", "/api/me", retireBody, 500)
	a.call("GET", "/api/me", "", 200)
	a.call("POST", "/api/refresh", "", 200)
}

func TestRetireCleanupOnStart(t *testing.T) {
	a := newRetirementClient(t)
	a.signup("cleanup@example.com")
	a.call("DELETE", "/api/me", retireBody, 202)
	_, clean := newAPI(a.db, serverTestConfig(t))
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	done := make(chan struct{})
	go func() { defer close(done); clean(ctx) }()
	defer func() { cancel(); <-done }()
	for {
		var n int64
		if err := a.db.Model(&model.User{}).Count(&n).Error; err != nil {
			t.Fatal(err)
		}
		if n == 0 {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatal("起動時に退会データが削除されませんでした")
		case <-time.After(10 * time.Millisecond):
		}
	}
}
