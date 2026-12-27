package validator

import (
	"errors"
	"reeleditor/model"
	"strings"
	"testing"
)

func sourcePtr[T int | int64](v T) *T { return &v }

func TestSourceReserveValidator(t *testing.T) {
	v := NewSourceValidator()
	for _, tc := range []struct {
		name, key, file string
		want            error
	}{
		{"valid", "request-1", "動画.MP4", nil}, {"short key", "short", "a.mp4", model.ErrInvalid}, {"empty", "request-1", "", model.ErrInvalid}, {"long", "request-1", strings.Repeat("a", 252) + ".mp4", model.ErrInvalid}, {"slash", "request-1", "a/b.mp4", model.ErrInvalid}, {"backslash", "request-1", `a\b.mp4`, model.ErrInvalid}, {"control", "request-1", "a\x00.mp4", model.ErrInvalid}, {"extension", "request-1", "a.mov", model.ErrInvalid},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := v.Reserve(model.ReserveInput{RequestKey: tc.key, OriginalName: tc.file}); !errors.Is(err, tc.want) {
				t.Fatalf("got %v want %v", err, tc.want)
			}
		})
	}
}
func TestSourceEditValidator(t *testing.T) {
	v := NewSourceValidator()
	for _, tc := range []struct {
		name   string
		change func(*model.EditInput, *model.Source)
		want   error
	}{
		{"valid", func(*model.EditInput, *model.Source) {}, nil},
		{"empty", func(i *model.EditInput, _ *model.Source) { i.Clips = []model.ClipInput{} }, nil},
		{"nil", func(i *model.EditInput, _ *model.Source) { i.Clips = nil }, model.ErrInvalid},
		{"four clips", func(i *model.EditInput, _ *model.Source) { c := i.Clips[0]; i.Clips = append(i.Clips, c, c, c) }, model.ErrInvalid},
		{"missing start", func(i *model.EditInput, _ *model.Source) { i.Clips[0].StartUS = nil }, model.ErrInvalid},
		{"missing end", func(i *model.EditInput, _ *model.Source) { i.Clips[0].EndUS = nil }, model.ErrInvalid},
		{"missing x", func(i *model.EditInput, _ *model.Source) { i.Clips[0].CropX = nil }, model.ErrInvalid},
		{"missing y", func(i *model.EditInput, _ *model.Source) { i.Clips[0].CropY = nil }, model.ErrInvalid},
		{"negative start", func(i *model.EditInput, _ *model.Source) { i.Clips[0].StartUS = sourcePtr(int64(-1)) }, model.ErrInvalid},
		{"zero length", func(i *model.EditInput, _ *model.Source) { i.Clips[0].EndUS = sourcePtr(int64(0)) }, model.ErrInvalid},
		{"past duration", func(i *model.EditInput, _ *model.Source) { i.Clips[0].EndUS = sourcePtr(int64(20_000_001)) }, model.ErrInvalid},
		{"x negative", func(i *model.EditInput, _ *model.Source) { i.Clips[0].CropX = sourcePtr(-1) }, model.ErrInvalid},
		{"x high", func(i *model.EditInput, _ *model.Source) { i.Clips[0].CropX = sourcePtr(10001) }, model.ErrInvalid},
		{"y negative", func(i *model.EditInput, _ *model.Source) { i.Clips[0].CropY = sourcePtr(-1) }, model.ErrInvalid},
		{"y high", func(i *model.EditInput, _ *model.Source) { i.Clips[0].CropY = sourcePtr(10001) }, model.ErrInvalid},
		{"short total", func(i *model.EditInput, _ *model.Source) { i.Clips[0].EndUS = sourcePtr(int64(999999)) }, model.ErrInvalid},
		{"long total", func(i *model.EditInput, _ *model.Source) { i.Clips[0].EndUS = sourcePtr(int64(15_000_001)) }, model.ErrInvalid},
		{"max total", func(i *model.EditInput, _ *model.Source) { i.Clips[0].EndUS = sourcePtr(int64(15_000_000)) }, nil},
		{"wrong project", func(_ *model.EditInput, s *model.Source) { s.ProjectID = 99 }, model.ErrInvalid},
		{"not ready", func(_ *model.EditInput, s *model.Source) { s.State = "reserved" }, model.ErrInvalid},
		{"deleted", func(_ *model.EditInput, s *model.Source) { s.DeletePending = true }, model.ErrInvalid},
		{"no duration", func(_ *model.EditInput, s *model.Source) { s.DurationUS = nil }, model.ErrInvalid},
		{"unknown source", func(i *model.EditInput, _ *model.Source) { i.Clips[0].SourceID = 99 }, model.ErrInvalid},
		{"ordered clips", func(i *model.EditInput, _ *model.Source) {
			i.Clips = append(i.Clips, model.ClipInput{SourceID: 2, StartUS: sourcePtr(int64(1_000_000)), EndUS: sourcePtr(int64(2_000_000)), CropX: sourcePtr(10000), CropY: sourcePtr(0)})
		}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := model.Source{ID: 2, ProjectID: 1, State: "ready", MediaInfo: model.MediaInfo{DurationUS: sourcePtr(int64(20_000_000))}}
			in := model.EditInput{Version: 1, Clips: []model.ClipInput{{SourceID: 2, StartUS: sourcePtr(int64(0)), EndUS: sourcePtr(int64(1_000_000)), CropX: sourcePtr(0), CropY: sourcePtr(10000)}}}
			tc.change(&in, &s)
			got, err := v.Edit(1, in, []model.Source{s})
			if !errors.Is(err, tc.want) {
				t.Fatalf("got %v want %v", err, tc.want)
			}
			if err != nil {
				if got != nil {
					t.Fatal("invalid clips returned")
				}
				return
			}
			if got == nil || len(got) != len(in.Clips) {
				t.Fatal("wrong clip count")
			}
			for j, c := range got {
				want := in.Clips[j]
				if c.ProjectID != 1 || c.Position != j+1 || c.SourceID != want.SourceID || c.StartUS != *want.StartUS || c.EndUS != *want.EndUS || c.CropX != *want.CropX || c.CropY != *want.CropY {
					t.Fatalf("wrong clip: %+v", c)
				}
			}
		})
	}
}
