package config

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func validEnv(t *testing.T) {
	t.Helper()
	t.Setenv("APP_ENV", "development")
	t.Setenv("PORT", "")
	t.Setenv("FE_URL", "http://localhost:3000")
	t.Setenv("DATABASE_URL", "postgres://test@localhost/test?sslmode=disable")
	t.Setenv("JWT_SECRET", strings.Repeat("j", 32))
	t.Setenv("REFRESH_HASH_KEY", strings.Repeat("r", 32))
	t.Setenv("RATE_HASH_KEY", strings.Repeat("k", 32))
}
func TestLoadConfig(t *testing.T) {
	validEnv(t)
	c := LoadConfig()
	if c.Production || c.Origin != "http://localhost:3000" || c.Port != "8080" || len(c.JWTKey) != 32 || len(c.RefreshKey) != 32 || len(c.RateKey) != 32 || c.DatabaseURL == "" {
		t.Fatal("invalid development config")
	}
	for _, port := range []string{"9090", "1", "65535"} {
		t.Setenv("PORT", port)
		if c := LoadConfig(); c.Port != port {
			t.Fatalf("invalid development port: want %s, got %s", port, c.Port)
		}
	}
	t.Setenv("APP_ENV", "production")
	t.Setenv("PORT", "10000")
	t.Setenv("FE_URL", "https://app.example.com")
	t.Setenv("DATABASE_URL", "postgres://test@localhost/test?sslmode=verify-full")
	if c := LoadConfig(); !c.Production || c.Origin != "https://app.example.com" || c.Port != "10000" {
		t.Fatal("invalid production config")
	}
}
func TestConfigFatalHelper(t *testing.T) {
	if os.Getenv("REELEDITOR_CONFIG_HELPER") != "1" {
		return
	}
	LoadConfig()
	os.Exit(0)
}
func TestInvalidConfigStopsStartup(t *testing.T) {
	for _, tc := range []struct {
		name, key, value, message string
		production                bool
	}{
		{"environment", "APP_ENV", "unknown", "APP_ENV", false},
		{"bad origin", "FE_URL", "http://", "FE_URL", false},
		{"origin path", "FE_URL", "http://localhost:3000/path", "FE_URL", false},
		{"origin credentials", "FE_URL", "http://u@localhost:3000", "FE_URL", false},
		{"production HTTP", "FE_URL", "http://localhost:3000", "FE_URL", true},
		{"missing db", "DATABASE_URL", "", "DATABASE_URL", false},
		{"production insecure db", "DATABASE_URL", "postgres://test@localhost/test?sslmode=disable", "DATABASE_URL", true},
		{"short key", "JWT_SECRET", "short", "秘密鍵", false},
		{"duplicate key", "REFRESH_HASH_KEY", strings.Repeat("j", 32), "秘密鍵", false},
		{"missing production port", "PORT", "", "PORT", true},
		{"invalid port", "PORT", "abc", "PORT", false},
		{"zero port", "PORT", "0", "PORT", false},
		{"negative port", "PORT", "-1", "PORT", false},
		{"overflow port", "PORT", "65536", "PORT", false},
		{"noncanonical port", "PORT", "08080", "PORT", false},
		{"port whitespace", "PORT", " 8080", "PORT", false},
		{"port plus sign", "PORT", "+8080", "PORT", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			validEnv(t)
			if tc.production {
				t.Setenv("APP_ENV", "production")
				t.Setenv("PORT", "10000")
				t.Setenv("FE_URL", "https://app.example.com")
				t.Setenv("DATABASE_URL", "postgres://test@localhost/test?sslmode=verify-full")
			}
			t.Setenv(tc.key, tc.value)
			t.Setenv("REELEDITOR_CONFIG_HELPER", "1")
			cmd := exec.Command(os.Args[0], "-test.run=^TestConfigFatalHelper$")
			out, err := cmd.CombinedOutput()
			if err == nil || !strings.Contains(string(out), tc.message) {
				t.Fatalf("expected startup failure (%s): %v %s", tc.message, err, out)
			}
		})
	}
}
