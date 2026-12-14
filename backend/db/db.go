package db

import (
	"net/url"
	"os"
	"time"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

// パスワードに記号が入っても接続先が変わらないようにする。
func ComposeURL() string {
	u := url.URL{Scheme: "postgres", Host: "db:5432", Path: "/reeleditor",
		User: url.UserPassword("reeleditor", os.Getenv("POSTGRES_PASSWORD")), RawQuery: "sslmode=disable"}
	return u.String()
}

func NewDB(dsn string) (*gorm.DB, error) {
	if dsn == "" {
		dsn = ComposeURL()
	}
	conn, err := gorm.Open(postgres.Open(dsn), &gorm.Config{TranslateError: true, Logger: logger.Default.LogMode(logger.Silent)})
	if err != nil {
		return nil, err
	}
	sqlDB, err := conn.DB()
	if err != nil {
		return nil, err
	}
	sqlDB.SetMaxOpenConns(15)
	sqlDB.SetMaxIdleConns(5)
	sqlDB.SetConnMaxLifetime(30 * time.Minute)
	return conn, nil
}

func CloseDB(conn *gorm.DB) {
	if sqlDB, err := conn.DB(); err == nil {
		_ = sqlDB.Close()
	}
}
