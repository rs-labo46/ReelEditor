package usecase

import (
	"context"
	"errors"
	"strings"

	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/validator"
)

type IProjectUsecase interface {
	GetForExport(context.Context, model.Session, uint64, uint64) (model.ProjectDetail, error)
	GetAllProjects(context.Context, model.Session) (model.ProjectList, error)
	GetProjectByID(context.Context, model.Session, uint64) (model.ProjectDetail, error)
	CreateProject(context.Context, model.Session, model.CreateProjectInput) (model.Project, bool, error)
	UpdateProject(context.Context, model.Session, uint64, model.RenameProjectInput) (model.Project, error)
	DeleteProject(context.Context, model.Session, uint64, model.DeleteProjectInput) error
}

type projectUsecase struct {
	pr repository.IProjectRepository
	sr repository.ISourceRepository
	pv validator.IProjectValidator
	ur repository.IUserRepository
	tx repository.ITransaction
}

func NewProjectUsecase(
	pr repository.IProjectRepository,
	sr repository.ISourceRepository,
	pv validator.IProjectValidator,
	ur repository.IUserRepository,
	tx repository.ITransaction,
) IProjectUsecase {
	return &projectUsecase{pr, sr, pv, ur, tx}
}

// 同じ利用者の同時操作を直列化する。ロック後に認証の有効性を再確認する。
func withUser(ctx context.Context, s model.Session, tx repository.ITransaction, ur repository.IUserRepository, fn func(context.Context) error) error {
	return tx.Within(ctx, func(ctx context.Context) error {
		u, err := ur.LockUser(ctx, s.UserID)
		if err = checkSession(u, s, err); err != nil {
			return err
		}
		return fn(ctx)
	})
}

func (pu *projectUsecase) GetAllProjects(ctx context.Context, s model.Session) (model.ProjectList, error) {
	list, err := pu.pr.GetAllProjects(ctx, s.UserID)
	return model.ProjectList{Projects: list, UsedSlots: len(list), Limit: model.MaxProjects}, err
}

func (pu *projectUsecase) GetProjectByID(
	ctx context.Context,
	s model.Session,
	id uint64,
) (model.ProjectDetail, error) {
	var out model.ProjectDetail
	err := withUser(ctx, s, pu.tx, pu.ur, func(ctx context.Context) error {
		var err error
		out.Project, err = pu.pr.GetProjectByID(ctx, s.UserID, id)
		if err != nil {
			return err
		}
		out.Sources, err = pu.sr.GetSources(ctx, id)
		if err != nil {
			return err
		}
		out.Clips, err = pu.sr.GetClips(ctx, id)
		return err
	})
	return out, err
}

func (pu *projectUsecase) CreateProject(
	ctx context.Context,
	s model.Session,
	in model.CreateProjectInput,
) (model.Project, bool, error) {
	name := strings.TrimSpace(in.Name)
	if !pu.pv.Name(name) || !pu.pv.Key(in.CreateKey) {
		return model.Project{}, false, model.ErrInvalid
	}
	var p model.Project
	var created bool
	err := withUser(ctx, s, pu.tx, pu.ur, func(ctx context.Context) error {
		old, err := pu.pr.GetByKey(ctx, s.UserID, in.CreateKey)
		if err == nil {
			if old.RemovedAt != nil || old.InitialName != name {
				return model.ErrKey
			}
			p = old
			return nil
		}
		if !errors.Is(err, model.ErrNotFound) {
			return err
		}
		list, err := pu.pr.GetAllProjects(ctx, s.UserID)
		if err != nil {
			return err
		}
		if len(list) >= model.MaxProjects {
			return model.ErrLimit
		}
		p = model.Project{UserID: s.UserID, Name: name, InitialName: name, Version: 1, CreateKey: in.CreateKey}
		created = true
		return pu.pr.CreateProject(ctx, &p)
	})
	return p, created, err
}

func (pu *projectUsecase) UpdateProject(
	ctx context.Context,
	s model.Session,
	id uint64,
	in model.RenameProjectInput,
) (model.Project, error) {
	name := strings.TrimSpace(in.Name)
	if !pu.pv.Name(name) || in.Version == 0 {
		return model.Project{}, model.ErrInvalid
	}
	var p model.Project
	err := withUser(ctx, s, pu.tx, pu.ur, func(ctx context.Context) error {
		current, err := pu.pr.GetProjectByID(ctx, s.UserID, id)
		if err != nil {
			return err
		}
		if current.Version != in.Version {
			return model.ErrConflict
		}
		p = current
		p.Name = name
		p.Version++
		return pu.pr.UpdateProject(ctx, &p)
	})
	return p, err
}

func (pu *projectUsecase) DeleteProject(
	ctx context.Context,
	s model.Session,
	id uint64,
	in model.DeleteProjectInput,
) error {
	if in.Version == 0 {
		return model.ErrInvalid
	}
	return withUser(ctx, s, pu.tx, pu.ur, func(ctx context.Context) error {
		p, err := pu.pr.GetProjectByID(ctx, s.UserID, id)
		if err != nil {
			return err
		}
		if p.Version != in.Version {
			return model.ErrConflict
		}
		if !in.DeleteContents && (p.SourceCount != 0 || p.ClipCount != 0) {
			return model.ErrNotEmpty
		}
		return pu.pr.DeleteProject(ctx, p)
	})
}

// 変換はブラウザで行う。開始時とダウンロード前に同じ保存版を確認する。
func (pu *projectUsecase) GetForExport(
	ctx context.Context,
	s model.Session,
	id,
	version uint64,
) (model.ProjectDetail, error) {
	d, err := pu.GetProjectByID(ctx, s, id)
	if err != nil {
		return model.ProjectDetail{}, err
	}
	if d.Project.Version != version {
		return model.ProjectDetail{}, model.ErrConflict
	}
	if len(d.Clips) == 0 || len(d.Clips) != d.Project.ClipCount {
		return model.ProjectDetail{}, model.ErrExport
	}
	ready := make(map[uint64]bool)
	for _, src := range d.Sources {
		ready[src.ID] = src.State == "ready" && !src.DeletePending && src.SHA256 != nil
	}
	for _, clip := range d.Clips {
		if !ready[clip.SourceID] {
			return model.ProjectDetail{}, model.ErrExport
		}
	}
	return d, nil
}
