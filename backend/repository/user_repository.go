package repository

import (
	"context"
	"errors"
	"reeleditor/model"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type IUserRepository interface {
	CreateUser(context.Context, *model.User) error
	GetUserByEmail(context.Context, string) (model.User, error)
	GetByID(context.Context, uint64) (model.User, error)
	LockUser(context.Context, uint64) (model.User, error)
	IncrementTokenVersion(context.Context, uint64) error
	MarkDeleting(context.Context, uint64) error
	DeleteRetired(context.Context) error
}

type userRepository struct{ db *gorm.DB }

func NewUserRepository(db *gorm.DB) IUserRepository { return &userRepository{db} }

func (ur *userRepository) CreateUser(ctx context.Context, u *model.User) error {
	err := conn(ctx, ur.db).Create(u).Error
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return model.ErrEmailUsed
	}
	return err
}

func (ur *userRepository) GetUserByEmail(ctx context.Context, email string) (model.User, error) {
	var u model.User
	err := conn(ctx, ur.db).Where("email = ?", email).First(&u).Error
	return u, findError(err)
}

func (ur *userRepository) GetByID(ctx context.Context, id uint64) (model.User, error) {
	var u model.User
	err := conn(ctx, ur.db).First(&u, id).Error
	return u, findError(err)
}

// 更新処理では利用者の行を先にロックし、同じ人の操作を順番に処理する。
func (ur *userRepository) LockUser(ctx context.Context, id uint64) (model.User, error) {
	var u model.User
	err := conn(ctx, ur.db).Clauses(clause.Locking{Strength: "UPDATE"}).First(&u, id).Error
	return u, findError(err)
}

func (ur *userRepository) IncrementTokenVersion(ctx context.Context, id uint64) error {
	return conn(ctx, ur.db).Model(&model.User{}).Where("id = ?", id).
		UpdateColumn("token_version", gorm.Expr("token_version + 1")).Error
}

// 退会を受け付けたユーザーの状態を「削除待ち」に変更する。
func (ur *userRepository) MarkDeleting(ctx context.Context, id uint64) error {
	result := conn(ctx, ur.db).Model(&model.User{}).Where("id = ? AND status = ?", id, "active").Update("status", "deleting")
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return model.ErrAuth
	}
	return nil
}

// 削除待ちのユーザーを一度に最大50人削除する。関連するプロジェクトや動画は外部キーの設定に従って削除される。
func (ur *userRepository) DeleteRetired(ctx context.Context) error {
	return conn(ctx, ur.db).Exec(`DELETE FROM users WHERE status='deleting' AND id IN (
 SELECT id FROM users WHERE status='deleting' ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED
 )`).Error
}
