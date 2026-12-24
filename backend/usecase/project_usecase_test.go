package usecase

import (
	"context"
	"errors"
	"testing"
	"time"

	"reeleditor/model"
	"reeleditor/validator"
)

// 呼び出し回数と対象利用者を記録し、拒否時の書き込みがないことを検証する。
type projectRepoStub struct {
	list                                 []model.Project
	current, previous                    model.Project
	listErr, detailErr, keyErr, writeErr error
	userID, id                           uint64
	key                                  string
	created, updated, deleted            int
	written                              model.Project
}

func (r *projectRepoStub) GetAllProjects(_ context.Context, uid uint64) ([]model.Project, error) {
	r.userID = uid
	return r.list, r.listErr
}
func (r *projectRepoStub) GetProjectByID(_ context.Context, uid, id uint64) (model.Project, error) {
	r.userID, r.id = uid, id
	return r.current, r.detailErr
}
func (r *projectRepoStub) GetByKey(_ context.Context, uid uint64, key string) (model.Project, error) {
	r.userID, r.key = uid, key
	return r.previous, r.keyErr
}
func (r *projectRepoStub) CreateProject(_ context.Context, p *model.Project) error {
	r.created++
	p.ID = 10
	r.written = *p
	return r.writeErr
}
func (r *projectRepoStub) UpdateProject(_ context.Context, p *model.Project) error {
	r.updated++
	r.written = *p
	return r.writeErr
}
func (r *projectRepoStub) DeleteProject(_ context.Context, p model.Project) error {
	r.deleted++
	r.written = p
	return r.writeErr
}

func projectFixture() (*projectUsecase, *projectRepoStub, *authRepo, model.Session) {
	s := model.Session{UserID: 7, Version: 2}
	r := &projectRepoStub{current: model.Project{ID: 9, UserID: 7, Name: "before", Version: 3}, keyErr: model.ErrNotFound, list: []model.Project{}}
	u := &authRepo{user: model.User{ID: 7, TokenVersion: 2, Status: "active"}}
	return NewProjectUsecase(r, validator.NewProjectValidator(), u, directTx{}).(*projectUsecase), r, u, s
}

func TestProjectReadUsecase(t *testing.T) {
	p, r, _, s := projectFixture()
	ctx := context.Background()
	r.list = []model.Project{r.current}
	got, err := p.GetAllProjects(ctx, s)
	if err != nil || got.UsedSlots != 1 || got.Limit != 2 || got.DeletingCount != 0 || len(got.Projects) != 1 || r.userID != s.UserID {
		t.Fatalf("list=%+v err=%v", got, err)
	}
	detail, err := p.GetProjectByID(ctx, s, 9)
	if err != nil || detail.Project.ID != 9 || r.id != 9 || r.userID != s.UserID {
		t.Fatalf("detail=%+v err=%v", detail, err)
	}
	r.listErr = model.ErrUnavailable
	_, err = p.GetAllProjects(ctx, s)
	assertAuthError(t, err, model.ErrUnavailable)
	r.detailErr = model.ErrNotFound
	_, err = p.GetProjectByID(ctx, s, 10)
	assertAuthError(t, err, model.ErrNotFound)
}

