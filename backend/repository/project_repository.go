package repository

import (
	"context"
	"time"

	"reeleditor/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type IProjectRepository interface {
	GetAllProjects(context.Context, uint64) ([]model.Project, error)
	GetProjectByID(context.Context, uint64, uint64) (model.Project, error)
	GetByKey(context.Context, uint64, string) (model.Project, error)
	CreateProject(context.Context, *model.Project) error
	UpdateProject(context.Context, *model.Project) error
	DeleteProject(context.Context, model.Project) error
}

type projectRepository struct{ db *gorm.DB }

func NewProjectRepository(db *gorm.DB) IProjectRepository { return &projectRepository{db} }

func (pr *projectRepository) GetAllProjects(ctx context.Context, userID uint64) ([]model.Project, error) {
	list := make([]model.Project, 0)
	err := conn(ctx, pr.db).Where("user_id = ? AND removed_at IS NULL", userID).Order("id").Find(&list).Error
	return list, err
}

func (pr *projectRepository) GetProjectByID(ctx context.Context, userID, id uint64) (model.Project, error) {
	var p model.Project
	err := conn(ctx, pr.db).Where("user_id = ? AND id = ? AND removed_at IS NULL", userID, id).First(&p).Error
	return p, findError(err)
}

func (pr *projectRepository) GetByKey(ctx context.Context, userID uint64, key string) (model.Project, error) {
	var p model.Project
	err := conn(ctx, pr.db).Where("user_id = ? AND create_key = ?", userID, key).First(&p).Error
	return p, findError(err)
}

func (pr *projectRepository) CreateProject(ctx context.Context, p *model.Project) error {
	return conn(ctx, pr.db).Create(p).Error
}

func (pr *projectRepository) UpdateProject(ctx context.Context, p *model.Project) error {
	// Selectで0件への更新も保存する。
	result := conn(ctx, pr.db).Model(&model.Project{}).
		Where("id = ? AND user_id = ? AND removed_at IS NULL", p.ID, p.UserID).
		Select("Name", "Version", "SourceCount", "ClipCount", "UpdatedAt").Updates(p)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return model.ErrNotFound
	}
	return nil
}

func (pr *projectRepository) DeleteProject(ctx context.Context, p model.Project) error {
	// 削除後も同じキーの再送で復活させない。表示名は消去する。
	now := time.Now().UTC()
	return conn(ctx, pr.db).Transaction(func(db *gorm.DB) error {
		// 所有者・版番号・未削除を再確認してから、関連データを同じTransactionで消す。
		result := db.Model(&model.Project{}).Where("id = ? AND user_id = ? AND version = ? AND removed_at IS NULL", p.ID, p.UserID, p.Version).
			Select("RemovedAt", "Name", "InitialName", "SourceCount", "ClipCount").Updates(model.Project{RemovedAt: &now, Name: "-", InitialName: "-"})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return model.ErrNotFound
		}
		if err := db.Where("project_id = ?", p.ID).Delete(&model.Clip{}).Error; err != nil {
			return err
		}
		// 回収済み・検査前の素材も対象にする。動画本体をメモリに読み込まない。
		var sourceIDs []uint64
		if err := db.Model(&model.Source{}).Clauses(clause.Locking{Strength: "UPDATE"}).Where("project_id = ?", p.ID).Order("id").Pluck("id", &sourceIDs).Error; err != nil {
			return err
		}
		if len(sourceIDs) > 0 {
			if err := db.Where("source_id IN ?", sourceIDs).Delete(&model.SourceFile{}).Error; err != nil {
				return err
			}
		}
		return db.Where("project_id = ?", p.ID).Delete(&model.Source{}).Error
	})
}
