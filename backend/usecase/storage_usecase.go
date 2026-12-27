package usecase

import (
	"context"
	"crypto/hmac"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"reeleditor/model"
)

// 署名には用途、素材、プロジェクト、利用者、認証、有効期限を含める。
func (su *sourceUsecase) signature(method string, id uint64, payload string) string {
	return hashToken(su.key, fmt.Sprintf("media-v1:%s:%d:%s", method, id, payload))
}

func (su *sourceUsecase) link(s model.Session, pid, id uint64, method string, until time.Time) model.Link {
	payload := fmt.Sprintf("%d.%d.%d.%d", s.UserID, s.Version, pid, until.Unix())
	token := payload + "." + su.signature(method, id, payload)
	return model.Link{URL: fmt.Sprintf("%s/__local-storage/%d?token=%s", su.origin, id, token), ExpiresAt: until}
}

func (su *sourceUsecase) verify(method string, id uint64, token string) (model.Session, uint64, bool) {
	if len(token) > 160 {
		return model.Session{}, 0, false
	}
	parts := strings.Split(token, ".")
	if len(parts) != 5 || !hmac.Equal([]byte(parts[4]), []byte(su.signature(method, id, strings.Join(parts[:4], ".")))) {
		return model.Session{}, 0, false
	}
	var values [4]uint64
	for i := range values {
		n, err := strconv.ParseUint(parts[i], 10, 63)
		if err != nil {
			return model.Session{}, 0, false
		}
		values[i] = n
	}
	s := model.Session{UserID: values[0], Version: values[1]}
	return s, values[2], time.Now().Unix() < int64(values[3])
}

func (su *sourceUsecase) Upload(ctx context.Context, id uint64, token string, r io.Reader) error {
	s, pid, ok := su.verify("PUT", id, token)
	if !ok {
		return model.ErrUpload
	}
	data, err := io.ReadAll(io.LimitReader(r, model.MaxSourceBytes+1))
	if err != nil {
		return model.ErrInvalid
	}
	if len(data) < 1 || len(data) > model.MaxSourceBytes {
		return model.ErrTooLarge
	}
	return su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		src, err := su.sr.GetSource(ctx, p.ID, id)
		if err != nil {
			return err
		}
		if src.State != "reserved" || expired(src) {
			return model.ErrUpload
		}
		return su.sr.SaveFile(ctx, model.SourceFile{SourceID: id, Data: data})
	})
}

func (su *sourceUsecase) ReadURL(ctx context.Context, s model.Session, pid, id uint64) (model.Link, error) {
	src, err := su.GetSource(ctx, s, pid, id)
	if err != nil {
		return model.Link{}, err
	}
	if src.State != "ready" {
		return model.Link{}, model.ErrNotFound
	}
	return su.link(s, pid, id, "GET", time.Now().UTC().Truncate(time.Second).Add(5*time.Minute)), nil
}

func (su *sourceUsecase) Read(ctx context.Context, id uint64, token string) ([]byte, error) {
	s, pid, ok := su.verify("GET", id, token)
	if !ok {
		return nil, model.ErrRead
	}
	var data []byte
	err := su.withProject(ctx, s, pid, func(ctx context.Context, p model.Project) error {
		src, err := su.sr.GetSource(ctx, p.ID, id)
		if err != nil {
			return err
		}
		if src.State != "ready" {
			return model.ErrRead
		}
		data, err = su.sr.GetFile(ctx, id)
		return err
	})
	return data, err
}