func TestProjectCreateUsecase(t *testing.T) {
	fail := errors.New("database failure")
	now := time.Now()
	for _, tc := range []struct {
		name    string
		setup   func(*projectUsecase, *projectRepoStub, *authRepo, *model.CreateProjectInput)
		want    error
		writes  int
		created bool
	}{
		{"create", func(*projectUsecase, *projectRepoStub, *authRepo, *model.CreateProjectInput) {}, nil, 1, true},
		{"blank", func(_ *projectUsecase, _ *projectRepoStub, _ *authRepo, in *model.CreateProjectInput) { in.Name = "  " }, model.ErrInvalid, 0, false},
		{"invalid key", func(_ *projectUsecase, _ *projectRepoStub, _ *authRepo, in *model.CreateProjectInput) {
			in.CreateKey = "x"
		}, model.ErrInvalid, 0, false},
		{"replay at limit", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			r.keyErr = nil
			r.previous = model.Project{ID: 9, UserID: 7, InitialName: "new", Name: "renamed", Version: 3}
			r.list = make([]model.Project, 2)
		}, nil, 0, false},
		{"different name", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			r.keyErr = nil
			r.previous.InitialName = "other"
		}, model.ErrKey, 0, false},
		{"deleted key", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			r.keyErr = nil
			r.previous.InitialName = "new"
			r.previous.RemovedAt = &now
		}, model.ErrKey, 0, false},
		{"key failure", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) { r.keyErr = fail }, fail, 0, false},
		{"list failure", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			r.listErr = fail
		}, fail, 0, false},
		{"limit", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			r.list = make([]model.Project, 2)
		}, model.ErrLimit, 0, false},
		{"revoked", func(_ *projectUsecase, _ *projectRepoStub, u *authRepo, _ *model.CreateProjectInput) {
			u.user.TokenVersion++
		}, model.ErrAuth, 0, false},
		{"lock failure", func(_ *projectUsecase, _ *projectRepoStub, u *authRepo, _ *model.CreateProjectInput) {
			u.lockErr = fail
		}, fail, 0, false},
		{"transaction failure", func(p *projectUsecase, _ *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			p.tx = directTx{fail}
		}, fail, 0, false},
		{"insert failure", func(_ *projectUsecase, r *projectRepoStub, _ *authRepo, _ *model.CreateProjectInput) {
			r.writeErr = fail
		}, fail, 1, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, r, u, s := projectFixture()
			in := model.CreateProjectInput{Name: " new ", CreateKey: "request-1"}
			tc.setup(p, r, u, &in)
			got, created, err := p.CreateProject(context.Background(), s, in)
			assertAuthError(t, err, tc.want)
			if r.created != tc.writes || r.updated != 0 || r.deleted != 0 {
				t.Fatalf("unexpected writes: %+v", r)
			}
			if err == nil {
				if created != tc.created || got.UserID != s.UserID {
					t.Fatalf("got=%+v created=%v", got, created)
				}
				if created && (got.Name != "new" || got.InitialName != "new" || got.Version != 1 || got.CreateKey != in.CreateKey || got.ID == 0) {
					t.Fatalf("bad new project: %+v", got)
				}
				if !created && (got.ID != 9 || got.Name != "renamed" || got.Version != 3) {
					t.Fatalf("bad replay: %+v", got)
				}
			}
		})
	}
}

func TestProjectUpdateDeleteUsecase(t *testing.T) {
	fail := errors.New("database failure")
	for _, tc := range []struct {
		name                 string
		setup                func(*projectRepoStub, *authRepo)
		version              uint64
		nameInput            string
		updateErr, deleteErr error
		updates, deletes     int
	}{
		{"success", func(*projectRepoStub, *authRepo) {}, 3, " next ", nil, nil, 1, 1},
		{"invalid version", func(*projectRepoStub, *authRepo) {}, 0, "next", model.ErrInvalid, model.ErrInvalid, 0, 0},
		{"blank name", func(*projectRepoStub, *authRepo) {}, 3, " ", model.ErrInvalid, nil, 0, 1},
		{"old version", func(*projectRepoStub, *authRepo) {}, 2, "next", model.ErrConflict, model.ErrConflict, 0, 0},
		{"not found", func(r *projectRepoStub, _ *authRepo) { r.detailErr = model.ErrNotFound }, 3, "next", model.ErrNotFound, model.ErrNotFound, 0, 0},
		{"source exists", func(r *projectRepoStub, _ *authRepo) { r.current.SourceCount = 1 }, 3, "next", nil, model.ErrNotEmpty, 1, 0},
		{"clip exists", func(r *projectRepoStub, _ *authRepo) { r.current.ClipCount = 1 }, 3, "next", nil, model.ErrNotEmpty, 1, 0},
		{"write failure", func(r *projectRepoStub, _ *authRepo) { r.writeErr = fail }, 3, "next", fail, fail, 1, 1},
		{"revoked", func(_ *projectRepoStub, u *authRepo) { u.user.TokenVersion++ }, 3, "next", model.ErrAuth, model.ErrAuth, 0, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, r, u, s := projectFixture()
			tc.setup(r, u)
			got, err := p.UpdateProject(context.Background(), s, 9, model.RenameProjectInput{Name: tc.nameInput, Version: tc.version})
			assertAuthError(t, err, tc.updateErr)
			if r.updated != tc.updates {
				t.Fatal("unexpected update count")
			}
			if err == nil && (got.Name != "next" || got.Version != 4 || got.ID != 9 || got.UserID != 7 || got.SourceCount != r.current.SourceCount || got.ClipCount != r.current.ClipCount) {
				t.Fatalf("bad update %+v", got)
			}
			err = p.DeleteProject(context.Background(), s, 9, model.VersionInput{Version: tc.version})
			assertAuthError(t, err, tc.deleteErr)
			if r.deleted != tc.deletes || r.created != 0 {
				t.Fatal("unexpected delete count")
			}
		})
	}
}
