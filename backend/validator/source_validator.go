package validator

import (
	"strings"

	"reeleditor/model"
)

type ISourceValidator interface {
	Reserve(model.ReserveInput) error
	Edit(uint64, model.EditInput, []model.Source) ([]model.Clip, error)
}

type sourceValidator struct{}

func NewSourceValidator() ISourceValidator { return &sourceValidator{} }

func (sv *sourceValidator) Reserve(in model.ReserveInput) error {
	n := in.OriginalName
	if !requestKey.MatchString(in.RequestKey) || !validName(n, 255) || strings.ContainsAny(n, `/\`) || !strings.HasSuffix(strings.ToLower(n), ".mp4") {
		return model.ErrInvalid
	}
	return nil
}

func (sv *sourceValidator) Edit(pid uint64, in model.EditInput, sources []model.Source) ([]model.Clip, error) {
	if in.Clips == nil || len(in.Clips) > 3 {
		return nil, model.ErrInvalid
	}
	durations := make(map[uint64]int64)
	for _, s := range sources {
		if s.ProjectID == pid && s.State == "ready" && !s.DeletePending && s.DurationUS != nil {
			durations[s.ID] = *s.DurationUS
		}
	}
	clips := make([]model.Clip, 0, len(in.Clips))
	var total int64
	for i, c := range in.Clips {
		if c.StartUS == nil || c.EndUS == nil || c.CropX == nil || c.CropY == nil {
			return nil, model.ErrInvalid
		}
		start, end, x, y := *c.StartUS, *c.EndUS, *c.CropX, *c.CropY
		if start < 0 || end <= start || end > durations[c.SourceID] || x < 0 || x > 10000 || y < 0 || y > 10000 {
			return nil, model.ErrInvalid
		}
		total += end - start
		clips = append(clips, model.Clip{ProjectID: pid, Position: i + 1, SourceID: c.SourceID, StartUS: start, EndUS: end, CropX: x, CropY: y})
	}
	if len(clips) > 0 && (total < 1_000_000 || total > 15_000_000) {
		return nil, model.ErrInvalid
	}
	return clips, nil
}
