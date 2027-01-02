package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"reeleditor/config"
	"strings"
	"testing"
	"time"
)

func serverTestConfig(t *testing.T) config.Config {
	t.Helper()
	raw := os.Getenv("REELEDITOR_TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("set REELEDITOR_TEST_DATABASE_URL for isolated PostgreSQL tests")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() != "127.0.0.1" || u.Port() != "55432" || u.Path != "/reeleditor_coverage" || u.User == nil || u.User.Username() != "reeltest" {
		t.Fatal("only the isolated local coverage database is allowed")
	}
	// run only starts with an already-cancelled context; this search path prevents cleanup touching other schemas.
	var random [12]byte
	rand.Read(random[:])
	q := url.Values{"sslmode": {"disable"}, "search_path": {"coverage_server_" + hex.EncodeToString(random[:])}}
	u = &url.URL{Scheme: "postgres", Host: "127.0.0.1:55432", Path: "/reeleditor_coverage", User: u.User, RawQuery: q.Encode()}
	return config.Config{Origin: "http://localhost:3000", DatabaseURL: u.String(), JWTKey: []byte(strings.Repeat("j", 32)), RefreshKey: []byte(strings.Repeat("r", 32)), RateKey: []byte(strings.Repeat("k", 32))}
}

func TestRunDBFailure(t *testing.T) {
	if err := run(context.Background(), config.Config{DatabaseURL: "postgres://%invalid"}, "127.0.0.1:0"); err == nil || err.Error() != "DB接続に失敗しました" {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestRunStartupAndShutdown(t *testing.T) {
	c := serverTestConfig(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if err := run(context.Background(), c, listener.Addr().String()); err == nil {
		t.Fatal("occupied port must fail")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := run(ctx, c, "127.0.0.1:0"); err != nil {
		t.Fatal(err)
	}
}

func TestServeHTTP(t *testing.T) {
	t.Run("listener failure", func(t *testing.T) {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		if err := listener.Close(); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := serveHTTP(ctx, &http.Server{}, listener, time.Second); err == nil {
			t.Fatal("closed listener must fail")
		}
	})
	for _, blocked := range []bool{false, true} {
		name := "graceful"
		if blocked {
			name = "timeout"
		}
		t.Run(name, func(t *testing.T) {
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			entered := make(chan struct{})
			release := make(chan struct{}, 1)
			handlerDone := make(chan struct{})
			defer close(release)
			srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				close(entered)
				defer close(handlerDone)
				select {
				case <-r.Context().Done():
					return
				case <-release:
					w.WriteHeader(http.StatusNoContent)
				}
			})}
			defer srv.Close()
			shuttingDown := make(chan struct{})
			srv.RegisterOnShutdown(func() { close(shuttingDown) })
			result := make(chan error, 1)
			timeout := 3 * time.Second
			if blocked {
				timeout = 30 * time.Millisecond
			}
			go func() { result <- serveHTTP(ctx, srv, listener, timeout) }()
			client := &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{}}
			defer client.CloseIdleConnections()
			request := make(chan error, 1)
			go func() {
				resp, err := client.Get("http://" + listener.Addr().String())
				if err == nil {
					resp.Body.Close()
					if resp.StatusCode != http.StatusNoContent && !blocked {
						err = errors.New("unexpected HTTP status")
					}
				}
				request <- err
			}()
			select {
			case <-entered:
			case <-time.After(5 * time.Second):
				t.Fatal("handler not reached")
			}
			cancel()
			if !blocked {
				select {
				case <-shuttingDown:
				case <-time.After(5 * time.Second):
					t.Fatal("shutdown did not begin")
				}
				// The active request must finish before graceful shutdown returns.
				select {
				case err := <-result:
					t.Fatalf("shutdown returned before request finished: %v", err)
				default:
				}
				release <- struct{}{}
				select {
				case err := <-request:
					if err != nil {
						t.Fatal(err)
					}
				case <-time.After(5 * time.Second):
					t.Fatal("request did not finish")
				}
			}
			select {
			case err := <-result:
				if blocked && !errors.Is(err, context.DeadlineExceeded) {
					t.Fatalf("want deadline, got %v", err)
				}
				if !blocked && err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("shutdown did not finish")
			}
			if blocked {
				select {
				case <-request:
				case <-time.After(5 * time.Second):
					t.Fatal("request did not close")
				}
			}
			select {
			case <-handlerDone:
			case <-time.After(5 * time.Second):
				t.Fatal("handler not stopped")
			}
		})
	}
}

func TestMainFatalHelper(t *testing.T) {
	if os.Getenv("REELEDITOR_MAIN_FATAL_HELPER") != "1" {
		return
	}
	if os.Getenv("DATABASE_URL") != "postgres://%invalid" {
		t.Fatal("fatal helper requires the intentionally invalid DSN")
	}
	main()
}

func TestMainDBFailure(t *testing.T) {
	t.Setenv("REELEDITOR_MAIN_FATAL_HELPER", "1")
	t.Setenv("APP_ENV", "development")
	t.Setenv("PORT", "8080")
	t.Setenv("FE_URL", "http://localhost:3000")
	t.Setenv("JWT_SECRET", strings.Repeat("j", 32))
	t.Setenv("REFRESH_HASH_KEY", strings.Repeat("r", 32))
	t.Setenv("RATE_HASH_KEY", strings.Repeat("k", 32))
	t.Setenv("DATABASE_URL", "postgres://%invalid")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestMainFatalHelper$")
	out, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(string(out), "DB接続に失敗しました") {
		t.Fatalf("unexpected startup result: %v %s", err, out)
	}
}
