package db

import (
	"reeleditor/model"

	"gorm.io/gorm"
)

func Migrate(conn *gorm.DB) error {
	return conn.AutoMigrate(
		&model.User{}, &model.RefreshToken{}, &model.RateLimit{},
		&model.Project{}, &model.Source{}, &model.SourceFile{}, &model.Clip{},
	)
}
