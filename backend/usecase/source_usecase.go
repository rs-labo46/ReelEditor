package usecase

import (
	"context"
	"errors"
	"io"
	"time"

	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/validator"
)

type ISourceUsecase interface {
	Reserve(context.Context, model.Session, uint64, model.ReserveInput) (model.Reservation, bool, error)
	GetSource(context.Context, model.Session, uint64, uint64) (model.Source, error)
	Complete(context.Context, model.Session, uint64, uint64) (model.Source, error)
	ReadURL(context.Context, model.Session, uint64, uint64) (model.Link, error)
	Upload(context.Context, uint64, string, io.Reader) error
	Read(context.Context, uint64, string) ([]byte, error)
	SaveEdit(context.Context, model.Session, uint64, model.EditInput) (model.SavedEdit, error)
	DeleteSource(context.Context, model.Session, uint64, uint64, uint64) (uint64, error)
}

type sourceUsecase struct {
	sr     repository.ISourceRepository
	pr     repository.IProjectRepository
	ur     repository.IUserRepository
	tx     repository.ITransaction
	sv     validator.ISourceValidator
	mv     validator.IMediaValidator
	origin string
	key    []byte
}

func NewSourceUsecase(
	sr repository.ISourceRepository,
	pr repository.IProjectRepository,
	ur repository.IUserRepository,
	tx repository.ITransaction,
	sv validator.ISourceValidator,
	mv validator.IMediaValidator,
	origin string,
	key []byte,
) ISourceUsecase {
	// 転送URLの署名には、RefreshTokenのハッシュとは用途を分けた鍵を使う。
	mediaKey := []byte(hashToken(key, "reeleditor-storage-v1"))
	return &sourceUsecase{sr, pr, ur, tx, sv, mv, origin, mediaKey}
}

func (su *sourceUsecase) withProject(ctx context.Context, s model.Session, pid uint64, fn func(context.Context, model.Project) error) error {
	return withUser(ctx, s, su.tx, su.ur, func(ctx context.Context) error {
		p, err := su.pr.GetProjectByID(ctx, s.UserID, pid)
		if err != nil {
			return err
		}
		return fn(ctx, p)
	})
}

func expired(src model.Source) bool {
	return src.State == "reserved" && (src.UploadExpiresAt == nil || !time.Now().Before(*src.UploadExpiresAt))
}

func (su *sourceUsecase) Reserve(
	ctx context.Context,
	s model.Session,
	pid uint64,
	in model.ReserveInput,
) (model.Reservation, bool, error) {
	var out model.Reservation
	if err := su.sv.Reserve(in); err != nil {
		return out, false, err
	}
	var created bool
	err := su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		src, err := su.sr.GetByKey(ctx, pid, in.RequestKey)
		switch {
		case err == nil:
			if src.DeletePending || src.OriginalName != in.OriginalName {
				return model.ErrKey
			}
			if expired(src) {
				src.State = "expired"
			}
		case errors.Is(err, model.ErrNotFound):
			if p.SourceCount >= 3 {
				// 使えない予約だけを回収し、検査済みの動画は残す。
				list, err := su.sr.GetSources(ctx, pid)
				if err != nil {
					return err
				}
				for _, old := range list {
					if old.State != "invalid" && old.State != "expired" && !expired(old) {
						continue
					}
					if err := su.remove(ctx, &old); err != nil {
						return err
					}
					p.SourceCount--
				}
			}
			if p.SourceCount >= 3 {
				return model.ErrSourceLimit
			}
			end := time.Now().UTC().Truncate(time.Second).Add(5 * time.Minute)
			src = model.Source{ProjectID: pid, RequestKey: in.RequestKey, OriginalName: in.OriginalName, State: "reserved", UploadExpiresAt: &end}
			if err := su.sr.CreateSource(ctx, &src); err != nil {
				return err
			}
			// 本保存までは画面が持つ版番号を変えない。
			p.SourceCount++
			if err := su.pr.UpdateProject(ctx, &p); err != nil {
				return err
			}
			created = true
		default:
			return err
		}
		out.Source = src
		if src.State == "reserved" {
			out.Upload = &model.Upload{Link: su.link(s, pid, src.ID, "PUT", *src.UploadExpiresAt), Method: "PUT",
				Headers: []model.Header{{Name: "Content-Type", Value: "video/mp4"}}}
		}
		return nil
	})
	return out, created, err
}

