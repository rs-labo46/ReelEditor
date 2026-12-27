package controller

import (
	"context"
	"encoding/json"
	"github.com/labstack/echo/v4"
	"io"
	"net/http/httptest"
	"reeleditor/model"
	"reeleditor/usecase"
	"strings"
	"testing"
)

type sourceHTTPStub struct {
	calls            int
	s                model.Session
	pid, id, version uint64
	key, body        string
	err              error
	created          bool
	in               model.ReserveInput
	edit             model.EditInput
}

var _ usecase.ISourceUsecase = (*sourceHTTPStub)(nil)

func (s *sourceHTTPStub) record(sess model.Session, p, id uint64) {
	s.calls++
	s.s = sess
	s.pid = p
	s.id = id
}
func (s *sourceHTTPStub) Reserve(_ context.Context, sess model.Session, p uint64, in model.ReserveInput) (model.Reservation, bool, error) {
	s.record(sess, p, 0)
	s.in = in
	return model.Reservation{Source: model.Source{ID: 8, ProjectID: p, State: "reserved", RequestKey: "secret-key"}}, s.created, s.err
}
func (s *sourceHTTPStub) GetSource(_ context.Context, sess model.Session, p, id uint64) (model.Source, error) {
	s.record(sess, p, id)
	return model.Source{ID: id, ProjectID: p, State: "ready", RequestKey: "secret-key"}, s.err
}
func (s *sourceHTTPStub) Complete(c context.Context, sess model.Session, p, id uint64) (model.Source, error) {
	return s.GetSource(c, sess, p, id)
}
func (s *sourceHTTPStub) ReadURL(_ context.Context, sess model.Session, p, id uint64) (model.Link, error) {
	s.record(sess, p, id)
	return model.Link{URL: "http://localhost:3000/__local-storage/8?token=example"}, s.err
}
func (s *sourceHTTPStub) SaveEdit(_ context.Context, sess model.Session, p uint64, in model.EditInput) (model.SavedEdit, error) {
	s.record(sess, p, 0)
	s.edit = in
	return model.SavedEdit{Project: model.Project{ID: p, Version: in.Version + 1}, Clips: []model.Clip{}}, s.err
}
func (s *sourceHTTPStub) DeleteSource(_ context.Context, sess model.Session, p, id, v uint64) (uint64, error) {
	s.record(sess, p, id)
	s.version = v
	return v + 1, s.err
}
func (s *sourceHTTPStub) Upload(_ context.Context, id uint64, key string, r io.Reader) error {
	s.record(model.Session{}, 0, id)
	s.key = key
	b, e := io.ReadAll(r)
	if e != nil {
		return e
	}
	s.body = string(b)
	return s.err
}
func (s *sourceHTTPStub) Read(_ context.Context, id uint64, key string) ([]byte, error) {
	s.record(model.Session{}, 0, id)
	s.key = key
	return []byte("video data"), s.err
}
func TestSourceController(t *testing.T) {
	sess := model.Session{UserID: 7, Version: 2}
	for _, tc := range []struct {
		name, method, path, body, typ string
		created                       bool
		failure                       error
		status, calls                 int
		code                          string
	}{
		{"reserve", "POST", "/api/projects/9/sources", `{"request_key":"source-01","original_name":"test.mp4"}`, "application/json", true, nil, 201, 1, ""},
		{"replay", "POST", "/api/projects/9/sources", `{"request_key":"source-01","original_name":"test.mp4"}`, "application/json", false, nil, 200, 1, ""},
		{"get", "GET", "/api/projects/9/sources/8", "", "", false, nil, 200, 1, ""},
		{"complete", "POST", "/api/projects/9/sources/8/complete", "", "", false, nil, 200, 1, ""},
		{"read url", "POST", "/api/projects/9/sources/8/read-url", "", "", false, nil, 200, 1, ""},
		{"save", "PUT", "/api/projects/9/edit", `{"version":"3","clips":[]}`, "application/json", false, nil, 200, 1, ""},
		{"delete", "DELETE", "/api/projects/9/sources/8", `{"version":"3"}`, "application/json", false, nil, 202, 1, ""},
		{"upload", "PUT", "/__local-storage/8?token=signed", "video data", "video/mp4", false, nil, 200, 1, ""},
		{"read", "GET", "/__local-storage/8?token=signed", "", "", false, nil, 200, 1, ""},
		{"reserve invalid id", "POST", "/api/projects/0/sources", `{}`, "application/json", false, nil, 400, 0, "INVALID_INPUT"},
		{"invalid project", "GET", "/api/projects/0/sources/8", "", "", false, nil, 400, 0, "INVALID_INPUT"},
		{"invalid source", "GET", "/api/projects/9/sources/08", "", "", false, nil, 400, 0, "INVALID_INPUT"},
		{"invalid complete", "POST", "/api/projects/9/sources/0/complete", "", "", false, nil, 400, 0, "INVALID_INPUT"},
		{"invalid read url", "POST", "/api/projects/9/sources/0/read-url", "", "", false, nil, 400, 0, "INVALID_INPUT"},
		{"invalid delete", "DELETE", "/api/projects/9/sources/0", `{}`, "application/json", false, nil, 400, 0, "INVALID_INPUT"},
		{"invalid save id", "PUT", "/api/projects/0/edit", `{}`, "application/json", false, nil, 400, 0, "INVALID_INPUT"},
		{"unknown reserve field", "POST", "/api/projects/9/sources", `{"user_id":"7"}`, "application/json", false, nil, 400, 0, "INVALID_INPUT"},
		{"numeric version", "PUT", "/api/projects/9/edit", `{"version":3,"clips":[]}`, "application/json", false, nil, 400, 0, "INVALID_INPUT"},
		{"numeric delete version", "DELETE", "/api/projects/9/sources/8", `{"version":3}`, "application/json", false, nil, 400, 0, "INVALID_INPUT"},
		{"upload invalid id", "PUT", "/__local-storage/0", "data", "video/mp4", false, nil, 400, 0, "INVALID_INPUT"},
		{"read invalid id", "GET", "/__local-storage/0", "", "", false, nil, 400, 0, "INVALID_INPUT"},
		{"upload type", "PUT", "/__local-storage/8", "data", "text/plain", false, nil, 415, 0, "MEDIA_INVALID"},
		{"upload size", "PUT", "/__local-storage/8", "data", "video/mp4", false, nil, 413, 0, "SOURCE_TOO_LARGE"},
		{"source limit", "POST", "/api/projects/9/sources", `{}`, "application/json", false, model.ErrSourceLimit, 409, 1, "SOURCE_LIMIT"},
		{"not found", "GET", "/api/projects/9/sources/8", "", "", false, model.ErrNotFound, 404, 1, "NOT_FOUND"},
		{"probe failure", "POST", "/api/projects/9/sources/8/complete", "", "", false, model.ErrUnavailable, 503, 1, "UNAVAILABLE"},
		{"read url failure", "POST", "/api/projects/9/sources/8/read-url", "", "", false, model.ErrNotFound, 404, 1, "NOT_FOUND"},
		{"version conflict", "PUT", "/api/projects/9/edit", `{"version":"3","clips":[]}`, "application/json", false, model.ErrConflict, 409, 1, "VERSION_CONFLICT"},
		{"in use", "DELETE", "/api/projects/9/sources/8", `{"version":"3"}`, "application/json", false, model.ErrSourceUsed, 409, 1, "SOURCE_IN_USE"},
		{"upload forbidden", "PUT", "/__local-storage/8?token=signed", "data", "video/mp4", false, model.ErrUpload, 403, 1, "UPLOAD_FORBIDDEN"},
		{"duplicate upload", "PUT", "/__local-storage/8?token=signed", "data", "video/mp4", false, model.ErrUploaded, 409, 1, "ALREADY_UPLOADED"},
		{"read forbidden", "GET", "/__local-storage/8?token=signed", "", "", false, model.ErrRead, 403, 1, "READ_FORBIDDEN"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &sourceHTTPStub{created: tc.created, err: tc.failure}
			sc := NewSourceController(s)
			e := echo.New()
			e.HTTPErrorHandler = ErrorHandler
			e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
				return func(c echo.Context) error { c.Set("session", sess); return next(c) }
			})
			e.POST("/api/projects/:projectId/sources", sc.Reserve)
			e.GET("/api/projects/:projectId/sources/:sourceId", sc.GetSource)
			e.POST("/api/projects/:projectId/sources/:sourceId/complete", sc.Complete)
			e.POST("/api/projects/:projectId/sources/:sourceId/read-url", sc.ReadURL)
			e.PUT("/api/projects/:projectId/edit", sc.SaveEdit)
			e.DELETE("/api/projects/:projectId/sources/:sourceId", sc.DeleteSource)
			e.PUT("/__local-storage/:sourceId", sc.Upload)
			e.GET("/__local-storage/:sourceId", sc.Read)
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			req.Header.Set("Content-Type", tc.typ)
			if tc.name == "upload size" {
				req.ContentLength = model.MaxSourceBytes + 1
			}
			w := httptest.NewRecorder()
			e.ServeHTTP(w, req)
			if w.Code != tc.status || s.calls != tc.calls {
				t.Fatalf("status=%d calls=%d body=%s", w.Code, s.calls, w.Body.String())
			}
			if tc.code != "" {
				var err model.ErrorResponse
				if json.Unmarshal(w.Body.Bytes(), &err) != nil || err.Code != tc.code {
					t.Fatalf("wrong error %s", w.Body.String())
				}
				return
			}
			if strings.HasPrefix(tc.path, "/api/") && (s.s != sess || s.pid != 9) {
				t.Fatal("wrong session/project")
			}
			if strings.Contains(tc.path, "/sources/8") && s.id != 8 {
				t.Fatal("wrong source id")
			}
			if strings.Contains(w.Body.String(), "secret-key") {
				t.Fatal("private key leaked")
			}
			switch tc.name {
			case "reserve", "replay":
				if s.in.RequestKey != "source-01" || s.in.OriginalName != "test.mp4" {
					t.Fatal("wrong reserve input")
				}
			case "save":
				if s.edit.Version != 3 || s.edit.Clips == nil {
					t.Fatal("wrong edit input")
				}
			case "delete":
				if s.version != 3 || !strings.Contains(w.Body.String(), `"version":"4"`) {
					t.Fatal("wrong deletion response")
				}
			case "upload":
				if s.key != "signed" || s.id != 8 || s.body != "video data" || w.Body.Len() != 0 {
					t.Fatal("wrong upload")
				}
			case "read":
				if s.key != "signed" || s.id != 8 || w.Body.String() != "video data" || w.Header().Get("Content-Type") != "video/mp4" || w.Header().Get("Content-Disposition") != "attachment; filename=source.mp4" {
					t.Fatal("wrong download")
				}
			}
		})
	}
}
