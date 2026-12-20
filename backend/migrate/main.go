package main

import (
	"log"

	"reeleditor/config"
	"reeleditor/db"
)

func main() {
	c := config.LoadConfig()

	conn, err := db.NewDB(c.DatabaseURL)
	if err != nil {
		log.Fatal("マイグレーション用DB接続に失敗しました")
	}

	err = db.Migrate(conn)
	db.CloseDB(conn)

	if err != nil {
		log.Fatal("マイグレーションに失敗しました")
	}

	log.Print("マイグレーションが完了しました")
}
