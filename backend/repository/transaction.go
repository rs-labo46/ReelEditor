package repository

import (
	"context"
	"errors"

	"reeleditor/model"

	"gorm.io/gorm"
)

type ITransaction interface {
	Within(ctx context.Context, fn func(context.Context) error) error
}

type transaction struct{ db *gorm.DB }

type txKey struct{}

func NewTransaction(db *gorm.DB) ITransaction { return &transaction{db} }

// 複数のrepositoryで同じトランザクションを使う。u
func (t *transaction) Within(ctx context.Context, fn func(context.Context) error) error {
	return t.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		return fn(context.WithValue(ctx, txKey{}, tx))
	})
}

func conn(ctx context.Context, db *gorm.DB) *gorm.DB {
	if tx, ok := ctx.Value(txKey{}).(*gorm.DB); ok {
		return tx.WithContext(ctx)
	}
	return db.WithContext(ctx)
}

func findError(err error) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return model.ErrNotFound
	}
	return err
}
