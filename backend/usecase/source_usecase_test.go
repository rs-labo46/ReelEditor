package usecase

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/validator"
	"testing"
	"time"
)

// State and failure injection are local to each test. Transaction rollback is tested with PostgreSQL.
type mediaRepoTest struct {
	sources map[uint64]model.Source
	files   map[uint64][]byte
	clips   []model.Clip
	calls   map[string]int
	fail    string
	failure error
}

var _ repository.ISourceRepository = (*mediaRepoTest)(nil)

func (r *mediaRepoTest) hit(op string) error {
	r.calls[op]++
	if r.fail == op {
		return r.failure
	}
	return nil
}
func (r *mediaRepoTest) GetSources(_ context.Context, p uint64) ([]model.Source, error) {
	if e := r.hit("list"); e != nil {
		return nil, e
	}
	out := []model.Source{}
	for _, s := range r.sources {
		if s.ProjectID == p && !s.DeletePending {
			out = append(out, s)
		}
	}
	return out, nil
}
func (r *mediaRepoTest) GetForDelete(_ context.Context, p, id uint64) (model.Source, error) {
	if e := r.hit("get-delete"); e != nil {
		return model.Source{}, e
	}
	s, ok := r.sources[id]
	if !ok || s.ProjectID != p {
		return model.Source{}, model.ErrNotFound
	}
	return s, nil
}
func (r *mediaRepoTest) GetSource(c context.Context, p, id uint64) (model.Source, error) {
	if e := r.hit("get"); e != nil {
		return model.Source{}, e
	}
	s, e := r.GetForDelete(c, p, id)
	if e == nil && s.DeletePending {
		return model.Source{}, model.ErrNotFound
	}
	return s, e
}
func (r *mediaRepoTest) GetByKey(_ context.Context, p uint64, k string) (model.Source, error) {
	if e := r.hit("key"); e != nil {
		return model.Source{}, e
	}
	for _, s := range r.sources {
		if s.ProjectID == p && s.RequestKey == k {
			return s, nil
		}
	}
	return model.Source{}, model.ErrNotFound
}
func (r *mediaRepoTest) CreateSource(_ context.Context, s *model.Source) error {
	if e := r.hit("create"); e != nil {
		return e
	}
	s.ID = uint64(100 + len(r.sources))
	r.sources[s.ID] = *s
	return nil
}
func (r *mediaRepoTest) UpdateSource(_ context.Context, s *model.Source) error {
	if e := r.hit("update"); e != nil {
		return e
	}
	r.sources[s.ID] = *s
	return nil
}
func (r *mediaRepoTest) SaveFile(_ context.Context, f model.SourceFile) error {
	if e := r.hit("save-file"); e != nil {
		return e
	}
	if _, ok := r.files[f.SourceID]; ok {
		return model.ErrUploaded
	}
	r.files[f.SourceID] = append([]byte(nil), f.Data...)
	return nil
}
func (r *mediaRepoTest) GetFile(_ context.Context, id uint64) ([]byte, error) {
	if e := r.hit("file"); e != nil {
		return nil, e
	}
	b, ok := r.files[id]
	if !ok {
		return nil, model.ErrNotFound
	}
	return b, nil
}
func (r *mediaRepoTest) DeleteFile(_ context.Context, id uint64) error {
	if e := r.hit("delete-file"); e != nil {
		return e
	}
	delete(r.files, id)
	return nil
}
func (r *mediaRepoTest) Expire(context.Context, time.Time) error {
	panic("unexpected background cleanup")
}
func (r *mediaRepoTest) GetClips(_ context.Context, _ uint64) ([]model.Clip, error) {
	return r.clips, r.hit("clips")
}
func (r *mediaRepoTest) ReplaceClips(_ context.Context, _ uint64, c []model.Clip) error {
	if e := r.hit("replace"); e != nil {
		return e
	}
	r.clips = c
	return nil
}

type probeTest struct {
	info  model.MediaInfo
	err   error
	calls int
	input []byte
	after func()
}

