package middleware

import (
	"reeleditor/model"

	"github.com/labstack/echo/v4"
)

// 動画の送受信と検査が同時にメモリを使い過ぎないよう、1プロセスの実行数を絞る。
func MediaLimit(max int) echo.MiddlewareFunc {
	slots := make(chan struct{}, max)
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			select {
			case slots <- struct{}{}:
				defer func() { <-slots }()
				return next(c)
			default:
				c.Response().Header().Set("Retry-After", "3")
				return model.ErrLimited
			}
		}
	}
}
