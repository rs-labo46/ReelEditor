package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"reeleditor/config"
	"reeleditor/controller"
	"reeleditor/db"
	"reeleditor/middleware"
	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/router"
	"reeleditor/usecase"
	"reeleditor/validator"
	"syscall"
	"time"
)

func main() {
	// 環境変数の取得・検証
	c := config.LoadConfig()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, c, ":8080"); err != nil {
		log.Fatal(err)
	}
}

// サーバーの実行と終了処理を分離し、プロセスを終了せず検証できるようにする。
func run(ctx context.Context, c config.Config, addr string) error {
	// DB
	conn, err := db.NewDB(c.DatabaseURL)
	if err != nil {
		return errors.New("DB接続に失敗しました")
	}
	defer db.CloseDB(conn)

	// Transaction
	tx := repository.NewTransaction(conn)

	// Validator
	userValidator := validator.NewUserValidator()

	// Repository
	userRepository := repository.NewUserRepository(conn)
	refreshTokenRepository := repository.NewRefreshTokenRepository(conn)

	// UserUsecase
	userUsecase := usecase.NewUserUsecase(
		userRepository,
		refreshTokenRepository,
		tx,
		userValidator,
		c.JWTKey,
		c.RefreshKey,
	)

	// UserController
	userController := controller.NewUserController(
		userUsecase,
		c.Production,
	)

	// ConfigController
	configController := controller.NewConfigController(
		model.ConfigResponse{
			Stage:         2,
			MinPassword:   validator.MinPassword,
			StorageOrigin: "",
			Saves:         false,
			Reads:         false,
		},
	)

	// RateLimit
	rateLimitRepository := repository.NewRateLimitRepository(conn)

	rateLimitUsecase := usecase.NewRateLimitUsecase(
		rateLimitRepository,
		c.RateKey,
	)

	rateLimitMiddleware := middleware.NewRateLimitMiddleware(
		rateLimitUsecase,
	)

	// TokenVersion Middleware
	tokenVersionMiddleware := middleware.NewTokenVersionMiddleware(
		userUsecase,
	)

	// Router
	e := router.NewRouter(
		userController,
		configController,
		rateLimitMiddleware,
		tokenVersionMiddleware,
		c.JWTKey,
		c.Origin,
		c.Production,
	)

	// HTTPサーバーの設定
	e.Server.ReadHeaderTimeout = 5 * time.Second
	e.Server.ReadTimeout = 95 * time.Second
	e.Server.WriteTimeout = 120 * time.Second
	e.Server.IdleTimeout = 60 * time.Second
	e.Server.MaxHeaderBytes = 32 << 10

	// 起動に失敗した場合もDBを閉じる。固定ポートはmainで指定する。
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer listener.Close()
	e.Server.Addr = addr
	e.Server.Handler = e

	// DBを閉じる前に定期削除の終了を待つ。
	cleanupCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		cleanup(cleanupCtx, rateLimitRepository, refreshTokenRepository)
	}()
	defer func() {
		cancel()
		<-done
	}()

	return serveHTTP(ctx, e.Server, listener, 15*time.Second)
}

// 起動失敗を呼び出し元へ返し、終了時は処理中のリクエストを待つ。
func serveHTTP(ctx context.Context, server *http.Server, listener net.Listener, timeout time.Duration) error {
	defer server.Close()
	result := make(chan error, 1)
	go func() { result <- server.Serve(listener) }()

	select {
	case err := <-result:
		return normalizeServerError(err)
	case <-ctx.Done():
		end, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		if err := server.Shutdown(end); err != nil {
			_ = server.Close()
			<-result
			return err
		}
		// Shutdownが成功した場合、ServeはErrServerClosedを返す。
		return normalizeServerError(<-result)
	}
}

func normalizeServerError(err error) error {
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func cleanup(
	ctx context.Context,
	rr repository.IRateLimitRepository,
	rtr repository.IRefreshTokenRepository,
) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()

	for {
		now := time.Now().UTC()

		if err := rr.DeleteExpired(ctx, now); err != nil {
			log.Print("回数制限の期限処理に失敗")
		}

		if err := rtr.DeleteExpired(ctx, now); err != nil {
			log.Print("認証の期限処理に失敗")
		}

		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