func (p *probeTest) Inspect(_ context.Context, b []byte) (model.MediaInfo, error) {
	p.calls++
	p.input = append([]byte(nil), b...)
	if p.after != nil {
		p.after()
	}
	return p.info, p.err
}
func testPtr[T int | int64](v T) *T { return &v }
func mediaFixture() (*sourceUsecase, *mediaRepoTest, *projectRepoStub, *authRepo, *probeTest, model.Session) {
	_, pr, ur, s := projectFixture()
	r := &mediaRepoTest{sources: map[uint64]model.Source{}, files: map[uint64][]byte{}, calls: map[string]int{}}
	m := &probeTest{info: model.MediaInfo{DurationUS: testPtr(int64(2_000_000))}}
	u := NewSourceUsecase(r, pr, ur, directTx{}, validator.NewSourceValidator(), m, "http://localhost:3000", []byte("test-only-media-key")).(*sourceUsecase)
	return u, r, pr, ur, m, s
}
func addMedia(r *mediaRepoTest, id uint64, state string) model.Source {
	end := time.Now().Add(time.Minute)
	s := model.Source{ID: id, ProjectID: 9, RequestKey: fmt.Sprintf("source-%d", id), OriginalName: "sample.mp4", State: state, UploadExpiresAt: &end, MediaInfo: model.MediaInfo{DurationUS: testPtr(int64(2_000_000))}}
	r.sources[id] = s
	return s
}
func mediaToken(t *testing.T, l model.Link) string {
	t.Helper()
	u, err := url.Parse(l.URL)
	if err != nil || u.Host != "localhost:3000" || u.Query().Get("token") == "" {
		t.Fatalf("invalid link %+v", l)
	}
	return u.Query().Get("token")
}
func assertMediaErr(t *testing.T, got, want error) {
	t.Helper()
	if !errors.Is(got, want) {
		t.Fatalf("got %v want %v", got, want)
	}
}
func TestSourceReserve(t *testing.T) {
	ctx := context.Background()
	in := model.ReserveInput{RequestKey: "source-01", OriginalName: "sample.mp4"}
	u, r, p, _, _, s := mediaFixture()
	got, created, err := u.Reserve(ctx, s, 9, in)
	assertMediaErr(t, err, nil)
	if !created || got.Source.ID == 0 || got.Source.State != "reserved" || got.Upload == nil || got.Upload.Method != "PUT" || len(got.Upload.Headers) != 1 || got.Upload.Headers[0] != (model.Header{Name: "Content-Type", Value: "video/mp4"}) || p.written.SourceCount != 1 || p.written.Version != 3 {
		t.Fatalf("bad reserve %+v", got)
	}
	mediaToken(t, got.Upload.Link)
	p.current = p.written
	again, created, err := u.Reserve(ctx, s, 9, in)
	assertMediaErr(t, err, nil)
	if created || again.Source.ID != got.Source.ID || r.calls["create"] != 1 || p.updated != 1 {
		t.Fatal("duplicate reservation")
	}
	in.OriginalName = "other.mp4"
	_, _, err = u.Reserve(ctx, s, 9, in)
	assertMediaErr(t, err, model.ErrKey)
}
func TestSourceReserveFailures(t *testing.T) {
	ctx := context.Background()
	failure := errors.New("db failure")
	for _, tc := range []struct {
		name    string
		setup   func(*mediaRepoTest, *projectRepoStub, *authRepo, *model.ReserveInput)
		want    error
		creates int
	}{
		{"invalid", func(_ *mediaRepoTest, _ *projectRepoStub, _ *authRepo, i *model.ReserveInput) {
			i.OriginalName = "bad.exe"
		}, model.ErrInvalid, 0},
		{"revoked", func(_ *mediaRepoTest, _ *projectRepoStub, a *authRepo, _ *model.ReserveInput) { a.user.TokenVersion++ }, model.ErrAuth, 0},
		{"not owned", func(_ *mediaRepoTest, p *projectRepoStub, _ *authRepo, _ *model.ReserveInput) {
			p.detailErr = model.ErrNotFound
		}, model.ErrNotFound, 0},
		{"key failure", func(r *mediaRepoTest, _ *projectRepoStub, _ *authRepo, _ *model.ReserveInput) {
			r.fail = "key"
			r.failure = failure
		}, failure, 0},
		{"limit", func(r *mediaRepoTest, p *projectRepoStub, _ *authRepo, _ *model.ReserveInput) {
			p.current.SourceCount = 3
			for _, id := range []uint64{1, 2, 3} {
				addMedia(r, id, "ready")
			}
		}, model.ErrSourceLimit, 0},
		{"list failure", func(r *mediaRepoTest, p *projectRepoStub, _ *authRepo, _ *model.ReserveInput) {
			p.current.SourceCount = 3
			r.fail = "list"
			r.failure = failure
		}, failure, 0},
		{"create failure", func(r *mediaRepoTest, _ *projectRepoStub, _ *authRepo, _ *model.ReserveInput) {
			r.fail = "create"
			r.failure = failure
		}, failure, 1},
		{"project failure", func(_ *mediaRepoTest, p *projectRepoStub, _ *authRepo, _ *model.ReserveInput) { p.writeErr = failure }, failure, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r, p, a, _, s := mediaFixture()
			in := model.ReserveInput{RequestKey: "source-01", OriginalName: "sample.mp4"}
			tc.setup(r, p, a, &in)
			_, _, err := u.Reserve(ctx, s, 9, in)
			assertMediaErr(t, err, tc.want)
			if r.calls["create"] != tc.creates || r.calls["save-file"] != 0 {
				t.Fatal("unexpected write")
			}
		})
	}
}
func TestSourceReclaim(t *testing.T) {
	u, r, p, _, _, s := mediaFixture()
	ctx := context.Background()
	p.current.SourceCount = 3
	addMedia(r, 1, "ready")
	addMedia(r, 2, "invalid")
	old := addMedia(r, 3, "reserved")
	past := time.Now().Add(-time.Minute)
	old.UploadExpiresAt = &past
	r.sources[3] = old
	r.files[2] = []byte("invalid")
	r.files[3] = []byte("partial")
	got, created, err := u.Reserve(ctx, s, 9, model.ReserveInput{RequestKey: "source-new", OriginalName: "sample.mp4"})
	assertMediaErr(t, err, nil)
	if !created || got.Upload == nil || p.written.SourceCount != 2 || r.sources[1].DeletePending || !r.sources[2].DeletePending || !r.sources[3].DeletePending || len(r.files) != 0 {
		t.Fatal("reclaim failed")
	}
	p.current = p.written
	_, _, err = u.Reserve(ctx, s, 9, model.ReserveInput{RequestKey: old.RequestKey, OriginalName: old.OriginalName})
	assertMediaErr(t, err, model.ErrKey)
}
func TestSourceComplete(t *testing.T) {
	failure := errors.New("inspection service failed")
	for _, tc := range []struct {
		name      string
		setup     func(*mediaRepoTest, *probeTest, *authRepo)
		wantState string
		want      error
		probes    int
	}{
		{"before upload", func(r *mediaRepoTest, _ *probeTest, _ *authRepo) { delete(r.files, 1) }, "reserved", nil, 0},
		{"ready", func(*mediaRepoTest, *probeTest, *authRepo) {}, "ready", nil, 1},
		{"invalid", func(_ *mediaRepoTest, m *probeTest, _ *authRepo) { m.err = model.ErrMedia }, "invalid", nil, 1},
		{"service failure", func(_ *mediaRepoTest, m *probeTest, _ *authRepo) { m.err = failure }, "reserved", failure, 1},
		{"expired", func(r *mediaRepoTest, _ *probeTest, _ *authRepo) {
			s := r.sources[1]
			s.UploadExpiresAt = nil
			r.sources[1] = s
		}, "expired", nil, 0},
		{"already ready", func(r *mediaRepoTest, _ *probeTest, _ *authRepo) {
			s := r.sources[1]
			s.State = "ready"
			r.sources[1] = s
		}, "ready", nil, 0},
		{"file failure", func(r *mediaRepoTest, _ *probeTest, _ *authRepo) { r.fail = "file"; r.failure = failure }, "reserved", failure, 0},
		{"revoked during inspection", func(_ *mediaRepoTest, m *probeTest, a *authRepo) { m.after = func() { a.user.TokenVersion++ } }, "reserved", model.ErrAuth, 1},
		{"expired during inspection", func(r *mediaRepoTest, m *probeTest, _ *authRepo) {
			m.after = func() { s := r.sources[1]; s.UploadExpiresAt = nil; r.sources[1] = s }
		}, "expired", nil, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r, _, a, m, s := mediaFixture()
			addMedia(r, 1, "reserved")
			r.files[1] = []byte("test bytes")
			tc.setup(r, m, a)
			got, err := u.Complete(context.Background(), s, 9, 1)
			assertMediaErr(t, err, tc.want)
			if got.State != tc.wantState || m.calls != tc.probes {
				t.Fatalf("wrong state=%s probes=%d", got.State, m.calls)
			}
			if tc.probes > 0 && !bytes.Equal(m.input, []byte("test bytes")) {
				t.Fatal("wrong bytes inspected")
			}
			if tc.wantState == "invalid" && (got.FailureCode == nil || *got.FailureCode != model.ErrMedia.Code || len(r.files) != 0) {
				t.Fatal("invalid file retained")
			}
			if tc.name == "ready" && (got.UploadExpiresAt != nil || got.DurationUS == nil || len(r.files) != 1) {
				t.Fatal("ready metadata/file missing")
			}
			if tc.want != nil && r.calls["update"] != 0 {
				t.Fatal("failed inspection committed")
			}
		})
	}
}
func mediaEdit(version uint64) model.EditInput {
	return model.EditInput{Version: version, Clips: []model.ClipInput{{SourceID: 1, StartUS: testPtr(int64(0)), EndUS: testPtr(int64(1_000_000)), CropX: testPtr(5000), CropY: testPtr(5000)}}}
}
func TestSourceSaveEdit(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name    string
		version uint64
		setup   func(*mediaRepoTest, *projectRepoStub, *model.EditInput)
		want    error
		writes  int
	}{
		{"save", 3, func(*mediaRepoTest, *projectRepoStub, *model.EditInput) {}, nil, 1}, {"clear", 3, func(_ *mediaRepoTest, _ *projectRepoStub, i *model.EditInput) { i.Clips = []model.ClipInput{} }, nil, 1}, {"zero version", 0, func(*mediaRepoTest, *projectRepoStub, *model.EditInput) {}, model.ErrInvalid, 0}, {"stale", 2, func(*mediaRepoTest, *projectRepoStub, *model.EditInput) {}, model.ErrConflict, 0}, {"unknown source", 3, func(_ *mediaRepoTest, _ *projectRepoStub, i *model.EditInput) { i.Clips[0].SourceID = 99 }, model.ErrInvalid, 0}, {"list failure", 3, func(r *mediaRepoTest, _ *projectRepoStub, _ *model.EditInput) {
			r.fail = "list"
			r.failure = model.ErrUnavailable
		}, model.ErrUnavailable, 0}, {"replace failure", 3, func(r *mediaRepoTest, _ *projectRepoStub, _ *model.EditInput) {
			r.fail = "replace"
			r.failure = model.ErrUnavailable
		}, model.ErrUnavailable, 1}, {"project failure", 3, func(_ *mediaRepoTest, p *projectRepoStub, _ *model.EditInput) { p.writeErr = model.ErrUnavailable }, model.ErrUnavailable, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			u, r, p, _, _, s := mediaFixture()
			addMedia(r, 1, "ready")
			in := mediaEdit(tc.version)
			tc.setup(r, p, &in)
			got, err := u.SaveEdit(ctx, s, 9, in)
			assertMediaErr(t, err, tc.want)
			if r.calls["replace"] != tc.writes {
				t.Fatal("unexpected clip write")
			}
			if err == nil && (got.Project.Version != 4 || got.Project.ClipCount != len(in.Clips) || len(got.Clips) != len(in.Clips) || p.written.Version != 4) {
				t.Fatalf("bad save %+v", got)
			}
		})
	}
}
func TestSourceDelete(t *testing.T) {
	ctx := context.Background()
	u, r, p, _, _, s := mediaFixture()
	p.current.SourceCount = 1
	addMedia(r, 1, "ready")
	r.files[1] = []byte("data")
	r.clips = []model.Clip{{SourceID: 1}}
	_, err := u.DeleteSource(ctx, s, 9, 1, 3)
	assertMediaErr(t, err, model.ErrSourceUsed)
	if r.calls["delete-file"] != 0 {
		t.Fatal("in-use file deleted")
	}
	r.clips = nil
	_, err = u.DeleteSource(ctx, s, 9, 1, 0)
	assertMediaErr(t, err, model.ErrInvalid)
	_, err = u.DeleteSource(ctx, s, 9, 1, 2)
	assertMediaErr(t, err, model.ErrConflict)
	v, err := u.DeleteSource(ctx, s, 9, 1, 3)
	assertMediaErr(t, err, nil)
	if v != 4 || p.written.SourceCount != 0 || !r.sources[1].DeletePending || r.sources[1].OriginalName != "-" || r.sources[1].DurationUS != nil || len(r.files) != 0 {
		t.Fatal("delete not sanitized")
	}
	p.current = p.written
	v, err = u.DeleteSource(ctx, s, 9, 1, 4)
	assertMediaErr(t, err, nil)
	if v != 4 || p.updated != 1 {
		t.Fatal("repeated deletion changed counts")
	}
	_, err = u.GetSource(ctx, s, 9, 1)
	assertMediaErr(t, err, model.ErrNotFound)
}

