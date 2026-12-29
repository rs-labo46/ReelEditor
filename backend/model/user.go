package model

import "time"

type UserStatus string
type User struct {
	ID           uint64     `json:"id,string" gorm:"primaryKey;autoIncrement;check:ck_users_id,id > 0"`
	Name         string     `json:"name" gorm:"not null;check:ck_users_name,char_length(name) BETWEEN 1 AND 50"`
	Email        string     `json:"email" gorm:"not null;uniqueIndex:uq_users_email;check:ck_users_email,char_length(email) <= 254"`
	PasswordHash string     `json:"-" gorm:"not null"`
	Status       UserStatus `json:"-" gorm:"not null;default:active;check:ck_users_status,status IN ('active', 'deleting')"`
	TokenVersion uint64     `json:"-" gorm:"not null;default:0;check:ck_users_token_version,token_version >= 0"`
	CreatedAt    time.Time  `json:"created_at" gorm:"not null;autoCreateTime:false"`
	UpdatedAt    time.Time  `json:"updated_at" gorm:"not null;autoUpdateTime:false"`
}

// 入力用と返却用の型を分け、権限やハッシュをリクエストから受け取らない。
type SignupInput struct {
	Name     string `json:"name"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

type LoginInput struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type UserResponse struct {
	ID    uint64 `json:"id,string"`
	Name  string `json:"name"`
	Email string `json:"email"`
}

type Session struct {
	UserID  uint64
	Version uint64
}

func (u User) Response() UserResponse { return UserResponse{u.ID, u.Name, u.Email} }

type RetireInput struct {
	Password string `json:"password"`
	Confirm  bool   `json:"confirm"`
}

var ErrPassword = &AppError{"PASSWORD_MISMATCH", "パスワードが一致しません"}
