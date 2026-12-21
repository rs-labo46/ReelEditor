package middleware

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"reeleditor/model"
	"testing"

	"github.com/labstack/echo/v4"
)

func TestCSRFRandomFailure(t *testing.T) {
	e := echo.New()
	w := httptest.NewRecorder()
	c := e.NewContext(httptest.NewRequest(http.MethodGet, "/api/csrf", nil), w)
	called := false
	reads := 0
	err := csrfWithRandom("http://localhost:3000", false, func(data []byte) (int, error) {
		reads++
		if len(data) != 32 {
			t.Fatal("wrong entropy size")
		}
		return 0, errors.New("entropy unavailable")
	})(func(echo.Context) error { called = true; return nil })(c)
	if !errors.Is(err, model.ErrUnavailable) || called || reads != 1 || c.Get("csrf") != nil || len(w.Result().Cookies()) != 0 {
		t.Fatal("entropy failure must not issue a token or reach controller")
	}
}
