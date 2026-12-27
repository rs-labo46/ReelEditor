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
		calls := 0
		cleanup(ctx, rate, refresh, func(_ context.Context, now time.Time) error {
			calls++
			if now.IsZero() {
				t.Fatal("cleanup time is missing")
			}
			return err
		}, func(_ context.Context, _ time.Time) error {
			calls++
			return nil
		})
		if rate.calls != 1 || refresh.calls != 1 || calls != 2 {
			t.Fatal("cleanup did not run both repositories and all extra jobs")
		}
	}
}
