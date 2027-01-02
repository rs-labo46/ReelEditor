package config

import (
	"log"
	"net/url"
	"os"
	"strconv"
)

type Config struct {
	Origin      string
	Production  bool
	Port        string
	JWTKey      []byte
	RefreshKey  []byte
	RateKey     []byte
	DatabaseURL string
}

// 環境変数を取得し、サーバーの起動に必要な設定を検証する。
func LoadConfig() Config {

	c := Config{
		Origin:      os.Getenv("FE_URL"),
		Production:  os.Getenv("APP_ENV") == "production",
		Port:        os.Getenv("PORT"),
		JWTKey:      []byte(os.Getenv("JWT_SECRET")),
		RefreshKey:  []byte(os.Getenv("REFRESH_HASH_KEY")),
		RateKey:     []byte(os.Getenv("RATE_HASH_KEY")),
		DatabaseURL: os.Getenv("DATABASE_URL"),
	}

	// 実行環境を検証する。
	if !c.Production && os.Getenv("APP_ENV") != "development" {
		log.Fatal("APP_ENV を確認してください")
	}

	// 開発環境ではPORT未設定時に8080を使用する。
	if c.Port == "" && !c.Production {
		c.Port = "8080"
	}

	// HTTPサーバーのポート番号を検証する。
	port, err := strconv.Atoi(c.Port)
	if err != nil ||
		port < 1 ||
		port > 65535 ||
		strconv.Itoa(port) != c.Port {
		log.Fatal("PORT を確認してください")
	}

	// フロントエンドのOriginを検証する。
	u, err := url.Parse(c.Origin)

	if err != nil ||
		u.Hostname() == "" ||
		u.User != nil ||
		u.Scheme+"://"+u.Host != c.Origin ||
		(u.Scheme != "https" &&
			(c.Production || u.Scheme != "http")) {

		log.Fatal("FE_URL を確認してください")
	}

	// DB接続情報が設定されているか確認する。
	if c.DatabaseURL == "" {
		log.Fatal("DATABASE_URL を設定してください")
	}

	// 本番環境のDB接続設定を検証する。
	if c.Production {
		dsn, err := url.Parse(c.DatabaseURL)

		if err != nil ||
			(dsn.Scheme != "postgresql" &&
				dsn.Scheme != "postgres") ||
			dsn.Hostname() == "" ||
			dsn.Query().Get("sslmode") != "verify-full" {

			log.Fatal("本番用の DATABASE_URL を確認してください")
		}
	}

	// 秘密鍵の長さと重複を検証する。
	if len(c.JWTKey) < 32 ||
		len(c.RefreshKey) < 32 ||
		len(c.RateKey) < 32 ||
		string(c.JWTKey) == string(c.RefreshKey) ||
		string(c.RefreshKey) == string(c.RateKey) ||
		string(c.RateKey) == string(c.JWTKey) {

		log.Fatal("3種類の独立した32バイト以上の秘密鍵が必要です")
	}

	return c
}
