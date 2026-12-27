package repository_test

import (
	"bytes"
	"context"
	"errors"
	"reeleditor/model"
	"reeleditor/repository"
	"testing"
	"time"
)

func TestSourceRepository(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	ur := repository.NewUserRepository(db)
	pr := repository.NewProjectRepository(db)
	sr := repository.NewSourceRepository(db)
	tx := repository.NewTransaction(db)
	u := model.User{Name: "Tester", Email: "source@example.test", PasswordHash: "test-only", Status: "active", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	must(t, ur.CreateUser(ctx, &u))
	p := model.Project{UserID: u.ID, Name: "first", InitialName: "first", Version: 1, CreateKey: "request-1"}
	q := p
	q.Name = "second"
	q.InitialName = q.Name
	q.CreateKey = "request-2"
	must(t, pr.CreateProject(ctx, &p))
	must(t, pr.CreateProject(ctx, &q))
	until := time.Now().Add(time.Minute)
	s := model.Source{ProjectID: p.ID, RequestKey: "source-01", OriginalName: "sample.mp4", State: "reserved", UploadExpiresAt: &until}
	must(t, sr.CreateSource(ctx, &s))
	other := s
	other.ID = 0
	other.ProjectID = q.ID
	must(t, sr.CreateSource(ctx, &other))
	got, err := sr.GetByKey(ctx, p.ID, s.RequestKey)
	must(t, err)
	if got.ID != s.ID {
		t.Fatal("wrong key scope")
	}
	_, err = sr.GetByKey(ctx, p.ID, "missing")
	wantErr(t, err, model.ErrNotFound)
	_, err = sr.GetSource(ctx, q.ID, s.ID)
	wantErr(t, err, model.ErrNotFound)
	got, err = sr.GetSource(ctx, p.ID, s.ID)
	must(t, err)
	if got.ID != s.ID {
		t.Fatal("wrong source")
	}
	data := []byte("sample bytes")
	must(t, sr.SaveFile(ctx, model.SourceFile{SourceID: s.ID, Data: data}))
	wantErr(t, sr.SaveFile(ctx, model.SourceFile{SourceID: s.ID, Data: []byte("replacement")}), model.ErrUploaded)
	raw, err := sr.GetFile(ctx, s.ID)
	must(t, err)
	if !bytes.Equal(raw, data) {
		t.Fatal("upload overwritten")
	}
	s.State = "ready"
	s.UploadExpiresAt = nil
	d := int64(2_000_000)
	s.DurationUS = &d
	must(t, sr.UpdateSource(ctx, &s))
	got, err = sr.GetSource(ctx, p.ID, s.ID)
	must(t, err)
	if got.State != "ready" || got.UploadExpiresAt != nil || got.DurationUS == nil || *got.DurationUS != d {
		t.Fatalf("wrong source update %+v", got)
	}
	wrong := s
	wrong.ProjectID = q.ID
	wantErr(t, sr.UpdateSource(ctx, &wrong), model.ErrNotFound)
	clips := []model.Clip{{ProjectID: p.ID, Position: 2, SourceID: s.ID, StartUS: 1_000_000, EndUS: 2_000_000}, {ProjectID: p.ID, Position: 1, SourceID: s.ID, StartUS: 0, EndUS: 1_000_000}}
	must(t, tx.Within(ctx, func(c context.Context) error { return sr.ReplaceClips(c, p.ID, clips) }))
	saved, err := sr.GetClips(ctx, p.ID)
	must(t, err)
	if len(saved) != 2 || saved[0].Position != 1 || saved[1].Position != 2 {
		t.Fatal("wrong clip order")
	}
	// 不正な外部キーによるINSERT失敗で旧クリップが復元されることを確認。
	invalid := []model.Clip{{ProjectID: p.ID, Position: 1, SourceID: 0, StartUS: 0, EndUS: 1_000_000}}
	if err := tx.Within(ctx, func(c context.Context) error { return sr.ReplaceClips(c, p.ID, invalid) }); err == nil {
		t.Fatal("invalid FK accepted")
	}
	saved, err = sr.GetClips(ctx, p.ID)
	must(t, err)
	if len(saved) != 2 {
		t.Fatal("rollback lost clips")
	}
	must(t, tx.Within(ctx, func(c context.Context) error { return sr.ReplaceClips(c, p.ID, []model.Clip{}) }))
	saved, err = sr.GetClips(ctx, p.ID)
	must(t, err)
	if saved == nil || len(saved) != 0 {
		t.Fatal("clear failed")
	}
	must(t, sr.DeleteFile(ctx, s.ID))
	_, err = sr.GetFile(ctx, s.ID)
	wantErr(t, err, model.ErrNotFound)
	must(t, sr.DeleteFile(ctx, s.ID))
	s.DeletePending = true
	s.OriginalName = "-"
	s.MediaInfo = model.MediaInfo{}
	must(t, sr.UpdateSource(ctx, &s))
	_, err = sr.GetSource(ctx, p.ID, s.ID)
	wantErr(t, err, model.ErrNotFound)
	got, err = sr.GetForDelete(ctx, p.ID, s.ID)
	must(t, err)
	if !got.DeletePending || got.DurationUS != nil {
		t.Fatal("tombstone not sanitized")
	}
	wantErr(t, sr.UpdateSource(ctx, &s), model.ErrNotFound)
	list, err := sr.GetSources(ctx, p.ID)
	must(t, err)
	if list == nil || len(list) != 0 {
		t.Fatal("deleted source listed")
	}
	list, err = sr.GetSources(ctx, q.ID)
	must(t, err)
	if len(list) != 1 || list[0].ID != other.ID {
		t.Fatal("other project affected")
	}
	// 障害時のエラーを握りつぶさない。専用スキーマ内でのみテーブル名を変更する。
	must(t, db.Exec("ALTER TABLE source_files RENAME TO source_files_unavailable").Error)
	if err := sr.SaveFile(ctx, model.SourceFile{SourceID: other.ID, Data: data}); err == nil || errors.Is(err, model.ErrUploaded) {
		t.Fatalf("unexpected error: %v", err)
	}
	if err := sr.DeleteFile(ctx, other.ID); err == nil {
		t.Fatal("delete failure ignored")
	}
	if _, err := sr.GetFile(ctx, other.ID); err == nil {
		t.Fatal("read failure ignored")
	}
}
