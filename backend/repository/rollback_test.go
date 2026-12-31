package repository_test

import (
	"errors"
	"testing"

	"reeleditor/model"
	"reeleditor/repository"
)

// 削除の途中でどのテーブルに障害が起きても、保存済みの編集と元動画を残す。
func TestProjectDeleteRollback(t *testing.T) {
	db := testDB(t)
	ctx := t.Context()
	ur := repository.NewUserRepository(db)
	pr := repository.NewProjectRepository(db)
	sr := repository.NewSourceRepository(db)
	user := model.User{Name: "テスト", Email: "rollback@example.test", PasswordHash: "test-only", Status: "active"}
	must(t, ur.CreateUser(ctx, &user))
	p := model.Project{
		UserID: user.ID, Name: "旅行", InitialName: "旅行", Version: 2,
		CreateKey: "project-1", SourceCount: 1, ClipCount: 1,
	}
	must(t, pr.CreateProject(ctx, &p))
	src := model.Source{ProjectID: p.ID, RequestKey: "source-1", OriginalName: "test.mp4", State: "ready"}
	must(t, sr.CreateSource(ctx, &src))
	must(t, sr.SaveFile(ctx, model.SourceFile{SourceID: src.ID, Data: []byte("video")}))
	clip := model.Clip{ProjectID: p.ID, SourceID: src.ID, Position: 1, EndUS: 1000000}
	must(t, sr.ReplaceClips(ctx, p.ID, []model.Clip{clip}))

	// 古い版番号での削除は、リポジトリでも拒否する。
	stale := p
	stale.Version--
	wantErr(t, pr.DeleteProject(ctx, stale), model.ErrNotFound)

	for _, table := range []string{"projects", "clips", "sources", "source_files"} {
		t.Run(table, func(t *testing.T) {
			// テスト専用のスキーマで、一つのテーブルだけを一時的に参照できなくする。
			must(t, db.Migrator().RenameTable(table, "unavailable"))
			err := pr.DeleteProject(ctx, p)
			var editErr error
			switch table {
			case "sources":
				editErr = sr.UpdateSource(ctx, &src)
			case "clips":
				editErr = sr.ReplaceClips(ctx, p.ID, nil)
			}
			must(t, db.Migrator().RenameTable("unavailable", table))

			// PostgreSQL が返した「テーブルが存在しない」というエラーを確認する。
			checkMissingTable := func(err error) {
				t.Helper()
				var failure interface{ SQLState() string }
				if !errors.As(err, &failure) || failure.SQLState() != "42P01" {
					t.Fatalf("テーブルを参照できないときのエラーが正しくありません。実際のエラーは %v です", err)
				}
			}
			checkMissingTable(err)
			if table == "sources" || table == "clips" {
				checkMissingTable(editErr)
			}

			// 一部の処理だけが確定していないことを、保存内容を読み直して確認する。
			got, err := pr.GetProjectByID(ctx, user.ID, p.ID)
			must(t, err)
			if got.Name != p.Name || got.Version != p.Version || got.SourceCount != 1 || got.ClipCount != 1 {
				t.Fatal("削除に失敗したのにプロジェクトの内容が変わりました")
			}
			saved, err := sr.GetSource(ctx, p.ID, src.ID)
			must(t, err)
			clips, err := sr.GetClips(ctx, p.ID)
			must(t, err)
			file, err := sr.GetFile(ctx, src.ID)
			must(t, err)
			if saved.State != "ready" || len(clips) != 1 || clips[0].SourceID != src.ID || clips[0].EndUS != clip.EndUS || string(file) != "video" {
				t.Fatal("元動画または編集内容を復元できませんでした")
			}
		})
	}
}
