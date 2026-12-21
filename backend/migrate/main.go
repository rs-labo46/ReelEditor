package main

import (
	"errors"
	"log"

	"reeleditor/config"
	"reeleditor/db"
)

func main() {
	c := config.LoadConfig()
	if err := run(c.DatabaseURL); err != nil {
		log.Fatal(err)
	}
	log.Print("マイグレーションが完了しました")
}

func run(dsn string) error {
	conn, err := db.NewDB(dsn)
	if err != nil {
		return errors.New("マイグレーション用DB接続に失敗しました")
	}

	defer db.CloseDB(conn)
	err = db.Migrate(conn)

	if err != nil {
		return errors.New("マイグレーションに失敗しました")
	}

	return nil
}
