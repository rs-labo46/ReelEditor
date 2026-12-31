package middleware

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/labstack/echo/v4"
)

// 認証リクエストの最大Body容量（16KiB）。
const maxAuthBodySize = 16 * 1024

type RateLimitMiddleware struct {
	ru usecase.IRateLimitUsecase
}

func NewRateLimitMiddleware(ru usecase.IRateLimitUsecase) *RateLimitMiddleware {
	return &RateLimitMiddleware{ru: ru}
}

// 会員登録のアクセス回数を制限する。
func (m *RateLimitMiddleware) SignupLimiter(limit int, period time.Duration) echo.MiddlewareFunc {
	return m.authLimiter("signup", limit, period)
}

// ログインのアクセス回数を制限する。
func (m *RateLimitMiddleware) LoginLimiter(limit int, period time.Duration) echo.MiddlewareFunc {
	return m.authLimiter("login", limit, period)
}

// Refreshなど、IP単位のアクセス回数を制限する。
func (m *RateLimitMiddleware) IPLimiter(action string, limit int, period time.Duration) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			ip := usecase.RateLimitIPKey(c.RealIP())
			if err := m.check(c, action, ip, limit, period); err != nil {
				return err
			}
			return next(c)
		}
	}
}

// 会員登録とログインはIP・メールアドレスの両方で制限。
func (m *RateLimitMiddleware) authLimiter(action string, limit int, period time.Duration) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			// 不正なBodyを送るリクエストもIP単位の集計対象。
			ip := usecase.RateLimitIPKey(c.RealIP())
			if err := m.check(c, action, ip, limit, period); err != nil {
				return err
			}

			email, err := extractEmailFromJSONBody(c)
			if err != nil {
				return err
			}

			// 既存のメール単位の制限を維持する。
			if err := m.check(c, action+"-email", email, 8, 15*time.Minute); err != nil {
				return err
			}

			return next(c)
		}
	}
}

// アクセスの許可判定はUsecase、エラーのJSON化は共通ErrorHandlerに委譲する。
func (m *RateLimitMiddleware) check(c echo.Context, action, key string, limit int, period time.Duration) error {
	retry, err := m.ru.Allow(c.Request().Context(), action, key, limit, period)
	writeRateLimitHeaders(c, retry)
	return err
}

func writeRateLimitHeaders(c echo.Context, retry int) {
	if retry > 0 {
		c.Response().Header().Set("Retry-After", strconv.Itoa(retry))
	}
}

// JSONのBodyからメールを取得し、Controllerが再読込できるようBodyを復元する。
func extractEmailFromJSONBody(c echo.Context) (string, error) {
	req := c.Request()
	if req == nil || req.Body == nil {
		return "", model.ErrInvalid
	}

	body := req.Body
	defer body.Close()

	// 最大容量+1バイトまで読み、容量超過を検出。
	data, err := io.ReadAll(io.LimitReader(body, maxAuthBodySize+1))
	if err != nil {
		// RouterのBodyLimitが返した413を400に変換しない。
		var he *echo.HTTPError
		if errors.As(err, &he) && he.Code == http.StatusRequestEntityTooLarge {
			return "", he
		}
		return "", model.ErrInvalid
	}
	if len(data) > maxAuthBodySize {
		return "", echo.NewHTTPError(http.StatusRequestEntityTooLarge)
	}

	req.Body = io.NopCloser(bytes.NewReader(data))

	var payload struct {
		Email string `json:"email"`
	}
	if err := json.Unmarshal(data, &payload); err != nil {
		return "", model.ErrInvalid
	}

	email := strings.ToLower(strings.TrimSpace(payload.Email))
	if email == "" || len(email) > 254 {
		return "", model.ErrInvalid
	}

	return email, nil
}

// 認証済みAPIでは、接続元が変わっても同じ利用者の試行回数を制限する。
func (m *RateLimitMiddleware) UserLimiter(action string, limit int, period time.Duration) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			s, ok := c.Get("session").(model.Session)
			if !ok || s.UserID == 0 {
				return model.ErrAuth
			}
			if err := m.check(c, action, strconv.FormatUint(s.UserID, 10), limit, period); err != nil {
				return err
			}
			return next(c)
		}
	}
}
