package model

import "testing"

func TestAppErrorCode(t *testing.T) {
	for _, tc := range []struct {
		err  error
		code string
	}{
		{ErrInvalid, "INVALID_INPUT"}, {ErrEmailUsed, "EMAIL_USED"}, {ErrAuth, "AUTH_REQUIRED"}, {ErrLogin, "AUTH_FAILED"}, {ErrCSRF, "CSRF_INVALID"}, {ErrLimited, "RATE_LIMITED"}, {ErrNotFound, "NOT_FOUND"}, {ErrUnavailable, "UNAVAILABLE"},
	} {
		if got := tc.err.Error(); got != tc.code {
			t.Errorf("got %q, want %q", got, tc.code)
		}
	}
}
