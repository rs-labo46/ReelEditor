package controller

import (
	"net/http"
	"strconv"

	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/labstack/echo/v4"
)

type IProjectController interface {
	GetAllProjects(echo.Context) error
	GetProjectByID(echo.Context) error
	CreateProject(echo.Context) error
	UpdateProject(echo.Context) error
	DeleteProject(echo.Context) error
}

type projectController struct{ pu usecase.IProjectUsecase }

func NewProjectController(pu usecase.IProjectUsecase) IProjectController {
	return &projectController{pu}
}

func paramID(c echo.Context, key string) (uint64, error) {
	raw := c.Param(key)
	id, err := strconv.ParseUint(raw, 10, 63)
	if err != nil || id == 0 || strconv.FormatUint(id, 10) != raw {
		return 0, model.ErrInvalid
	}
	return id, nil
}

func (pc *projectController) GetAllProjects(c echo.Context) error {
	list, err := pc.pu.GetAllProjects(c.Request().Context(), session(c))
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, list)
}

func (pc *projectController) GetProjectByID(c echo.Context) error {
	id, err := paramID(c, "projectId")
	if err != nil {
		return err
	}
	detail, err := pc.pu.GetProjectByID(c.Request().Context(), session(c), id)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, detail)
}

func (pc *projectController) CreateProject(c echo.Context) error {
	var in model.CreateProjectInput
	if err := decode(c, &in); err != nil {
		return err
	}
	p, created, err := pc.pu.CreateProject(c.Request().Context(), session(c), in)
	if err != nil {
		return err
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	return c.JSON(status, map[string]model.Project{"project": p})
}

func (pc *projectController) UpdateProject(c echo.Context) error {
	id, err := paramID(c, "projectId")
	if err != nil {
		return err
	}
	var in model.RenameProjectInput
	if err := decode(c, &in); err != nil {
		return err
	}
	p, err := pc.pu.UpdateProject(c.Request().Context(), session(c), id, in)
	if err != nil {
		return err
	}
	return c.JSON(http.StatusOK, map[string]model.Project{"project": p})
}

func (pc *projectController) DeleteProject(c echo.Context) error {
	id, err := paramID(c, "projectId")
	if err != nil {
		return err
	}
	var in model.VersionInput
	if err := decode(c, &in); err != nil {
		return err
	}
	if err := pc.pu.DeleteProject(c.Request().Context(), session(c), id, in); err != nil {
		return err
	}
	return c.NoContent(http.StatusNoContent)
}
