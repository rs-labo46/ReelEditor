package router

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"reeleditor/controller"
	"reeleditor/middleware"
	"reeleditor/model"
	"reeleditor/usecase"
	"reeleditor/validator"

	"github.com/golang-jwt/jwt/v5"
)

type routeProjectStub struct {
	calls   int
	session model.Session
}

func (s *routeProjectStub) GetAllProjects(_ context.Context, session model.Session) (model.ProjectList, error) {
	s.calls++
	s.session = session
	return model.ProjectList{Projects: []model.Project{}, Limit: 2}, nil
}
func (s *routeProjectStub) GetProjectByID(_ context.Context, session model.Session, id uint64) (model.ProjectDetail, error) {
	s.calls++
	s.session = session
	return model.ProjectDetail{Project: model.Project{ID: id, Name: "test", Version: 1}}, nil
}
func (s *routeProjectStub) GetForExport(_ context.Context, session model.Session, id, version uint64) (model.ProjectDetail, error) {
	s.calls++
	s.session = session
	return model.ProjectDetail{Project: model.Project{ID: id, Name: "test", Version: version}}, nil
}
func (s *routeProjectStub) CreateProject(_ context.Context, session model.Session, in model.CreateProjectInput) (model.Project, bool, error) {
	s.calls++
	s.session = session
	return model.Project{ID: 1, Name: in.Name, Version: 1}, true, nil
}
func (s *routeProjectStub) UpdateProject(_ context.Context, session model.Session, id uint64, in model.RenameProjectInput) (model.Project, error) {
	s.calls++
	s.session = session
	return model.Project{ID: id, Name: in.Name, Version: in.Version + 1}, nil
}
func (s *routeProjectStub) DeleteProject(_ context.Context, session model.Session, _ uint64, _ model.DeleteProjectInput) error {
	s.calls++
	s.session = session
	return nil
}

type projectCreateLimiter struct{ allowAll }

func (projectCreateLimiter) Allow(_ context.Context, action, _ string, _ int, _ time.Duration) (int, error) {
	if action == "project-create" {
		return 45, model.ErrLimited
	}
	return 0, nil
}

func TestProjectRoutes(t *testing.T) {
	key := []byte(strings.Repeat("k", 32))
	auth := authStub{}
	now := time.Now()
	token := func(version uint64) string {
		t.Helper()
		claims := usecase.AccessClaims{Version: version, RegisteredClaims: jwt.RegisteredClaims{Issuer: "reeleditor", Subject: "1", ExpiresAt: jwt.NewNumericDate(now.Add(time.Minute)), IssuedAt: jwt.NewNumericDate(now)}}
		s, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	valid, stale := token(2), token(1)
	for _, tc := range []struct {
		name, method, path, body, token string
		csrf, limited                   bool
		want                            int
		code                            string
		calls                           int
	}{
		{"list", "GET", "/api/projects", "", valid, false, false, 200, "", 1},
		{"detail", "GET", "/api/projects/1", "", valid, false, false, 200, "", 1},
		{"export detail", "GET", "/api/projects/1?export_version=1", "", valid, false, false, 200, "", 1},
		{"anonymous export", "GET", "/api/projects/1?export_version=1", "", "", false, false, 401, "AUTH_REQUIRED", 0},
		{"stale export", "GET", "/api/projects/1?export_version=1", "", stale, false, false, 401, "AUTH_REQUIRED", 0},
		{"invalid export version", "GET", "/api/projects/1?export_version=0", "", valid, false, false, 400, "INVALID_INPUT", 0},
		{"create", "POST", "/api/projects", `{"name":"test","create_key":"request-1"}`, valid, true, false, 201, "", 1},
		{"rename", "PATCH", "/api/projects/1", `{"name":"new","version":"1"}`, valid, true, false, 200, "", 1},
		{"delete", "DELETE", "/api/projects/1", `{"version":"1"}`, valid, true, false, 204, "", 1},
		{"anonymous list", "GET", "/api/projects", "", "", false, false, 401, "AUTH_REQUIRED", 0},
		{"anonymous create", "POST", "/api/projects", `{}`, "", true, false, 401, "AUTH_REQUIRED", 0},
		{"stale access", "GET", "/api/projects/1", "", stale, false, false, 401, "AUTH_REQUIRED", 0},
		{"missing csrf create", "POST", "/api/projects", `{}`, valid, false, false, 403, "CSRF_INVALID", 0},
		{"missing csrf rename", "PATCH", "/api/projects/1", `{}`, valid, false, false, 403, "CSRF_INVALID", 0},
		{"missing csrf delete", "DELETE", "/api/projects/1", `{}`, valid, false, false, 403, "CSRF_INVALID", 0},
		{"oversize", "POST", "/api/projects", strings.Repeat("x", 16385), valid, true, false, 413, "INVALID_INPUT", 0},
		{"create rate limited", "POST", "/api/projects", `{}`, valid, true, true, 429, "RATE_LIMITED", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stub := &routeProjectStub{}
			var limiter usecase.IRateLimitUsecase = allowAll{}
			if tc.limited {
				limiter = projectCreateLimiter{}
			}
			e := NewRouter(controller.NewUserController(auth, false), controller.NewConfigController(model.ConfigResponse{Stage: 3, MinPassword: validator.MinPassword}), middleware.NewRateLimitMiddleware(limiter), middleware.NewTokenVersionMiddleware(auth), key, "http://localhost:3000", false, ProjectRoutes(controller.NewProjectController(stub)))
			csrf := httptest.NewRecorder()
			e.ServeHTTP(csrf, httptest.NewRequest("GET", "/api/csrf", nil))
			if csrf.Code != 200 {
				t.Fatal("csrf setup failed")
			}
			var cookie *http.Cookie
			for _, c := range csrf.Result().Cookies() {
				if c.Name == "_csrf" {
					cookie = c
				}
			}
			if cookie == nil {
				t.Fatal("csrf cookie missing")
			}
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			if tc.token != "" {
				req.Header.Set("Authorization", "Bearer "+tc.token)
			}
			if tc.csrf {
				req.AddCookie(cookie)
				req.Header.Set("X-CSRF-Token", cookie.Value)
			}
			w := httptest.NewRecorder()
			e.ServeHTTP(w, req)
			if w.Code != tc.want || stub.calls != tc.calls {
				t.Fatalf("status=%d calls=%d body=%s", w.Code, stub.calls, w.Body.String())
			}
			if tc.calls == 1 && stub.session != (model.Session{UserID: 1, Version: 2}) {
				t.Fatal("wrong session")
			}
			if tc.code != "" {
				var out model.ErrorResponse
				if json.Unmarshal(w.Body.Bytes(), &out) != nil || out.Code != tc.code {
					t.Fatalf("unexpected error: %s", w.Body.String())
				}
			}
			if tc.limited && w.Header().Get("Retry-After") != "45" {
				t.Fatal("missing retry-after")
			}
			for _, r := range e.Routes() {
				if strings.HasPrefix(r.Path, "/api/projects/:projectId/") {
					t.Fatalf("later stage route registered: %s", r.Path)
				}
			}
		})
	}
}
