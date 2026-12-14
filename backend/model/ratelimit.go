package model

import "time"

type RateLimit struct {
	Key       string    `gorm:"primaryKey;size:64"`
	Hits      int       `gorm:"not null"`
	ExpiresAt time.Time `gorm:"not null;index"`
}
