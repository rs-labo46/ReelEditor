package db

import (
	"errors"
	"testing"

	"gorm.io/gorm"
)

func TestNewDBFallbackAndInvalidPool(t *testing.T) {
	t.Setenv("POSTGRES_PASSWORD", "coverage-test-only")
	failure := errors.New("open failed")
	conn, err := newDB("", func(dsn string) (*gorm.DB, error) {
		if dsn != ComposeURL() {
			t.Fatalf("fallback DSN was not used")
		}
		return nil, failure
	})
	if conn != nil || !errors.Is(err, failure) {
		t.Fatal("open failure not returned")
	}
	conn, err = newDB("unused", func(dsn string) (*gorm.DB, error) {
		if dsn != "unused" {
			t.Fatal("explicit DSN was changed")
		}
		return &gorm.DB{Config: &gorm.Config{}}, nil
	})
	if conn != nil || !errors.Is(err, gorm.ErrInvalidDB) {
		t.Fatalf("invalid pool: %v", err)
	}
}
