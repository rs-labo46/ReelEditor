package controller

import (
	"net/http"

	"reeleditor/model"

	"github.com/labstack/echo/v4"
)

type IConfigController interface {
	Config(c echo.Context) error
}

type configController struct {
	config model.ConfigResponse
}

func NewConfigController(config model.ConfigResponse) IConfigController {
	return &configController{config: config}
}

// クライアントに公開する設定情報を返す。
func (cc *configController) Config(c echo.Context) error {
	return c.JSON(http.StatusOK, cc.config)
}
