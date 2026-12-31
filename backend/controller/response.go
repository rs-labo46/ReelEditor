package controller

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"reeleditor/model"

	"github.com/labstack/echo/v4"
)

type requestBody interface {
	model.LoginInput | model.SignupInput | model.CreateProjectInput |
		model.RenameProjectInput | model.VersionInput | model.DeleteProjectInput | model.ReserveInput |
		model.EditInput | model.RetireInput
}

// 1つのJSONだけを受け取り、想定外のフィールドを拒否する。
func decode[T requestBody](c echo.Context, in *T) error {
	r := c.Request()
	typ, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || typ != "application/json" {
		return model.ErrInvalid
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if dec.Decode(in) != nil || dec.Decode(&struct{}{}) != io.EOF {
		return model.ErrInvalid
	}
	return nil
}

func session(c echo.Context) model.Session {
	s, _ := c.Get("session").(model.Session)
	return s
}

func ErrorHandler(err error, c echo.Context) {
	if c.Response().Committed {
		return
	}
	var app *model.AppError
	var he *echo.HTTPError
	status := http.StatusInternalServerError
	if errors.As(err, &app) {
		switch app.Code {
		case "INVALID_INPUT":
			status = 400
		case "AUTH_REQUIRED", "AUTH_FAILED", "PASSWORD_MISMATCH":
			status = 401
		case "CSRF_INVALID", "UPLOAD_FORBIDDEN", "READ_FORBIDDEN":
			status = 403
		case "NOT_FOUND":
			status = 404
		case "EMAIL_USED", "PROJECT_LIMIT", "VERSION_CONFLICT", "PROJECT_NOT_EMPTY", "IDEMPOTENCY_CONFLICT",
			"SOURCE_LIMIT", "SOURCE_IN_USE", "ALREADY_UPLOADED", "EXPORT_NOT_READY":
			status = 409
		case "SOURCE_TOO_LARGE":
			status = 413
		case "MEDIA_INVALID":
			status = 415
		case "RATE_LIMITED":
			status = 429
		case "UNAVAILABLE":
			status = 503
		}
	} else if errors.As(err, &he) && he.Code >= 400 && he.Code < 500 {
		status = he.Code
		app = model.ErrInvalid
		if status == 404 {
			app = model.ErrNotFound
		}
	} else {
		app = model.ErrUnavailable
	}
	id := c.Response().Header().Get("X-Request-ID")
	if status >= 500 {
		c.Logger().Errorf("request_id=%s route=%s error_type=%T", id, c.Path(), err)
	}
	_ = c.JSON(status, model.ErrorResponse{
		Code:      app.Code,
		Message:   app.Message,
		RequestID: id,
	})
}
