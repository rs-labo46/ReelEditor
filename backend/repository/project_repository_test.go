package repository_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/usecase"
	"reeleditor/validator"
)

func TestProjectRepository(t *testing.T) {
	conn := testDB(t)
	ctx := context.Background()
	ur := repository.NewUserRepository(conn)
	pr := repository.NewProjectRepository(conn)
	tx := repository.NewTransaction(conn)
	u := model.User{Name: "Owner", Email: "owner@example.test", PasswordHash: "test-only", Status: "active", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	other := u
	other.Email = "other@example.test"
	must(t, ur.CreateUser(ctx, &u))
	must(t, ur.CreateUser(ctx, &other))
	list, err := pr.GetAllProjects(ctx, u.ID)
	must(t, err)
	if list == nil || len(list) != 0 {
		t.Fatal("expected non-nil empty list")
	}
	a := model.Project{UserID: u.ID, Name: "first", InitialName: "first", Version: 1, CreateKey: "same-key", SourceCount: 1, ClipCount: 1}
	b := model.Project{UserID: u.ID, Name: "second", InitialName: "second", Version: 1, CreateKey: "second-key"}
	c := a
	c.UserID = other.ID
	must(t, pr.CreateProject(ctx, &a))
	must(t, pr.CreateProject(ctx, &b))
	must(t, pr.CreateProject(ctx, &c))
	list, err = pr.GetAllProjects(ctx, u.ID)
	must(t, err)
	if len(list) != 2 || list[0].ID != a.ID || list[1].ID != b.ID {
		t.Fatalf("wrong owner/order: %+v", list)
	}
	_, err = pr.GetProjectByID(ctx, other.ID, a.ID)
	wantErr(t, err, model.ErrNotFound)
	got, err := pr.GetByKey(ctx, other.ID, a.CreateKey)
	must(t, err)
	if got.ID != c.ID {
		t.Fatal("key is not owner scoped")
	}
	_, err = pr.GetByKey(ctx, u.ID, "missing-key")
	wantErr(t, err, model.ErrNotFound)
	a.Name = "renamed"
	a.Version = 2
	a.SourceCount = 0
	a.ClipCount = 0
	must(t, pr.UpdateProject(ctx, &a))
	got, err = pr.GetProjectByID(ctx, u.ID, a.ID)
	must(t, err)
	if got.Name != a.Name || got.Version != 2 || got.SourceCount != 0 || got.ClipCount != 0 || got.InitialName != "first" {
		t.Fatalf("bad update %+v", got)
	}
	wrong := a
	wrong.UserID = other.ID
	wrong.Name = "not mine"
	wantErr(t, pr.UpdateProject(ctx, &wrong), model.ErrNotFound)
	rollback := errors.New("rollback project update")
	wantErr(t, tx.Within(ctx, func(c context.Context) error {
		p := a
		p.Name = "rollback"
		if err := pr.UpdateProject(c, &p); err != nil {
			return err
		}
		return rollback
	}), rollback)
	got, err = pr.GetProjectByID(ctx, u.ID, a.ID)
	must(t, err)
	if got.Name != "renamed" {
		t.Fatal("update escaped transaction")
	}
	must(t, pr.DeleteProject(ctx, a))
	_, err = pr.GetProjectByID(ctx, u.ID, a.ID)
	wantErr(t, err, model.ErrNotFound)
	got, err = pr.GetByKey(ctx, u.ID, a.CreateKey)
	must(t, err)
	if got.RemovedAt == nil || got.Name != "-" || got.InitialName != "-" {
		t.Fatalf("missing tombstone: %+v", got)
	}
	wantErr(t, pr.UpdateProject(ctx, &a), model.ErrNotFound)
	list, err = pr.GetAllProjects(ctx, u.ID)
	must(t, err)
	if len(list) != 1 || list[0].ID != b.ID {
		t.Fatal("removed project still listed")
	}
	duplicate := a
	duplicate.ID = 0
	duplicate.RemovedAt = nil
	if err := pr.CreateProject(ctx, &duplicate); err == nil {
		t.Fatal("deleted create key reused")
	}
	// 第4編の外部キーを壊さず、隔離スキーマ内でテーブル名を変更してDB障害を再現する。
	must(t, conn.Exec("ALTER TABLE projects RENAME TO projects_unavailable").Error)
	_, err = pr.GetAllProjects(ctx, u.ID)
	if err == nil {
		t.Fatal("list failure lost")
	}
	_, err = pr.GetProjectByID(ctx, u.ID, a.ID)
	if err == nil || errors.Is(err, model.ErrNotFound) {
		t.Fatal("database failure lost")
	}
	if err = pr.UpdateProject(ctx, &a); err == nil || errors.Is(err, model.ErrNotFound) {
		t.Fatal("update failure lost")
	}
}

func TestProjectConcurrentCreateAndRename(t *testing.T) {
	conn := testDB(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	ur := repository.NewUserRepository(conn)
	u := model.User{Name: "Owner", Email: "owner@example.test", PasswordHash: "test-only", Status: "active", CreatedAt: time.Now(), UpdatedAt: time.Now()}
	must(t, ur.CreateUser(ctx, &u))
	pu := usecase.NewProjectUsecase(repository.NewProjectRepository(conn), repository.NewSourceRepository(conn), validator.NewProjectValidator(), ur, repository.NewTransaction(conn))
	s := model.Session{UserID: u.ID, Version: u.TokenVersion}
	type result struct {
		p       model.Project
		created bool
		err     error
	}
	results := make(chan result, 4)
	start := make(chan struct{})
	for i := 0; i < 4; i++ {
		go func(i int) {
			<-start
			p, created, err := pu.CreateProject(ctx, s, model.CreateProjectInput{Name: "project", CreateKey: fmt.Sprintf("request-%d", i)})
			results <- result{p, created, err}
		}(i)
	}
	close(start)
	successes, limited := 0, 0
	var first model.Project
	for i := 0; i < 4; i++ {
		r := <-results
		if r.err == nil && r.created {
			successes++
			first = r.p
		} else if errors.Is(r.err, model.ErrLimit) {
			limited++
		} else {
			t.Fatalf("unexpected create result %+v", r)
		}
	}
	if successes != 2 || limited != 2 {
		t.Fatalf("created=%d limited=%d", successes, limited)
	}
	list, err := pu.GetAllProjects(ctx, s)
	must(t, err)
	if list.UsedSlots != 2 {
		t.Fatal("concurrent limit exceeded")
	}
	// 同じキーは上限到達後も同一IDに解決される。
	p, created, err := pu.CreateProject(ctx, s, model.CreateProjectInput{Name: first.InitialName, CreateKey: first.CreateKey})
	must(t, err)
	if created || p.ID != first.ID {
		t.Fatal("replay inserted new row")
	}
	updates := make(chan error, 2)
	gate := make(chan struct{})
	for _, name := range []string{"rename A", "rename B"} {
		go func(name string) {
			<-gate
			_, err := pu.UpdateProject(ctx, s, first.ID, model.RenameProjectInput{Name: name, Version: 1})
			updates <- err
		}(name)
	}
	close(gate)
	ok, conflict := 0, 0
	for i := 0; i < 2; i++ {
		err := <-updates
		if err == nil {
			ok++
		} else if errors.Is(err, model.ErrConflict) {
			conflict++
		} else {
			t.Fatal(err)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Fatal("stale update was not rejected")
	}
	detail, err := pu.GetProjectByID(ctx, s, first.ID)
	must(t, err)
	if detail.Project.Version != 2 || detail.Sources == nil || len(detail.Sources) != 0 || detail.Clips == nil || len(detail.Clips) != 0 {
		t.Fatal("wrong final version or empty detail")
	}
	must(t, pu.DeleteProject(ctx, s, first.ID, model.DeleteProjectInput{Version: 2}))
	_, _, err = pu.CreateProject(ctx, s, model.CreateProjectInput{Name: first.InitialName, CreateKey: first.CreateKey})
	wantErr(t, err, model.ErrKey)
}

// 動画本体を含む削除の途中でDBが失敗した場合も、すべてのデータを保持する。
func TestProjectDeleteContentsRollback(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	ur := repository.NewUserRepository(db)
	pr := repository.NewProjectRepository(db)
	sr := repository.NewSourceRepository(db)
	pu := usecase.NewProjectUsecase(pr, sr, validator.NewProjectValidator(), ur, repository.NewTransaction(db))
	u := model.User{Name: "Owner", Email: "delete@example.test", PasswordHash: "test-only", Status: "active"}
	must(t, ur.CreateUser(ctx, &u))
	session := model.Session{UserID: u.ID, Version: u.TokenVersion}
	p, _, err := pu.CreateProject(ctx, session, model.CreateProjectInput{Name: "delete", CreateKey: "delete-key"})
	must(t, err)
	keep, _, err := pu.CreateProject(ctx, session, model.CreateProjectInput{Name: "keep", CreateKey: "keep-key"})
	must(t, err)
	src := model.Source{ProjectID: p.ID, RequestKey: "source-key", OriginalName: "video.mp4", State: "ready"}
	must(t, sr.CreateSource(ctx, &src))
	must(t, sr.SaveFile(ctx, model.SourceFile{SourceID: src.ID, Data: []byte("video")}))
	old := model.Source{ProjectID: p.ID, RequestKey: "old-key", OriginalName: "old.mp4", State: "expired", DeletePending: true}
	must(t, sr.CreateSource(ctx, &old))
	must(t, sr.SaveFile(ctx, model.SourceFile{SourceID: old.ID, Data: []byte("old")}))
	other := model.Source{ProjectID: keep.ID, RequestKey: "other-key", OriginalName: "keep.mp4", State: "ready"}
	must(t, sr.CreateSource(ctx, &other))
	must(t, sr.SaveFile(ctx, model.SourceFile{SourceID: other.ID, Data: []byte("keep")}))
	must(t, sr.ReplaceClips(ctx, p.ID, []model.Clip{{ProjectID: p.ID, SourceID: src.ID, Position: 1, EndUS: 1000000, CropX: 5000, CropY: 5000}}))
	p.SourceCount, p.ClipCount = 1, 1
	must(t, pr.UpdateProject(ctx, &p))
	must(t, db.Exec(`CREATE FUNCTION refuse_source_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END; $$`).Error)
	must(t, db.Exec(`CREATE TRIGGER refuse_source_delete BEFORE DELETE ON sources FOR EACH ROW EXECUTE FUNCTION refuse_source_delete()`).Error)
	in := model.DeleteProjectInput{Version: p.Version, DeleteContents: true}
	if err := pu.DeleteProject(ctx, session, p.ID, in); err == nil {
		t.Fatal("expected DB failure")
	}
	detail, err := pu.GetProjectByID(ctx, session, p.ID)
	must(t, err)
	if len(detail.Clips) != 1 || len(detail.Sources) != 1 {
		t.Fatal("rollback lost editing data")
	}
	for _, id := range []uint64{src.ID, old.ID} {
		_, err := sr.GetFile(ctx, id)
		must(t, err)
	}
	must(t, db.Exec(`DROP TRIGGER refuse_source_delete ON sources`).Error)
	must(t, pu.DeleteProject(ctx, session, p.ID, in))
	var count int64
	must(t, db.Model(&model.Source{}).Where("project_id = ?", p.ID).Count(&count).Error)
	if count != 0 {
		t.Fatal("source rows retained")
	}
	for _, id := range []uint64{src.ID, old.ID} {
		_, err := sr.GetFile(ctx, id)
		wantErr(t, err, model.ErrNotFound)
	}
	clips, err := sr.GetClips(ctx, p.ID)
	must(t, err)
	if len(clips) != 0 {
		t.Fatal("clips retained")
	}
	kept, err := sr.GetFile(ctx, other.ID)
	must(t, err)
	if string(kept) != "keep" {
		t.Fatal("other project's bytes changed")
	}
	tomb, err := pr.GetByKey(ctx, u.ID, p.CreateKey)
	must(t, err)
	if tomb.RemovedAt == nil || tomb.SourceCount != 0 || tomb.ClipCount != 0 {
		t.Fatal("invalid tombstone")
	}
	_, _, err = pu.CreateProject(ctx, session, model.CreateProjectInput{Name: "delete", CreateKey: "delete-key"})
	wantErr(t, err, model.ErrKey)
	_, _, err = pu.CreateProject(ctx, session, model.CreateProjectInput{Name: "new", CreateKey: "new-key-1"})
	must(t, err)
}
