package db

import (
	"net/url"
	"testing"
)

func TestComposeURL(t *testing.T) {
	password := "p@ss:/?#%"
	t.Setenv("POSTGRES_PASSWORD", password)
	u, err := url.Parse(ComposeURL())
	if err != nil {
		t.Fatal(err)
	}
	got, ok := u.User.Password()
	if !ok || got != password || u.User.Username() != "reeleditor" || u.Host != "db:5432" || u.Path != "/reeleditor" || u.Query().Get("sslmode") != "disable" {
		t.Fatal("invalid DB URL escaping")
	}
}
func TestNewDBInvalidDSN(t *testing.T) {
	conn, err := NewDB("postgres://%invalid")
	if err == nil || conn != nil {
		t.Fatal("invalid DSN accepted")
	}
}
