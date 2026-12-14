package model

import "time"

type RefreshToken struct {
	ID        uint64    `gorm:"primaryKey"`
	UserID    uint64    `gorm:"not null;index"`
	User      User      `gorm:"constraint:OnDelete:CASCADE"`
	TokenHash string    `gorm:"not null;size:64;uniqueIndex" json:"-"`
	FamilyID  string    `gorm:"not null;size:32;index"`
	ExpiresAt time.Time `gorm:"not null;index"`
	UsedAt    *time.Time
	RevokedAt *time.Time
	CreatedAt time.Time
}
