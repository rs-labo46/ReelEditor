package middleware

import (
	"errors"
	"net/http/httptest"
	"reeleditor/model"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestMediaLimit(t *testing.T) {
	e := echo.New()
	w := httptest.NewRecorder()
	c := e.NewContext(httptest.NewRequest("POST", "/", nil), w)
	limit := MediaLimit(1)
	called := 0
	second := limit(func(echo.Context) error { called++; return nil })
	first := limit(func(echo.Context) error { return second(c) })
	if err := first(c); !errors.Is(err, model.ErrLimited) || called != 0 || w.Header().Get("Retry-After") != "3" {
		t.Fatal("処理枠が埋まっているときは新たなFFmpeg処理を開始しない")
	}
	if err := second(c); err != nil || called != 1 {
		t.Fatal("エラー後に枠が解放されませんでした")
	}
}
