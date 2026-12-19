package main

import (
	"context"
	"errors"
	"log"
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

	// DB
	conn, err := db.NewDB(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal("DB接続に失敗しました")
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
			Stage:         1,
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

	// サーバーの終了通知を受け取る。
	ctx, stop := signal.NotifyContext(
		context.Background(),
		os.Interrupt,
		syscall.SIGTERM,
	)
	defer stop()

	// 期限切れデータの定期削除
	go cleanup(ctx, rateLimitRepository, refreshTokenRepository)

	// サーバー起動
	go func() {
		if err := e.Start(":8080"); err != nil &&
			!errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()

	// 終了通知を待つ。
	<-ctx.Done()

	// 最大15秒間、処理中のリクエストの完了を待つ。
	end, cancel := context.WithTimeout(
		context.Background(),
		15*time.Second,
	)
	defer cancel()

	if err := e.Shutdown(end); err != nil {
		log.Print("終了待ちがタイムアウトしました")
	}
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
