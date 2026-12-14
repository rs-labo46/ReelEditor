package model

// APIに返していいエラーだけを定義。SQLの詳細は含めない。
type AppError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *AppError) Error() string { return e.Code }

var (
	ErrInvalid     = &AppError{"INVALID_INPUT", "入力内容を確認してください"}
	ErrEmailUsed   = &AppError{"EMAIL_USED", "このメールは登録済みです"}
	ErrAuth        = &AppError{"AUTH_REQUIRED", "ログインが必要です"}
	ErrLogin       = &AppError{"AUTH_FAILED", "ログインできません"}
	ErrCSRF        = &AppError{"CSRF_INVALID", "CSRFの確認に失敗しました"}
	ErrLimited     = &AppError{"RATE_LIMITED", "時間をおいてから再試行してください"}
	ErrNotFound    = &AppError{"NOT_FOUND", "対象が見つかりません"}
	ErrUnavailable = &AppError{"UNAVAILABLE", "時間をおいてから再試行してください"}
)
