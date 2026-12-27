package controller

import (
	"net/http"
	"strconv"

	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/labstack/echo/v4"
)

type ISourceController interface {
	Reserve(echo.Context) error
	GetSource(echo.Context) error
	Complete(echo.Context) error
	ReadURL(echo.Context) error
	SaveEdit(echo.Context) error
	DeleteSource(echo.Context) error
	Upload(echo.Context) error
	Read(echo.Context) error
}

type sourceController struct{ su usecase.ISourceUsecase }

func NewSourceController(su usecase.ISourceUsecase) ISourceController { return &sourceController{su} }

func sourceIDs(c echo.Context) (uint64, uint64, error) {
	pid, err := paramID(c, "projectId")
	if err != nil {
		return 0, 0, err
	}
	id, err := paramID(c, "sourceId")
	return pid, id, err
}

func (sc *sourceController) Reserve(c echo.Context) error {
	pid, err := paramID(c, "projectId")
	if err != nil {
		return err
	}
	var in model.ReserveInput
	if err := decode(c, &in); err != nil {
		return err
	}
	result, created, err := sc.su.Reserve(c.Request().Context(), session(c), pid, in)
	if err != nil {
		return err
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	return c.JSON(status, result)
}

func (sc *sourceController) GetSource(c echo.Context) error {
	pid, id, err := sourceIDs(c)
	if err != nil {
		return err
	}
	src, err := sc.su.GetSource(c.Request().Context(), session(c), pid, id)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]model.Source{"source": src})
}

func (sc *sourceController) Complete(c echo.Context) error {
	pid, id, err := sourceIDs(c)
	if err != nil {
		return err
	}
	src, err := sc.su.Complete(c.Request().Context(), session(c), pid, id)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]model.Source{"source": src})
}

func (sc *sourceController) ReadURL(c echo.Context) error {
	pid, id, err := sourceIDs(c)
	if err != nil {
		return err
	}
	link, err := sc.su.ReadURL(c.Request().Context(), session(c), pid, id)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, link)
}

func (sc *sourceController) SaveEdit(c echo.Context) error {
	pid, err := paramID(c, "projectId")
	if err != nil {
		return err
	}
	var in model.EditInput
	if err := decode(c, &in); err != nil {
		return err
	}
	out, err := sc.su.SaveEdit(c.Request().Context(), session(c), pid, in)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, out)
}

func (sc *sourceController) DeleteSource(c echo.Context) error {
	pid, id, err := sourceIDs(c)
	if err != nil {
		return err
	}
	var in model.VersionInput
	if err := decode(c, &in); err != nil {
		return err
	}
	version, err := sc.su.DeleteSource(c.Request().Context(), session(c), pid, id, in.Version)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusAccepted, map[string]string{"status": "deleting", "version": strconv.FormatUint(version, 10)})
}

func (sc *sourceController) Upload(c echo.Context) error {
	id, err := paramID(c, "sourceId")
	if err != nil {
		return err
	}
	r := c.Request()
	if r.Header.Get("Content-Type") != "video/mp4" {
		return model.ErrMedia
	}
	if r.ContentLength > model.MaxSourceBytes {
		return model.ErrTooLarge
	}
	if err := sc.su.Upload(r.Context(), id, c.QueryParam("token"), r.Body); err != nil {
		return err
	}
	return c.NoContent(http.StatusOK)
}

func (sc *sourceController) Read(c echo.Context) error {
	id, err := paramID(c, "sourceId")
	if err != nil {
		return err
	}
	data, err := sc.su.Read(c.Request().Context(), id, c.QueryParam("token"))
	if err != nil {
		return err
	}
	c.Response().Header().Set("Content-Disposition", "attachment; filename=source.mp4")
	return c.Blob(http.StatusOK, "video/mp4", data)
}
