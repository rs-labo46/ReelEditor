package usecase

import (
	"context"
	"errors"
	"strings"
	"testing"

	"reeleditor/model"
)

func TestGetForExport(t *testing.T) {
	fail := errors.New("database failure")
	for _, tc := range []struct {
		name    string
		version uint64
		setup   func(*projectRepoStub, *sourceRepoStub, *authRepo)
		want    error
	}{
		{"ready", 3, func(*projectRepoStub, *sourceRepoStub, *authRepo) {}, nil},
		{"stale", 2, func(*projectRepoStub, *sourceRepoStub, *authRepo) {}, model.ErrConflict},
		{"empty", 3, func(r *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { r.current.ClipCount = 0; sr.clips = nil }, model.ErrExport},
		{"count mismatch", 3, func(r *projectRepoStub, _ *sourceRepoStub, _ *authRepo) { r.current.ClipCount = 2 }, model.ErrExport},
		{"missing source", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.sources = nil }, model.ErrExport},
		{"reserved", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.sources[0].State = "reserved" }, model.ErrExport},
		{"invalid", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.sources[0].State = "invalid" }, model.ErrExport},
		{"deleted", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.sources[0].DeletePending = true }, model.ErrExport},
		{"missing hash", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.sources[0].SHA256 = nil }, model.ErrExport},
		{"unused source", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) {
			sr.sources = append(sr.sources, model.Source{ID: 12, State: "invalid"})
		}, nil},
		{"not owned", 3, func(r *projectRepoStub, _ *sourceRepoStub, _ *authRepo) { r.detailErr = model.ErrNotFound }, model.ErrNotFound},
		{"revoked", 3, func(_ *projectRepoStub, _ *sourceRepoStub, u *authRepo) { u.user.TokenVersion++ }, model.ErrAuth},
		{"db failure", 3, func(_ *projectRepoStub, sr *sourceRepoStub, _ *authRepo) { sr.clipsErr = fail }, fail},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p, r, u, s := projectFixture()
			sr := p.sr.(*sourceRepoStub)
			hash := strings.Repeat("a", 64)
			r.current.ClipCount = 1
			sr.sources = []model.Source{{ID: 11, ProjectID: 9, State: "ready", MediaInfo: model.MediaInfo{SHA256: &hash}}}
			sr.clips = []model.Clip{{ProjectID: 9, SourceID: 11, StartUS: 0, EndUS: 1000000}}
			tc.setup(r, sr, u)
			got, err := p.GetForExport(context.Background(), s, 9, tc.version)
			assertAuthError(t, err, tc.want)
			if tc.want == nil && (got.Project.ID != 9 || got.Project.Version != 3 || len(got.Clips) != 1 || got.Clips[0].SourceID != 11 || r.userID != s.UserID || sr.sourceProjectID != 9 || sr.clipProjectID != 9) {
				t.Fatalf("wrong detail: %+v", got)
			}
			if r.created != 0 || r.updated != 0 || r.deleted != 0 {
				t.Fatal("export check must not write projects")
			}
		})
	}
}
