package controller

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/labstack/echo/v4"
	"reeleditor/model"
)

type projectControllerStub struct {
	p       model.Project
	created bool
	err     error
	calls   int
	session model.Session
	id      uint64
	create  model.CreateProjectInput
	rename  model.RenameProjectInput
	version model.VersionInput
}

func (s *projectControllerStub) record(session model.Session, id uint64) {
	s.calls++
	s.session = session
	s.id = id
}
func (s *projectControllerStub) GetAllProjects(_ context.Context, session model.Session) (model.ProjectList, error) {
	s.record(session, 0)
	return model.ProjectList{Projects: []model.Project{s.p}, UsedSlots: 1, Limit: 2}, s.err
}
func (s *projectControllerStub) GetProjectByID(_ context.Context, session model.Session, id uint64) (model.ProjectDetail, error) {
	s.record(session, id)
	return model.ProjectDetail{Project: s.p}, s.err
}
func (s *projectControllerStub) CreateProject(_ context.Context, session model.Session, in model.CreateProjectInput) (model.Project, bool, error) {
	s.record(session, 0)
	s.create = in
	return s.p, s.created, s.err
}
func (s *projectControllerStub) UpdateProject(_ context.Context, session model.Session, id uint64, in model.RenameProjectInput) (model.Project, error) {
	s.record(session, id)
	s.rename = in
	return s.p, s.err
}
func (s *projectControllerStub) DeleteProject(_ context.Context, session model.Session, id uint64, in model.VersionInput) error {
	s.record(session, id)
	s.version = in
	return s.err
}

func TestProjectController(t *testing.T) {
	session := model.Session{UserID: 7, Version: 2}
	for _, tc := range []struct {
		name, method, path, body, contentType string
		created                               bool
		failure                               *model.AppError
		want                                  int
		calls                                 int
	}{
		{"list", "GET", "/api/projects", "", "", false, nil, 200, 1},
		{"detail", "GET", "/api/projects/9", "", "", false, nil, 200, 1},
		{"create", "POST", "/api/projects", `{"name":"new","create_key":"request-1"}`, "application/json", true, nil, 201, 1},
		{"replay", "POST", "/api/projects", `{"name":"new","create_key":"request-1"}`, "application/json", false, nil, 200, 1},
		{"rename", "PATCH", "/api/projects/9", `{"name":"new","version":"2"}`, "application/json", false, nil, 200, 1},
		{"delete", "DELETE", "/api/projects/9", `{"version":"2"}`, "application/json", false, nil, 204, 1},
		{"bad content type", "POST", "/api/projects", `{}`, "text/plain", false, nil, 400, 0},
		{"unknown field", "POST", "/api/projects", `{"name":"new","create_key":"request-1","user_id":"7"}`, "application/json", false, nil, 400, 0},
		{"multiple json", "POST", "/api/projects", `{} {}`, "application/json", false, nil, 400, 0},
		{"numeric version", "PATCH", "/api/projects/9", `{"name":"new","version":2}`, "application/json", false, nil, 400, 0},
		{"malformed deletion", "DELETE", "/api/projects/9", `{`, "application/json", false, nil, 400, 0},
		{"zero id", "GET", "/api/projects/0", "", "", false, nil, 400, 0},
		{"noncanonical id", "PATCH", "/api/projects/09", `{}`, "application/json", false, nil, 400, 0},
		{"overflow id", "DELETE", "/api/projects/9223372036854775808", `{}`, "application/json", false, nil, 400, 0},
		{"list failure", "GET", "/api/projects", "", "", false, model.ErrUnavailable, 503, 1},
		{"not found", "GET", "/api/projects/9", "", "", false, model.ErrNotFound, 404, 1},
		{"limit", "POST", "/api/projects", `{"name":"new","create_key":"request-1"}`, "application/json", false, model.ErrLimit, 409, 1},
		{"key conflict", "POST", "/api/projects", `{"name":"new","create_key":"request-1"}`, "application/json", false, model.ErrKey, 409, 1},
		{"stale update", "PATCH", "/api/projects/9", `{"name":"new","version":"2"}`, "application/json", false, model.ErrConflict, 409, 1},
		{"not empty", "DELETE", "/api/projects/9", `{"version":"2"}`, "application/json", false, model.ErrNotEmpty, 409, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stub := &projectControllerStub{p: model.Project{ID: 9, UserID: 7, Name: "new", Version: 3, CreateKey: "private-key", InitialName: "private-name"}, created: tc.created}
			if tc.failure != nil {
				stub.err = tc.failure
			}
			pc := NewProjectController(stub)
			e := echo.New()
			e.HTTPErrorHandler = ErrorHandler
			e.Use(func(next echo.HandlerFunc) echo.HandlerFunc {
				return func(c echo.Context) error { c.Set("session", session); return next(c) }
			})
			e.GET("/api/projects", pc.GetAllProjects)
			e.GET("/api/projects/:projectId", pc.GetProjectByID)
			e.POST("/api/projects", pc.CreateProject)
			e.PATCH("/api/projects/:projectId", pc.UpdateProject)
			e.DELETE("/api/projects/:projectId", pc.DeleteProject)
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			req.Header.Set("Content-Type", tc.contentType)
			w := httptest.NewRecorder()
			e.ServeHTTP(w, req)
			if w.Code != tc.want || stub.calls != tc.calls {
				t.Fatalf("status=%d calls=%d body=%s", w.Code, stub.calls, w.Body.String())
			}
			if tc.calls == 1 {
				if stub.session != session {
					t.Fatal("session not forwarded")
				}
				if strings.HasSuffix(tc.path, "/9") && stub.id != 9 {
					t.Fatal("id not forwarded")
				}
				switch tc.method {
				case "POST":
					if stub.create.Name != "new" || stub.create.CreateKey != "request-1" {
						t.Fatal("create input lost")
					}
				case "PATCH":
					if stub.rename.Name != "new" || stub.rename.Version != 2 {
						t.Fatal("rename input lost")
					}
				case "DELETE":
					if stub.version.Version != 2 {
						t.Fatal("delete input lost")
					}
				}
			}
			if tc.want >= 400 {
				var out model.ErrorResponse
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
					t.Fatal(err)
				}
				want := model.ErrInvalid.Code
				if tc.failure != nil {
					want = tc.failure.Code
				}
				if out.Code != want {
					t.Fatalf("code=%s want=%s", out.Code, want)
				}
			} else if tc.want == 204 {
				if w.Body.Len() != 0 {
					t.Fatal("204 must not have body")
				}
			} else {
				if strings.Contains(w.Body.String(), "private-key") || strings.Contains(w.Body.String(), "private-name") || strings.Contains(w.Body.String(), "user_id") {
					t.Fatal("private metadata leaked")
				}
				if tc.name == "list" {
					var out model.ProjectList
					if json.Unmarshal(w.Body.Bytes(), &out) != nil || len(out.Projects) != 1 || out.Projects[0].ID != 9 || out.Limit != 2 {
						t.Fatal("bad list response")
					}
				} else {
					var out model.ProjectDetail
					if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Project.ID != 9 || out.Project.Version != 3 {
						t.Fatal("bad project response")
					}
				}
			}
		})
	}
}
