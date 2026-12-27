package model

import "time"

const MaxSourceBytes = 25_000_000

// 検査前の項目は、0やfalseではなくJSONのnullで返す。
type MediaInfo struct {
	SizeBytes     *int64  `json:"size_bytes"`
	DurationUS    *int64  `json:"duration_us"`
	Width         *int    `json:"width"`
	Height        *int    `json:"height"`
	Rotation      *int    `json:"rotation"`
	FPSNum        *int    `json:"fps_num"`
	FPSDen        *int    `json:"fps_den"`
	SARNum        *int    `json:"sar_num"`
	SARDen        *int    `json:"sar_den"`
	VideoOriginUS *int64  `json:"video_origin_us"`
	AudioOffsetUS *int64  `json:"audio_offset_us"`
	AudioLayout   *string `json:"audio_layout"`
	HasAudio      *bool   `json:"has_audio"`
	SHA256        *string `json:"sha256" gorm:"size:64"`
}

type Source struct {
	ID              uint64  `json:"id,string" gorm:"primaryKey"`
	ProjectID       uint64  `json:"-" gorm:"not null;uniqueIndex:uq_source_key"`
	Project         Project `json:"-" gorm:"constraint:OnDelete:CASCADE"`
	RequestKey      string  `json:"-" gorm:"not null;size:128;uniqueIndex:uq_source_key"`
	OriginalName    string  `json:"original_name" gorm:"not null;size:255"`
	State           string  `json:"state" gorm:"not null;check:ck_source_state,state IN ('reserved','ready','invalid','expired')"`
	MediaInfo       `gorm:"embedded"`
	FailureCode     *string    `json:"failure_code"`
	DeletePending   bool       `json:"delete_pending" gorm:"not null;default:false"`
	UploadExpiresAt *time.Time `json:"upload_expires_at" gorm:"index"`
	CreatedAt       time.Time  `json:"-"`
	UpdatedAt       time.Time  `json:"-"`
}

// プロジェクト一覧や詳細の取得時に動画本体を読み込まない。
type SourceFile struct {
	SourceID uint64 `gorm:"primaryKey;autoIncrement:false"`
	Source   Source `gorm:"constraint:OnDelete:CASCADE"`
	Data     []byte `json:"-" gorm:"type:bytea;not null;check:ck_file_size,octet_length(data) BETWEEN 1 AND 25000000"`
}

type ReserveInput struct {
	RequestKey   string `json:"request_key"`
	OriginalName string `json:"original_name"`
}

type Link struct {
	URL       string    `json:"url"`
	ExpiresAt time.Time `json:"expires_at"`
}

type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type Upload struct {
	Link
	Method  string   `json:"method"`
	Headers []Header `json:"headers"`
}

type Reservation struct {
	Source Source  `json:"source"`
	Upload *Upload `json:"upload"`
}

var (
	ErrSourceLimit = &AppError{"SOURCE_LIMIT", "元動画は最大3本です"}
	ErrSourceUsed  = &AppError{"SOURCE_IN_USE", "編集中の元動画は削除できません"}
	ErrUpload      = &AppError{"UPLOAD_FORBIDDEN", "送信リンクが利用できません"}
	ErrRead        = &AppError{"READ_FORBIDDEN", "読み込みリンクが利用できません"}
	ErrUploaded    = &AppError{"ALREADY_UPLOADED", "元動画は到着済みです"}
	ErrTooLarge    = &AppError{"SOURCE_TOO_LARGE", "元動画は1バイトから25MBまでです"}
	ErrMedia       = &AppError{"MEDIA_INVALID", "対応するMP4を選択してください"}
)
