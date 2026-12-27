package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"

	"reeleditor/config"
	"reeleditor/db"
	"reeleditor/model"
)

// 本番と同じnewAPIを使う。テスト専用DBのランダムなスキーマ以外は変更しない。
func TestProjectAPIIntegration(t *testing.T) {
	raw := os.Getenv("REELEDITOR_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("set REELEDITOR_TEST_DATABASE_URL for isolated PostgreSQL integration tests")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() != "127.0.0.1" || u.Port() != "55432" || u.Path != "/reeleditor_coverage" || u.User == nil || u.User.Username() != "reeltest" {
		t.Fatal("only the isolated local coverage database is allowed")
	}
	u = &url.URL{Scheme: "postgres", Host: "127.0.0.1:55432", Path: "/reeleditor_coverage", User: u.User, RawQuery: "sslmode=disable"}
	base, err := db.NewDB(u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(base) })
	var bytes [12]byte
	if _, err = rand.Read(bytes[:]); err != nil {
		t.Fatal(err)
	}
	schema := "coverage_project_api_" + hex.EncodeToString(bytes[:])
	if err = base.Exec("CREATE SCHEMA " + schema).Error; err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := base.Exec("DROP SCHEMA " + schema + " CASCADE").Error; err != nil {
			t.Error(err)
		}
	})
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	conn, err := db.NewDB(u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.CloseDB(conn) })
	if err = db.Migrate(conn); err != nil {
		t.Fatal(err)
	}
	e, _ := newAPI(conn, config.Config{Origin: "http://localhost:3000", JWTKey: []byte(strings.Repeat("j", 32)), RefreshKey: []byte(strings.Repeat("r", 32)), RateKey: []byte(strings.Repeat("k", 32))})
	var cookie *http.Cookie
	request := func(method, path, body, token string, csrf bool, want int, code string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if csrf {
			if cookie == nil {
				t.Fatal("csrf setup missing")
			}
			r.AddCookie(cookie)
			r.Header.Set("X-CSRF-Token", cookie.Value)
		}
		w := httptest.NewRecorder()
		e.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: status=%d want=%d body=%s", method, path, w.Code, want, w.Body.String())
		}
		if code != "" {
			var out model.ErrorResponse
			if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Code != code {
				t.Fatalf("%s %s: expected %s got %s", method, path, code, w.Body.String())
			}
		}
		return w
	}
	w := request("GET", "/api/config", "", "", false, 200, "")
	var cfg model.ConfigResponse
	if json.Unmarshal(w.Body.Bytes(), &cfg) != nil || cfg.Stage != 4 || !cfg.Saves || !cfg.Reads || cfg.StorageOrigin != "http://localhost:3000" {
		t.Fatal("wrong stage configuration")
	}
	w = request("GET", "/api/csrf", "", "", false, 200, "")
	for _, c := range w.Result().Cookies() {
		if c.Name == "_csrf" {
			cookie = c
		}
	}
	if cookie == nil {
		t.Fatal("csrf cookie missing")
	}
	signup := func(email string) string {
		t.Helper()
		w := request("POST", "/api/signup", fmt.Sprintf(`{"name":"Tester","email":%q,"password":"Password123!"}`, email), "", true, 201, "")
		var out model.AuthResponse
		if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.AccessToken == "" {
			t.Fatal("missing access token")
		}
		return out.AccessToken
	}
	owner := signup("owner@example.test")
	other := signup("other@example.test")
	list := func(token string, want int) {
		t.Helper()
		w := request("GET", "/api/projects", "", token, false, 200, "")
		var out model.ProjectList
		if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Projects == nil || len(out.Projects) != want || out.UsedSlots != want || out.Limit != 2 {
			t.Fatalf("bad list: %s", w.Body.String())
		}
	}
	readProject := func(w *httptest.ResponseRecorder) model.Project {
		t.Helper()
		var out model.ProjectDetail
		if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Project.ID == 0 || out.Project.Version == 0 {
			t.Fatalf("bad project: %s", w.Body.String())
		}
		return out.Project
	}
	list(owner, 0)
	request("GET", "/api/projects", "", "", false, 401, "AUTH_REQUIRED")
	request("POST", "/api/projects", `{}`, owner, false, 403, "CSRF_INVALID")
	firstBody := `{"name":"First","create_key":"request-1"}`
	first := readProject(request("POST", "/api/projects", firstBody, owner, true, 201, ""))
	if first.Name != "First" || first.Version != 1 {
		t.Fatal("bad creation")
	}
	path := fmt.Sprintf("/api/projects/%d", first.ID)
	replay := readProject(request("POST", "/api/projects", firstBody, owner, true, 200, ""))
	if replay.ID != first.ID {
		t.Fatal("duplicate created")
	}
	request("POST", "/api/projects", `{"name":"Different","create_key":"request-1"}`, owner, true, 409, "IDEMPOTENCY_CONFLICT")
	list(other, 0)
	request("GET", path, "", other, false, 404, "NOT_FOUND")
	request("PATCH", path, `{"name":"stolen","version":"1"}`, other, true, 404, "NOT_FOUND")
	request("DELETE", path, `{"version":"1"}`, other, true, 404, "NOT_FOUND")
	w = request("GET", path, "", owner, false, 200, "")
	got := readProject(w)
	var detail model.ProjectDetail
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.Sources == nil || len(detail.Sources) != 0 || detail.Clips == nil || len(detail.Clips) != 0 {
		t.Fatalf("bad empty sources/clips: %s", w.Body.String())
	}
	if got.ID != first.ID || got.Name != "First" {
		t.Fatal("wrong detail")
	}
	renamed := readProject(request("PATCH", path, `{"name":"Renamed","version":"1"}`, owner, true, 200, ""))
	if renamed.Version != 2 || renamed.Name != "Renamed" {
		t.Fatal("wrong rename")
	}
	request("PATCH", path, `{"name":"Stale","version":"1"}`, owner, true, 409, "VERSION_CONFLICT")
	request("DELETE", path, `{"version":"1"}`, owner, true, 409, "VERSION_CONFLICT")
	request("POST", "/api/projects", `{"name":"Second","create_key":"request-2"}`, owner, true, 201, "")
	request("POST", "/api/projects", `{"name":"Third","create_key":"request-3"}`, owner, true, 409, "PROJECT_LIMIT")
	list(owner, 2)
	// 実DBの素材数を設定し、空でないプロジェクトが消えないことを確認する。
	if err := conn.Model(&model.Project{}).Where("id = ?", first.ID).Update("source_count", 1).Error; err != nil {
		t.Fatal(err)
	}
	request("DELETE", path, `{"version":"2"}`, owner, true, 409, "PROJECT_NOT_EMPTY")
	list(owner, 2)
	if err := conn.Model(&model.Project{}).Where("id = ?", first.ID).Update("source_count", 0).Error; err != nil {
		t.Fatal(err)
	}
	w = request("DELETE", path, `{"version":"2"}`, owner, true, 204, "")
	if w.Body.Len() != 0 {
		t.Fatal("delete response must be empty")
	}
	request("GET", path, "", owner, false, 404, "NOT_FOUND")
	request("POST", "/api/projects", firstBody, owner, true, 409, "IDEMPOTENCY_CONFLICT")
	list(owner, 1)
	request("POST", "/api/projects", `{"name":"Third","create_key":"request-3"}`, owner, true, 201, "")
	list(owner, 2)
	request("POST", "/api/logout", "", owner, true, 204, "")
	request("GET", "/api/projects", "", owner, false, 401, "AUTH_REQUIRED")
	list(other, 0)
}