func TestSourceWriteFailures(t *testing.T) {
	ctx := context.Background()
	fail := errors.New("write failure")
	for _, op := range []string{"get-delete", "clips", "delete-file", "update", "project"} {
		t.Run("delete/"+op, func(t *testing.T) {
			u, r, p, _, _, s := mediaFixture()
			p.current.SourceCount = 1
			addMedia(r, 1, "ready")
			r.files[1] = []byte("sample")
			r.failure = fail
			r.fail = op
			if op == "project" {
				p.writeErr = fail
			}
			_, err := u.DeleteSource(ctx, s, 9, 1, 3)
			assertMediaErr(t, err, fail)
			if op != "project" && p.updated != 0 {
				t.Fatal("project updated after failure")
			}
			if (op == "get-delete" || op == "clips") && r.calls["delete-file"] != 0 {
				t.Fatal("file deleted before authorization checks completed")
			}
		})
	}
	for _, op := range []string{"delete-file", "update"} {
		t.Run("complete/"+op, func(t *testing.T) {
			u, r, _, _, m, s := mediaFixture()
			addMedia(r, 1, "reserved")
			r.files[1] = []byte("invalid")
			m.err = model.ErrMedia
			r.fail = op
			r.failure = fail
			_, err := u.Complete(ctx, s, 9, 1)
			assertMediaErr(t, err, fail)
			if r.sources[1].State != "reserved" {
				t.Fatal("failed update persisted")
			}
		})
	}
	t.Run("reserve reclaim failure", func(t *testing.T) {
		u, r, p, _, _, s := mediaFixture()
		p.current.SourceCount = 3
		addMedia(r, 1, "invalid")
		r.fail = "delete-file"
		r.failure = fail
		_, _, err := u.Reserve(ctx, s, 9, model.ReserveInput{RequestKey: "source-new", OriginalName: "a.mp4"})
		assertMediaErr(t, err, fail)
		if r.calls["create"] != 0 || p.updated != 0 {
			t.Fatal("reservation continued after failed reclaim")
		}
	})
	t.Run("replay expired", func(t *testing.T) {
		u, r, p, _, _, s := mediaFixture()
		src := addMedia(r, 1, "reserved")
		src.UploadExpiresAt = nil
		r.sources[1] = src
		got, created, err := u.Reserve(ctx, s, 9, model.ReserveInput{RequestKey: src.RequestKey, OriginalName: src.OriginalName})
		assertMediaErr(t, err, nil)
		if created || got.Upload != nil || got.Source.State != "expired" || p.updated != 0 {
			t.Fatal("expired reservation issued a new upload link")
		}
	})
	t.Run("source changes during inspection", func(t *testing.T) {
		u, r, _, _, m, s := mediaFixture()
		addMedia(r, 1, "reserved")
		r.files[1] = []byte("sample")
		m.after = func() { src := r.sources[1]; src.State = "ready"; r.sources[1] = src }
		got, err := u.Complete(ctx, s, 9, 1)
		assertMediaErr(t, err, nil)
		if got.State != "ready" || r.calls["update"] != 0 {
			t.Fatal("second completion overwrote ready source")
		}
	})
}
