package repository

import (
	"context"
	"time"

	"reeleditor/model"

	"gorm.io/gorm"
)

type IRateLimitRepository interface {
	Hit(context.Context, string, time.Time) (int, error)
	DeleteExpired(context.Context, time.Time) error
}

type rateLimitRepository struct{ db *gorm.DB }

func NewRateLimitRepository(db *gorm.DB) IRateLimitRepository { return &rateLimitRepository{db} }

func (rr *rateLimitRepository) Hit(ctx context.Context, key string, until time.Time) (int, error) {
	var hits int
	err := conn(ctx, rr.db).Raw(`INSERT INTO rate_limits (key, hits, expires_at)
 VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE
 SET hits = rate_limits.hits + 1 RETURNING hits`, key, until).Row().Scan(&hits)
	return hits, err
}

func (rr *rateLimitRepository) DeleteExpired(ctx context.Context, now time.Time) error {
	return conn(ctx, rr.db).Where("expires_at <= ?", now).Delete(&model.RateLimit{}).Error
}
