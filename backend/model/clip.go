package model

// 編集順をpositionで保持する。同じ元動画から複数の場面を作成できる。
type Clip struct {
	ProjectID uint64  `json:"-" gorm:"primaryKey;autoIncrement:false"`
	Project   Project `json:"-" gorm:"constraint:OnDelete:CASCADE"`
	Position  int     `json:"-" gorm:"primaryKey;autoIncrement:false;check:ck_position,position BETWEEN 1 AND 3"`
	SourceID  uint64  `json:"source_id,string" gorm:"not null;index"`
	Source    Source  `json:"-" gorm:"constraint:OnDelete:CASCADE"`
	StartUS   int64   `json:"start_us" gorm:"not null;check:ck_clip_range,start_us >= 0 AND end_us > start_us"`
	EndUS     int64   `json:"end_us" gorm:"not null"`
	CropX     int     `json:"crop_x" gorm:"not null;check:ck_crop_x,crop_x BETWEEN 0 AND 10000"`
	CropY     int     `json:"crop_y" gorm:"not null;check:ck_crop_y,crop_y BETWEEN 0 AND 10000"`
}

type ClipInput struct {
	SourceID uint64 `json:"source_id,string"`
	StartUS  *int64 `json:"start_us"`
	EndUS    *int64 `json:"end_us"`
	CropX    *int   `json:"crop_x"`
	CropY    *int   `json:"crop_y"`
}

type EditInput struct {
	Version uint64      `json:"version,string"`
	Clips   []ClipInput `json:"clips"`
}

type SavedEdit struct {
	Project Project `json:"project"`
	Clips   []Clip  `json:"clips"`
}
