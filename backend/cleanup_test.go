package main

import (
	"context"
	"errors"
	"reeleditor/repository"
	"testing"
	"time"
)

type cleanupRate struct {
	repository.IRateLimitRepository
	calls int
	err   error
}

func (r *cleanupRate) DeleteExpired(context.Context, time.Time) error { r.calls++; return r.err }

type cleanupRefresh struct {
	repository.IRefreshTokenRepository
	calls int
	err   error
}

func (r *cleanupRefresh) DeleteExpired(context.Context, time.Time) error { r.calls++; return r.err }
func TestCleanup(t *testing.T) {
	for _, err := range []error{nil, errors.New("db unavailable")} {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		rate := &cleanupRate{err: err}
		refresh := &cleanupRefresh{err: err}
		cleanup(ctx, rate, refresh)
		if rate.calls != 1 || refresh.calls != 1 {
			t.Fatal("cleanup did not run both repositories")
		}
	}
}
