package model

import "time"

const MaxProjects = 2

type Project struct {
	ID          uint64     `json:"id,string" gorm:"primaryKey"`
	UserID      uint64     `json:"-" gorm:"not null;uniqueIndex:uq_project_key"`
	User        User       `json:"-" gorm:"constraint:OnDelete:CASCADE"`
	Name        string     `json:"name" gorm:"not null;size:50;check:ck_project_name,char_length(name) BETWEEN 1 AND 50"`
	Version     uint64     `json:"version,string" gorm:"not null;default:1;check:ck_project_version,version > 0"`
	SourceCount int        `json:"source_count" gorm:"not null;default:0;check:ck_source_count,source_count BETWEEN 0 AND 3"`
	ClipCount   int        `json:"clip_count" gorm:"not null;default:0;check:ck_clip_count,clip_count BETWEEN 0 AND 3"`
	CreateKey   string     `json:"-" gorm:"size:128;not null;uniqueIndex:uq_project_key"`
	InitialName string     `json:"-" gorm:"size:50;not null"`
	CreatedAt   time.Time  `json:"-"`
	UpdatedAt   time.Time  `json:"-"`
	RemovedAt   *time.Time `json:"-"`
}

type CreateProjectInput struct {
	Name      string `json:"name"`
	CreateKey string `json:"create_key"`
}

type RenameProjectInput struct {
	Name    string `json:"name"`
	Version uint64 `json:"version,string"`
}

type DeleteProjectInput struct {
	Version        uint64 `json:"version,string"`
	DeleteContents bool   `json:"delete_contents"`
}

type VersionInput struct {
	Version uint64 `json:"version,string"`
}

type ProjectList struct {
	Projects      []Project `json:"projects"`
	UsedSlots     int       `json:"used_slots"`
	DeletingCount int       `json:"deleting_count"`
	Limit         int       `json:"limit"`
}

type ProjectDetail struct {
	Project Project  `json:"project"`
	Sources []Source `json:"sources"`
	Clips   []Clip   `json:"clips"`
}

var (
	ErrConflict = &AppError{"VERSION_CONFLICT", "他の操作で更新されています。開き直してください"}
	ErrKey      = &AppError{"IDEMPOTENCY_CONFLICT", "作成キーを変更してください"}
	ErrLimit    = &AppError{"PROJECT_LIMIT", "プロジェクトは最大2件です"}
	ErrNotEmpty = &AppError{"PROJECT_NOT_EMPTY", "空のプロジェクトのみ削除できます"}
)

var ErrExport = &AppError{"EXPORT_NOT_READY", "保存済みの場面と元動画を確認してください"}
