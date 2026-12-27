package repository

import (
	"context"
	"errors"
	"time"

	"reeleditor/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ISourceRepository interface {
	GetSources(context.Context, uint64) ([]model.Source, error)
	GetSource(context.Context, uint64, uint64) (model.Source, error)
	GetForDelete(context.Context, uint64, uint64) (model.Source, error)
	GetByKey(context.Context, uint64, string) (model.Source, error)
	CreateSource(context.Context, *model.Source) error
	UpdateSource(context.Context, *model.Source) error
	SaveFile(context.Context, model.SourceFile) error
	GetFile(context.Context, uint64) ([]byte, error)
	DeleteFile(context.Context, uint64) error
	Expire(context.Context, time.Time) error
	GetClips(context.Context, uint64) ([]model.Clip, error)
	ReplaceClips(context.Context, uint64, []model.Clip) error
}

type sourceRepository struct{ db *gorm.DB }

func NewSourceRepository(db *gorm.DB) ISourceRepository { return &sourceRepository{db} }

func (sr *sourceRepository) GetSources(ctx context.Context, pid uint64) ([]model.Source, error) {
	list := make([]model.Source, 0)
	err := conn(ctx, sr.db).Where("project_id = ? AND NOT delete_pending", pid).Order("id").Find(&list).Error
	return list, err
}

func (sr *sourceRepository) GetSource(ctx context.Context, pid, id uint64) (model.Source, error) {
	src, err := sr.GetForDelete(ctx, pid, id)
	if err == nil && src.DeletePending {
		return model.Source{}, model.ErrNotFound
	}
	return src, err
}

// 削除時だけ、同じプロジェクトで既に回収した素材の記録も照合できるようにする。
func (sr *sourceRepository) GetForDelete(ctx context.Context, pid, id uint64) (model.Source, error) {
	var src model.Source
	err := conn(ctx, sr.db).Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("project_id = ? AND id = ?", pid, id).First(&src).Error
	return src, findError(err)
}

func (sr *sourceRepository) GetByKey(ctx context.Context, pid uint64, key string) (model.Source, error) {
	var src model.Source
	err := conn(ctx, sr.db).Where("project_id = ? AND request_key = ?", pid, key).First(&src).Error
	return src, findError(err)
}

func (sr *sourceRepository) CreateSource(ctx context.Context, src *model.Source) error {
	return conn(ctx, sr.db).Create(src).Error
}

func (sr *sourceRepository) UpdateSource(ctx context.Context, src *model.Source) error {
	r := conn(ctx, sr.db).Model(&model.Source{}).Where("project_id = ? AND id = ? AND NOT delete_pending", src.ProjectID, src.ID).
		Select("*").Omit("ID", "ProjectID", "Project", "CreatedAt", "RequestKey").Updates(src)
	if r.Error != nil {
		return r.Error
	}
	if r.RowsAffected != 1 {
		return model.ErrNotFound
	}
	return nil
}

func (sr *sourceRepository) SaveFile(ctx context.Context, f model.SourceFile) error {
	err := conn(ctx, sr.db).Create(&f).Error
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return model.ErrUploaded
	}
	return err
}

func (sr *sourceRepository) GetFile(ctx context.Context, id uint64) ([]byte, error) {
	var f model.SourceFile
	err := conn(ctx, sr.db).Where("source_id = ?", id).First(&f).Error
	return f.Data, findError(err)
}

func (sr *sourceRepository) DeleteFile(ctx context.Context, id uint64) error {
	return conn(ctx, sr.db).Where("source_id = ?", id).Delete(&model.SourceFile{}).Error
}

// 未完了の予約に残った動画本体を破棄する。状態は再試行した画面に返す。
func (sr *sourceRepository) Expire(ctx context.Context, now time.Time) error {
	return conn(ctx, sr.db).Exec(`WITH expired AS (
 UPDATE sources SET state='expired', upload_expires_at=NULL, updated_at=?
 WHERE state='reserved' AND NOT delete_pending AND upload_expires_at <= ?
 RETURNING id
 ) DELETE FROM source_files WHERE source_id IN (SELECT id FROM expired)`, now, now).Error
}

func (sr *sourceRepository) GetClips(ctx context.Context, pid uint64) ([]model.Clip, error) {
	clips := make([]model.Clip, 0)
	err := conn(ctx, sr.db).Where("project_id = ?", pid).Order("position").Find(&clips).Error
	return clips, err
}

func (sr *sourceRepository) ReplaceClips(ctx context.Context, pid uint64, clips []model.Clip) error {
	db := conn(ctx, sr.db)
	if err := db.Where("project_id = ?", pid).Delete(&model.Clip{}).Error; err != nil {
		return err
	}
	if len(clips) == 0 {
		return nil
	}
	return db.Create(&clips).Error
}
