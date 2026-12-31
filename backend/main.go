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

	"github.com/labstack/echo/v4"
	"gorm.io/gorm"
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

	e, clean := newAPI(conn, c)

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
		clean(cleanupCtx)
	}()
	defer func() {
		cancel()
		<-done
	}()

	return serveHTTP(ctx, e.Server, listener, 15*time.Second)
}

// 本番と結合テストで同じ依存関係とルートを使用する。
func newAPI(conn *gorm.DB, c config.Config) (*echo.Echo, func(context.Context)) {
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

	// Project
	projectValidator := validator.NewProjectValidator()
	projectRepository := repository.NewProjectRepository(conn)
	sourceRepository := repository.NewSourceRepository(conn)
	projectUsecase := usecase.NewProjectUsecase(
		projectRepository,
		sourceRepository,
		projectValidator,
		userRepository,
		tx,
	)
	projectController := controller.NewProjectController(projectUsecase)

	// Source
	sourceValidator := validator.NewSourceValidator()
	mediaValidator := validator.NewMediaValidator()
	sourceUsecase := usecase.NewSourceUsecase(
		sourceRepository,
		projectRepository,
		userRepository,
		tx,
		sourceValidator,
		mediaValidator,
		c.Origin,
		c.RefreshKey,
	)
	sourceController := controller.NewSourceController(sourceUsecase)

	// ConfigController
	configController := controller.NewConfigController(
		model.ConfigResponse{
			Stage:         6,
			MinPassword:   validator.MinPassword,
			StorageOrigin: c.Origin,
			Saves:         true,
			Reads:         true,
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
		router.ProjectRoutes(projectController),
		router.SourceRoutes(sourceController),
		router.RetirementRoutes(userController),
	)
	return e, func(ctx context.Context) {
		cleanup(ctx, rateLimitRepository, refreshTokenRepository,
			sourceRepository.Expire,
			func(ctx context.Context, _ time.Time) error {
				return userRepository.DeleteRetired(ctx)
			},
		)
	}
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
	jobs ...func(context.Context, time.Time) error,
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

		// 起動時にも処理し、停止中に期限を過ぎたデータを回収する。
		for _, job := range jobs {
			if err := job(ctx, now); err != nil {
				log.Print("データ削除に失敗。次回再試行します")
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
