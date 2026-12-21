package usecase

import (
	"context"
	"errors"
	"reeleditor/model"
	"strings"
	"testing"
	"time"
)

type rateRepo struct {
	hits, calls int
	err         error
	key         string
	until       time.Time
}

func (r *rateRepo) Hit(_ context.Context, key string, until time.Time) (int, error) {
	r.calls++
	r.key = key
	r.until = until
	return r.hits, r.err
}
func (r *rateRepo) DeleteExpired(context.Context, time.Time) error { return nil }
func TestRateLimitAllow(t *testing.T) {
	for _, tc := range []struct {
		name, action, subject string
		limit, hits           int
		period                time.Duration
		dbErr, want           error
	}{
		{"allowed", "login", "user@example.com", 2, 2, time.Minute, nil, nil},
		{"limited", "login", "user@example.com", 2, 3, time.Minute, nil, model.ErrLimited},
		{"db fail", "login", "user@example.com", 2, 0, time.Minute, errors.New("db"), model.ErrUnavailable},
		{"zero limit", "login", "ip", 0, 0, time.Minute, nil, model.ErrUnavailable},
		{"short period", "login", "ip", 1, 0, time.Millisecond, nil, model.ErrUnavailable},
		{"fraction period", "login", "ip", 1, 0, 1500 * time.Millisecond, nil, model.ErrUnavailable},
		{"empty action", "", "ip", 1, 0, time.Minute, nil, model.ErrUnavailable},
		{"empty subject", "login", "", 1, 0, time.Minute, nil, model.ErrUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &rateRepo{hits: tc.hits, err: tc.dbErr}
			u := NewRateLimitUsecase(r, []byte(strings.Repeat("r", 32)))
			retry, err := u.Allow(context.Background(), tc.action, tc.subject, tc.limit, tc.period)
			if !errors.Is(err, tc.want) {
				t.Fatalf("error=%v", err)
			}
			if tc.name == "limited" {
				if retry < 1 || retry > 60 {
					t.Fatalf("retry=%d", retry)
				}
			} else if retry != 0 {
				t.Fatal("unexpected retry")
			}
			if tc.name == "allowed" || tc.name == "limited" || tc.name == "db fail" {
				if r.calls != 1 || len(r.key) != 64 || strings.Contains(r.key, tc.subject) || r.until.Unix()%60 != 0 {
					t.Fatal("invalid bucket")
				}
			} else if r.calls != 0 {
				t.Fatal("invalid input touched DB")
			}
		})
	}
}
func TestIPNormalization(t *testing.T) {
	for _, tc := range []struct{ in, want string }{{" 192.0.2.1 ", "192.0.2.1"}, {"::ffff:192.0.2.1", "192.0.2.1"}, {"2001:0db8::1", "2001:db8::1"}, {"fe80::1%eth0", "unknown"}, {"bad", "unknown"}} {
		if got := RateLimitIPKey(tc.in); got != tc.want {
			t.Errorf("%q: %q", tc.in, got)
		}
	}
}