func (su *sourceUsecase) GetSource(ctx context.Context, s model.Session, pid, id uint64) (model.Source, error) {
	var src model.Source
	err := su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		var err error
		src, err = su.sr.GetSource(ctx, p.ID, id)
		if expired(src) {
			src.State = "expired"
		}
		return err
	})
	return src, err
}

// 送信前の到着確認はreservedを返す。重い検査中はDBロックを持たない。
func (su *sourceUsecase) Complete(ctx context.Context, s model.Session, pid, id uint64) (model.Source, error) {
	var src model.Source
	var data []byte
	err := su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		var err error
		src, err = su.sr.GetSource(ctx, p.ID, id)
		if err != nil || src.State != "reserved" {
			return err
		}
		if expired(src) {
			src.State = "expired"
			return nil
		}
		data, err = su.sr.GetFile(ctx, id)
		if errors.Is(err, model.ErrNotFound) {
			return nil
		}
		return err
	})
	if err != nil || len(data) == 0 {
		return src, err
	}
	info, probeErr := su.mv.Inspect(ctx, data)
	if probeErr != nil && !errors.Is(probeErr, model.ErrMedia) {
		return src, probeErr
	}
	err = su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		var err error
		src, err = su.sr.GetSource(ctx, p.ID, id)
		if err != nil || src.State != "reserved" {
			return err
		}
		switch {
		case expired(src):
			src.State = "expired"
		case probeErr != nil:
			src.State = "invalid"
			code := model.ErrMedia.Code
			src.FailureCode = &code
		default:
			src.State = "ready"
			src.MediaInfo = info
		}
		src.UploadExpiresAt = nil
		if src.State != "ready" {
			if err := su.sr.DeleteFile(ctx, id); err != nil {
				return err
			}
		}
		return su.sr.UpdateSource(ctx, &src)
	})
	return src, err
}

func (su *sourceUsecase) SaveEdit(
	ctx context.Context,
	s model.Session,
	pid uint64,
	in model.EditInput,
) (model.SavedEdit, error) {
	var out model.SavedEdit
	if in.Version == 0 {
		return out, model.ErrInvalid
	}
	err := su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		if p.Version != in.Version {
			return model.ErrConflict
		}
		sources, err := su.sr.GetSources(ctx, pid)
		if err != nil {
			return err
		}
		clips, err := su.sv.Edit(pid, in, sources)
		if err != nil {
			return err
		}
		if err := su.sr.ReplaceClips(ctx, pid, clips); err != nil {
			return err
		}
		p.Version++
		p.ClipCount = len(clips)
		if err := su.pr.UpdateProject(ctx, &p); err != nil {
			return err
		}
		out = model.SavedEdit{Project: p, Clips: clips}
		return nil
	})
	return out, err
}

func (su *sourceUsecase) remove(ctx context.Context, src *model.Source) error {
	if err := su.sr.DeleteFile(ctx, src.ID); err != nil {
		return err
	}
	src.DeletePending = true
	src.OriginalName = "-"
	src.MediaInfo = model.MediaInfo{}
	src.UploadExpiresAt = nil
	return su.sr.UpdateSource(ctx, src)
}

func (su *sourceUsecase) DeleteSource(
	ctx context.Context,
	s model.Session,
	pid,
	id,
	version uint64,
) (uint64, error) {
	if version == 0 {
		return 0, model.ErrInvalid
	}
	nextVersion := version
	err := su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		if p.Version != version {
			return model.ErrConflict
		}
		src, err := su.sr.GetForDelete(ctx, pid, id)
		if err != nil {
			return err
		}
		// 予約時に回収済みの場合、保存前の一覧から届く削除要求で二重に減算しない。
		if src.DeletePending {
			return nil
		}
		clips, err := su.sr.GetClips(ctx, pid)
		if err != nil {
			return err
		}
		for _, clip := range clips {
			if clip.SourceID == id {
				return model.ErrSourceUsed
			}
		}
		if err := su.remove(ctx, &src); err != nil {
			return err
		}
		p.SourceCount--
		p.Version++
		nextVersion = p.Version
		return su.pr.UpdateProject(ctx, &p)
	})
	return nextVersion, err
}
