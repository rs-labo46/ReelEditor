package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"reeleditor/config"
	"reeleditor/db"
	"reeleditor/model"
)

// 本番と同じnewAPIを使う。テスト専用DBのランダムなスキーマ以外は変更しない。
func TestSourceAPIIntegration(t *testing.T) {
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
	var schemaID [12]byte
	if _, err = rand.Read(schemaID[:]); err != nil {
		t.Fatal(err)
	}
	schema := "coverage_source_api_" + hex.EncodeToString(schemaID[:])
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
	if json.Unmarshal(w.Body.Bytes(), &cfg) != nil || cfg.Stage != 6 || !cfg.Saves || !cfg.Reads || cfg.StorageOrigin != "http://localhost:3000" {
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
	data, err := os.ReadFile("testdata/stage4-sample.mp4")
	if err != nil {
		t.Fatal(err)
	}
	var detail model.ProjectDetail
	w = request("POST", "/api/projects", `{"name":"Media test","create_key":"project-media"}`, owner, true, 201, "")
	if err := json.Unmarshal(w.Body.Bytes(), &detail); err != nil || detail.Project.ID == 0 {
		t.Fatal("project creation failed")
	}
	pid := detail.Project.ID
	path := fmt.Sprintf("/api/projects/%d", pid)
	// 第5編：空のプロジェクト、他人、未認証、不正な版番号を拒否する。
	request("GET", path+"?export_version=1", "", owner, false, 409, "EXPORT_NOT_READY")
	request("GET", path+"?export_version=1", "", other, false, 404, "NOT_FOUND")
	request("GET", path+"?export_version=1", "", "", false, 401, "AUTH_REQUIRED")
	for _, v := range []string{"", "0", "01", "-1", "1&export_version=1", "9223372036854775808"} {
		request("GET", path+"?export_version="+v, "", owner, false, 400, "INVALID_INPUT")
	}
	reserve := func(key string, want int) model.Reservation {
		t.Helper()
		w := request("POST", path+"/sources", fmt.Sprintf(`{"request_key":%q,"original_name":"sample.mp4"}`, key), owner, true, want, "")
		var out model.Reservation
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Source.ID == 0 || out.Upload == nil || out.Upload.Method != "PUT" || len(out.Upload.Headers) != 1 || out.Upload.Headers[0] != (model.Header{Name: "Content-Type", Value: "video/mp4"}) {
			t.Fatalf("bad reservation: %s", w.Body.String())
		}
		return out
	}
	a := reserve("source-first", 201)
	again := reserve("source-first", 200)
	if a.Source.ID != again.Source.ID {
		t.Fatal("duplicate reservation")
	}
	srcPath := fmt.Sprintf("%s/sources/%d", path, a.Source.ID)
	request("POST", path+"/sources", `{"request_key":"source-first","original_name":"other.mp4"}`, owner, true, 409, "IDEMPOTENCY_CONFLICT")
	request("GET", srcPath, "", other, false, 404, "NOT_FOUND")
	request("POST", srcPath+"/complete", "", other, true, 404, "NOT_FOUND")
	request("POST", srcPath+"/read-url", "", other, true, 404, "NOT_FOUND")
	request("DELETE", srcPath, `{"version":"1"}`, other, true, 404, "NOT_FOUND")
	request("PUT", path+"/edit", `{"version":"1","clips":[]}`, other, true, 404, "NOT_FOUND")
	sourceResponse := func(w *httptest.ResponseRecorder) model.Source {
		t.Helper()
		var out struct {
			Source model.Source `json:"source"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Source.ID == 0 {
			t.Fatal("bad source response")
		}
		return out.Source
	}
	if src := sourceResponse(request("POST", srcPath+"/complete", "", owner, true, 200, "")); src.State != "reserved" || src.SHA256 != nil {
		t.Fatal("unuploaded source marked ready")
	}
	request("POST", srcPath+"/read-url", "", owner, true, 404, "NOT_FOUND")
	transfer := func(method, raw string, body []byte, typ string, want int, code string) *httptest.ResponseRecorder {
		t.Helper()
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "http" || u.Host != "localhost:3000" || !strings.HasPrefix(u.Path, "/__local-storage/") {
			t.Fatal("invalid local transfer URL")
		}
		r := httptest.NewRequest(method, u.RequestURI(), bytes.NewReader(body))
		r.Header.Set("Content-Type", typ)
		w := httptest.NewRecorder()
		e.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("transfer %s: got %d want %d", method, w.Code, want)
		}
		if code != "" {
			var out model.ErrorResponse
			if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Code != code {
				t.Fatalf("wrong transfer error: %s", w.Body.String())
			}
		}
		return w
	}
	tamper := func(raw string) string {
		t.Helper()
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		q := u.Query()
		q.Set("token", q.Get("token")+"x")
		u.RawQuery = q.Encode()
		return u.String()
	}
	transfer("PUT", tamper(a.Upload.URL), data, "video/mp4", 403, "UPLOAD_FORBIDDEN")
	transfer("GET", a.Upload.URL, nil, "", 403, "READ_FORBIDDEN")
	transfer("PUT", a.Upload.URL, data, "text/plain", 415, "MEDIA_INVALID")
	transfer("PUT", a.Upload.URL, nil, "video/mp4", 413, "SOURCE_TOO_LARGE")
	transfer("PUT", a.Upload.URL, data, "video/mp4", 200, "")
	transfer("PUT", a.Upload.URL, data, "video/mp4", 409, "ALREADY_UPLOADED")
	src := sourceResponse(request("POST", srcPath+"/complete", "", owner, true, 200, ""))
	sum := sha256.Sum256(data)
	if src.State != "ready" || src.SHA256 == nil || *src.SHA256 != hex.EncodeToString(sum[:]) || src.DurationUS == nil || *src.DurationUS != 2_000_000 || src.UploadExpiresAt != nil {
		t.Fatal("inspection metadata mismatch")
	}
	// Invalid media is accepted as bytes, but not as ready media.
	b := reserve("source-invalid", 201)
	bPath := fmt.Sprintf("%s/sources/%d", path, b.Source.ID)
	transfer("PUT", b.Upload.URL, []byte("not an MP4"), "video/mp4", 200, "")
	invalid := sourceResponse(request("POST", bPath+"/complete", "", owner, true, 200, ""))
	if invalid.State != "invalid" || invalid.FailureCode == nil || *invalid.FailureCode != "MEDIA_INVALID" {
		t.Fatal("invalid media marked ready")
	}
	var n int64
	if err := conn.Model(&model.SourceFile{}).Where("source_id = ?", b.Source.ID).Count(&n).Error; err != nil || n != 0 {
		t.Fatal("invalid media bytes retained")
	}
	c := reserve("source-third", 201)
	cPath := fmt.Sprintf("%s/sources/%d", path, c.Source.ID)
	// An invalid source is reclaimed when the next reservation would exceed the limit.
	d := reserve("source-fourth", 201)
	dPath := fmt.Sprintf("%s/sources/%d", path, d.Source.ID)
	request("GET", bPath, "", owner, false, 404, "NOT_FOUND")
	request("POST", path+"/sources", `{"request_key":"source-fifth","original_name":"sample.mp4"}`, owner, true, 409, "SOURCE_LIMIT")
	var link model.Link
	w = request("POST", srcPath+"/read-url", "", owner, true, 200, "")
	if json.Unmarshal(w.Body.Bytes(), &link) != nil || !link.ExpiresAt.After(time.Now()) {
		t.Fatal("invalid read link")
	}
	transfer("GET", tamper(link.URL), nil, "", 403, "READ_FORBIDDEN")
	w = transfer("GET", link.URL, nil, "", 200, "")
	if !bytes.Equal(w.Body.Bytes(), data) || w.Header().Get("Content-Type") != "video/mp4" {
		t.Fatal("restored bytes differ")
	}
	edit := fmt.Sprintf(`{"version":"1","clips":[{"source_id":"%d","start_us":0,"end_us":1000000,"crop_x":5000,"crop_y":5000}]}`, a.Source.ID)
	request("PUT", path+"/edit", edit, owner, false, 403, "CSRF_INVALID")
	request("PUT", path+"/edit", fmt.Sprintf(`{"version":"1","clips":[{"source_id":"%d","start_us":0,"end_us":3000000,"crop_x":5000,"crop_y":5000}]}`, a.Source.ID), owner, true, 400, "INVALID_INPUT")
	w = request("PUT", path+"/edit", edit, owner, true, 200, "")
	var saved model.SavedEdit
	if json.Unmarshal(w.Body.Bytes(), &saved) != nil || saved.Project.Version != 2 || saved.Project.ClipCount != 1 || saved.Project.SourceCount != 3 || len(saved.Clips) != 1 || saved.Clips[0].SourceID != a.Source.ID {
		t.Fatal("wrong saved edit")
	}
	// 第5編：保存済み版だけを書き出せる。通常の詳細取得と同じ内容を返す。
	w = request("GET", path+"?export_version=2", "", owner, false, 200, "")
	var exported model.ProjectDetail
	if json.Unmarshal(w.Body.Bytes(), &exported) != nil || exported.Project.ID != pid || exported.Project.Version != 2 || len(exported.Clips) != 1 || exported.Clips[0].SourceID != a.Source.ID || exported.Clips[0].EndUS != 1_000_000 {
		t.Fatal("wrong export detail")
	}
	request("GET", path+"?export_version=1", "", owner, false, 409, "VERSION_CONFLICT")
	request("GET", path+"?export_version=2", "", other, false, 404, "NOT_FOUND")
	// DB上で検査済み素材が利用不能になった場合も拒否し、テスト後は元の状態へ戻す。
	if err := conn.Model(&model.Source{}).Where("id = ?", a.Source.ID).Update("sha256", nil).Error; err != nil {
		t.Fatal(err)
	}
	request("GET", path+"?export_version=2", "", owner, false, 409, "EXPORT_NOT_READY")
	if err := conn.Model(&model.Source{}).Where("id = ?", a.Source.ID).Update("sha256", *src.SHA256).Error; err != nil {
		t.Fatal(err)
	}
	request("GET", path+"?export_version=2", "", owner, false, 200, "")
	request("PUT", path+"/edit", edit, owner, true, 409, "VERSION_CONFLICT")
	request("DELETE", srcPath, `{"version":"2"}`, owner, true, 409, "SOURCE_IN_USE")
	request("DELETE", path, `{"version":"2"}`, owner, true, 409, "PROJECT_NOT_EMPTY")
	w = request("GET", path, "", owner, false, 200, "")
	if json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Project.Version != 2 || len(detail.Sources) != 3 || len(detail.Clips) != 1 || detail.Clips[0].EndUS != 1_000_000 || detail.Clips[0].CropX != 5000 {
		t.Fatal("saved project not restored")
	}
	// Force an actual DB write failure after clips are replaced; transaction must retain previous clip.
	if err := conn.Exec("ALTER TABLE projects ADD CONSTRAINT stage4_no_version3 CHECK (version <> 3)").Error; err != nil {
		t.Fatal(err)
	}
	request("PUT", path+"/edit", `{"version":"2","clips":[]}`, owner, true, 500, "UNAVAILABLE")
	if err := conn.Exec("ALTER TABLE projects DROP CONSTRAINT stage4_no_version3").Error; err != nil {
		t.Fatal(err)
	}
	w = request("GET", path, "", owner, false, 200, "")
	if json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Project.Version != 2 || len(detail.Clips) != 1 {
		t.Fatal("rollback lost previous edit")
	}
	request("PUT", path+"/edit", `{"version":"2","clips":[]}`, owner, true, 200, "")
	request("GET", path+"?export_version=2", "", owner, false, 409, "VERSION_CONFLICT")
	request("GET", path+"?export_version=3", "", owner, false, 409, "EXPORT_NOT_READY")
	request("DELETE", srcPath, `{"version":"3"}`, owner, true, 202, "")
	request("GET", srcPath, "", owner, false, 404, "NOT_FOUND")
	transfer("GET", link.URL, nil, "", 404, "NOT_FOUND")
	request("DELETE", srcPath, `{"version":"4"}`, owner, true, 202, "")
	request("DELETE", cPath, `{"version":"4"}`, owner, true, 202, "")
	request("DELETE", dPath, `{"version":"5"}`, owner, true, 202, "")
	request("DELETE", path, `{"version":"6"}`, owner, true, 204, "")
	// 明示した一括削除は、元動画とクリップがある状態でも成功する。
	w = request("POST", "/api/projects", `{"name":"Delete contents","create_key":"project-delete-all"}`, owner, true, 201, "")
	if json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Project.ID == 0 {
		t.Fatal("missing delete project")
	}
	path = fmt.Sprintf("/api/projects/%d", detail.Project.ID)
	full := reserve("source-delete-all", 201)
	reserved := reserve("source-delete-reserved", 201)
	fullPath := fmt.Sprintf("%s/sources/%d", path, full.Source.ID)
	transfer("PUT", full.Upload.URL, data, "video/mp4", 200, "")
	if src := sourceResponse(request("POST", fullPath+"/complete", "", owner, true, 200, "")); src.State != "ready" {
		t.Fatal("not ready")
	}
	w = request("POST", fullPath+"/read-url", "", owner, true, 200, "")
	var oldRead model.Link
	if json.Unmarshal(w.Body.Bytes(), &oldRead) != nil {
		t.Fatal("missing read URL")
	}
	request("PUT", path+"/edit", fmt.Sprintf(`{"version":"1","clips":[{"source_id":"%d","start_us":0,"end_us":1000000,"crop_x":5000,"crop_y":5000}]}`, full.Source.ID), owner, true, 200, "")
	request("DELETE", path, `{"version":"2","delete_contents":true}`, "", true, 401, "AUTH_REQUIRED")
	request("DELETE", path, `{"version":"2","delete_contents":true}`, owner, false, 403, "CSRF_INVALID")
	request("DELETE", path, `{"version":"2","delete_contents":true}`, other, true, 404, "NOT_FOUND")
	request("DELETE", path, `{"version":"1","delete_contents":true}`, owner, true, 409, "VERSION_CONFLICT")
	// 一括削除前の保存版は書き出せるが、削除後は同じ版番号でも取得できない。
	request("GET", path+"?export_version=2", "", owner, false, 200, "")
	request("DELETE", path, `{"version":"2","delete_contents":true}`, owner, true, 204, "")
	request("GET", path, "", owner, false, 404, "NOT_FOUND")
	request("GET", path+"?export_version=2", "", owner, false, 404, "NOT_FOUND")
	transfer("GET", oldRead.URL, nil, "", 404, "NOT_FOUND")
	transfer("PUT", reserved.Upload.URL, data, "video/mp4", 404, "NOT_FOUND")
	request("POST", "/api/projects", `{"name":"Delete contents","create_key":"project-delete-all"}`, owner, true, 409, "IDEMPOTENCY_CONFLICT")
	// A valid signed upload link must also fail after logout (not just after expiration).
	w = request("POST", "/api/projects", `{"name":"Logout check","create_key":"project-logout"}`, owner, true, 201, "")
	if json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Project.ID == 0 {
		t.Fatal("missing project")
	}
	path = fmt.Sprintf("/api/projects/%d", detail.Project.ID)
	last := reserve("source-logout", 201)
	reserve("source-race-base", 201)
	// Two simultaneous reservations compete for the final slot.
	start := make(chan struct{})
	results := make(chan *httptest.ResponseRecorder, 2)
	for _, key := range []string{"source-race-a", "source-race-b"} {
		go func(key string) {
			<-start
			r := httptest.NewRequest("POST", path+"/sources", strings.NewReader(fmt.Sprintf(`{"request_key":%q,"original_name":"sample.mp4"}`, key)))
			r.Header.Set("Content-Type", "application/json")
			r.Header.Set("Authorization", "Bearer "+owner)
			r.AddCookie(cookie)
			r.Header.Set("X-CSRF-Token", cookie.Value)
			w := httptest.NewRecorder()
			e.ServeHTTP(w, r)
			results <- w
		}(key)
	}
	close(start)
	statuses := map[int]int{}
	for i := 0; i < 2; i++ {
		w := <-results
		statuses[w.Code]++
		if w.Code == 409 {
			var out model.ErrorResponse
			if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Code != "SOURCE_LIMIT" {
				t.Fatal("unexpected conflict")
			}
		}
	}
	if statuses[201] != 1 || statuses[409] != 1 {
		t.Fatalf("concurrent reserve statuses: %v", statuses)
	}
	w = request("GET", path, "", owner, false, 200, "")
	if json.Unmarshal(w.Body.Bytes(), &detail) != nil || detail.Project.SourceCount != 3 || len(detail.Sources) != 3 {
		t.Fatal("concurrent reservation exceeded limit")
	}
	request("POST", "/api/logout", "", owner, true, 204, "")
	transfer("PUT", last.Upload.URL, data, "video/mp4", 401, "AUTH_REQUIRED")
	request("GET", path+"?export_version=1", "", owner, false, 401, "AUTH_REQUIRED")
}
