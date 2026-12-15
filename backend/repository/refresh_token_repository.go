package repository

import (
	"context"
	"time"

	"reeleditor/model"

	"gorm.io/gorm"
)

type IRefreshTokenRepository interface {
	Create(context.Context, *model.RefreshToken) error
	FindByHash(context.Context, string) (model.RefreshToken, error)
	MarkUsed(context.Context, uint64, time.Time) error
	RevokeAll(context.Context, uint64, time.Time) error
	DeleteExpired(context.Context, time.Time) error
}

type refreshTokenRepository struct{ db *gorm.DB }

func NewRefreshTokenRepository(db *gorm.DB) IRefreshTokenRepository {
	return &refreshTokenRepository{db}
}

func (r *refreshTokenRepository) Create(ctx context.Context, t *model.RefreshToken) error {
	return conn(ctx, r.db).Create(t).Error
}

func (r *refreshTokenRepository) FindByHash(ctx context.Context, hash string) (model.RefreshToken, error) {
	var t model.RefreshToken
	err := conn(ctx, r.db).Where("token_hash = ?", hash).First(&t).Error
	return t, findError(err)
}

func (r *refreshTokenRepository) MarkUsed(ctx context.Context, id uint64, now time.Time) error {
	res := conn(ctx, r.db).Model(&model.RefreshToken{}).Where("id = ? AND used_at IS NULL AND revoked_at IS NULL", id).Update("used_at", now)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return model.ErrAuth
	}
	return nil
}

func (r *refreshTokenRepository) RevokeAll(ctx context.Context, id uint64, now time.Time) error {
	return conn(ctx, r.db).Model(&model.RefreshToken{}).Where("user_id = ? AND revoked_at IS NULL", id).Update("revoked_at", now).Error
}

func (r *refreshTokenRepository) DeleteExpired(ctx context.Context, now time.Time) error {
	return conn(ctx, r.db).Where("expires_at <= ?", now).Delete(&model.RefreshToken{}).Error
}
