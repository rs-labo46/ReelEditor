package usecase

import (
	"context"
	"errors"
	"testing"
	"time"

	"reeleditor/model"
	"reeleditor/repository"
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
	detailCalls                          int
	written                              model.Project
}

func (r *projectRepoStub) GetAllProjects(_ context.Context, uid uint64) ([]model.Project, error) {
	r.userID = uid
	return r.list, r.listErr
}
func (r *projectRepoStub) GetProjectByID(_ context.Context, uid, id uint64) (model.Project, error) {
	r.detailCalls++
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

// 第4編の詳細取得が素材とクリップを読み込むためのテスト用Repository。
// 詳細取得以外の操作は許可しない。意図しない呼び出しはテストを失敗させる。
type sourceRepoStub struct {
	sources                        []model.Source
	clips                          []model.Clip
	sourcesErr, clipsErr           error
	sourceProjectID, clipProjectID uint64
	sourceCalls, clipCalls         int
}

var _ repository.ISourceRepository = (*sourceRepoStub)(nil)

func (r *sourceRepoStub) GetSources(_ context.Context, pid uint64) ([]model.Source, error) {
	r.sourceCalls++
	r.sourceProjectID = pid
	return r.sources, r.sourcesErr
}
func (r *sourceRepoStub) GetClips(_ context.Context, pid uint64) ([]model.Clip, error) {
	r.clipCalls++
	r.clipProjectID = pid
	return r.clips, r.clipsErr
}
func (*sourceRepoStub) GetSource(context.Context, uint64, uint64) (model.Source, error) {
	panic("unexpected GetSource in project test")
}
func (*sourceRepoStub) GetForDelete(context.Context, uint64, uint64) (model.Source, error) {
	panic("unexpected GetForDelete in project test")
}
func (*sourceRepoStub) GetByKey(context.Context, uint64, string) (model.Source, error) {
	panic("unexpected source GetByKey in project test")
}
func (*sourceRepoStub) CreateSource(context.Context, *model.Source) error {
	panic("unexpected CreateSource in project test")
}
func (*sourceRepoStub) UpdateSource(context.Context, *model.Source) error {
	panic("unexpected UpdateSource in project test")
}
func (*sourceRepoStub) SaveFile(context.Context, model.SourceFile) error {
	panic("unexpected SaveFile in project test")
}
func (*sourceRepoStub) GetFile(context.Context, uint64) ([]byte, error) {
	panic("unexpected GetFile in project test")
}
func (*sourceRepoStub) DeleteFile(context.Context, uint64) error {
	panic("unexpected DeleteFile in project test")
}
func (*sourceRepoStub) Expire(context.Context, time.Time) error {
	panic("unexpected Expire in project test")
}
func (*sourceRepoStub) ReplaceClips(context.Context, uint64, []model.Clip) error {
	panic("unexpected ReplaceClips in project test")
}

func projectFixture() (*projectUsecase, *projectRepoStub, *authRepo, model.Session) {
	s := model.Session{UserID: 7, Version: 2}
	r := &projectRepoStub{current: model.Project{ID: 9, UserID: 7, Name: "before", Version: 3}, keyErr: model.ErrNotFound, list: []model.Project{}}
	sr := &sourceRepoStub{sources: []model.Source{}, clips: []model.Clip{}}
	u := &authRepo{user: model.User{ID: 7, TokenVersion: 2, Status: "active"}}
	return NewProjectUsecase(r, sr, validator.NewProjectValidator(), u, directTx{}).(*projectUsecase), r, u, s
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
	if err != nil || detail.Project.ID != 9 || r.id != 9 || r.userID != s.UserID || detail.Sources == nil || len(detail.Sources) != 0 || detail.Clips == nil || len(detail.Clips) != 0 {
		t.Fatalf("detail=%+v err=%v", detail, err)
	}
	r.listErr = model.ErrUnavailable
	_, err = p.GetAllProjects(ctx, s)
	assertAuthError(t, err, model.ErrUnavailable)
	r.detailErr = model.ErrNotFound
	_, err = p.GetProjectByID(ctx, s, 10)
	assertAuthError(t, err, model.ErrNotFound)
}

// 詳細取得は本人確認後に素材・クリップを取得し、途中の失敗を握りつぶさない。
func TestProjectDetailWithSources(t *testing.T) {
	p, r, _, s := projectFixture()
	sr := p.sr.(*sourceRepoStub)
	r.current.SourceCount = 1
	r.current.ClipCount = 1
	sr.sources = []model.Source{{ID: 11, ProjectID: 9, State: "ready", OriginalName: "sample.mp4"}}
	sr.clips = []model.Clip{{ProjectID: 9, Position: 1, SourceID: 11, StartUS: 0, EndUS: 1_000_000}}
	got, err := p.GetProjectByID(context.Background(), s, 9)
	if err != nil || got.Project.ID != 9 || len(got.Sources) != 1 || len(got.Clips) != 1 || got.Sources[0].ID != 11 || got.Clips[0].SourceID != 11 || got.Clips[0].EndUS != 1_000_000 {
		t.Fatalf("detail=%+v err=%v", got, err)
	}
	if r.userID != s.UserID || sr.sourceProjectID != 9 || sr.clipProjectID != 9 || sr.sourceCalls != 1 || sr.clipCalls != 1 {
		t.Fatal("detail read used wrong scope or call count")
	}
}

func TestProjectDetailFailures(t *testing.T) {
	fail := errors.New("database failure")
	for _, tc := range []struct {
		name                                 string
		setup                                func(*projectUsecase, *projectRepoStub, *sourceRepoStub, *authRepo)
		want                                 error
		projectCalls, sourceCalls, clipCalls int
	}{
		{"revoked", func(_ *projectUsecase, _ *projectRepoStub, _ *sourceRepoStub, u *authRepo) { u.user.TokenVersion++ }, model.ErrAuth, 0, 0, 0},
		{"lock failure", func(_ *projectUsecase, _ *projectRepoStub, _ *sourceRepoStub, u *authRepo) { u.lockErr = fail }, fail, 0, 0, 0},
		{"transaction failure", func(p *projectUsecase, _ *projectRepoStub, _ *sourceRepoStub, _ *authRepo) { p.tx = directTx{fail} }, fail, 0, 0, 0},
		{"not owned or not found", func(_ *projectUsecase, r *projectRepoStub, _ *sourceRepoStub, _ *authRepo) {
			r.detailErr = model.ErrNotFound
		}, model.ErrNotFound, 1, 0, 0},
		{"project failure", func(_ *projectUsecase, r *projectRepoStub, _ *sourceRepoStub, _ *authRepo) { r.detailErr = fail }, fail, 1, 0, 0},
		{"source failure", func(_ *projectUsecase, _ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.sourcesErr = fail }, fail, 1, 1, 0},
		{"clip failure", func(_ *projectUsecase, _ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.clipsErr = fail }, fail, 1, 1, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, r, u, s := projectFixture()
			sr := p.sr.(*sourceRepoStub)
			tc.setup(p, r, sr, u)
			_, err := p.GetProjectByID(context.Background(), s, 9)
			assertAuthError(t, err, tc.want)
			if r.detailCalls != tc.projectCalls || sr.sourceCalls != tc.sourceCalls || sr.clipCalls != tc.clipCalls || r.created != 0 || r.updated != 0 || r.deleted != 0 {
				t.Fatalf("unexpected calls: project=%d source=%d clip=%d", r.detailCalls, sr.sourceCalls, sr.clipCalls)
			}
		})
	}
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
			err = p.DeleteProject(context.Background(), s, 9, model.DeleteProjectInput{Version: tc.version})
			assertAuthError(t, err, tc.deleteErr)
			if r.deleted != tc.deletes || r.created != 0 {
				t.Fatal("unexpected delete count")
			}
		})
	}
}

func TestProjectDeleteContents(t *testing.T) {
	p, r, u, s := projectFixture()
	r.current.SourceCount, r.current.ClipCount = 2, 1
	ctx := context.Background()
	in := model.DeleteProjectInput{Version: 3, DeleteContents: true}
	assertAuthError(t, p.DeleteProject(ctx, s, 9, model.DeleteProjectInput{Version: 2, DeleteContents: true}), model.ErrConflict)
	assertAuthError(t, p.DeleteProject(ctx, s, 9, model.DeleteProjectInput{Version: 3}), model.ErrNotEmpty)
	if r.deleted != 0 {
		t.Fatal("unexpected delete")
	}
	u.user.TokenVersion++
	assertAuthError(t, p.DeleteProject(ctx, s, 9, in), model.ErrAuth)
	u.user.TokenVersion--
	if r.deleted != 0 {
		t.Fatal("revoked user deleted project")
	}
	if err := p.DeleteProject(ctx, s, 9, in); err != nil {
		t.Fatal(err)
	}
	if r.deleted != 1 || r.written.ID != 9 || r.written.UserID != s.UserID {
		t.Fatal("wrong delete target")
	}
}
