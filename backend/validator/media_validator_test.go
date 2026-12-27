package validator

import (
	"context"
	"encoding/json"
	"errors"
	"reeleditor/model"
	"testing"
)

func TestMediaProfile(t *testing.T) {
	valid := stream{Type: "video", Codec: "h264", Width: 1080, Height: 1920, Pixel: "yuv420p", FPS: "30/1", TimeBase: "1/90000", Start: "0", Duration: "60"}
	var p probe
	p.Format.Duration = "60"
	p.Format.Name = "mov,mp4,m4a,3gp,3g2,mj2"
	p.Format.Tags.Brand = "isom"
	p.Streams = []stream{valid}
	got, err := parseProbe(p)
	if err != nil || *got.DurationUS != 60_000_000 || *got.SARNum != 1 || *got.HasAudio {
		t.Fatal("上限内の無音MP4を受け付けませんでした")
	}
	for name, change := range map[string]func(*stream){
		"duration":          func(v *stream) { v.Duration = "60.000001" },
		"start":             func(v *stream) { v.Start = "NaN" },
		"size":              func(v *stream) { v.Width = 1081 },
		"internal size":     func(v *stream) { v.CodedWidth = 1921 },
		"fps":               func(v *stream) { v.FPS = "30001/1000" },
		"hdr":               func(v *stream) { v.Transfer = "smpte2084" },
		"unsupported codec": func(v *stream) { v.Codec = "hevc" },
		"aspect ratio":      func(v *stream) { v.SAR = "9:1" },
		"timebase":          func(v *stream) { v.TimeBase = "1/0" },
		"cover art":         func(v *stream) { v.Disposition.Attached = 1 },
	} {
		t.Run(name, func(t *testing.T) {
			v := valid
			change(&v)
			q := p
			q.Streams = []stream{v}
			if _, err := parseProbe(q); !errors.Is(err, model.ErrMedia) {
				t.Fatalf("検査結果 %v", err)
			}
		})
	}
	audio := stream{Type: "audio", Codec: "aac", TimeBase: "1/48000", Start: "-0.025", Channels: 1, Layout: "mono"}
	p.Streams = []stream{valid, audio}
	got, err = parseProbe(p)
	if err != nil || *got.AudioOffsetUS != -25000 || !*got.HasAudio {
		t.Fatal("音声の開始時刻を保持できません")
	}
	for _, a := range []stream{{Type: "audio", Codec: "aac"}, {Type: "audio", Codec: "aac", Channels: 2, Layout: "stereo", TimeBase: "0/0"}, {Type: "audio", Codec: "aac", Channels: 1, Layout: "mono", TimeBase: "1/44100", Start: "n/a"}} {
		p.Streams = []stream{valid, a}
		if _, err := parseProbe(p); !errors.Is(err, model.ErrMedia) {
			t.Fatalf("不正な音声を許可しました %v", err)
		}
	}
	p.Format.Duration = "61"
	p.Streams = []stream{valid}
	if _, err := parseProbe(p); !errors.Is(err, model.ErrMedia) {
		t.Fatal("上限を超えたファイルを受け付けました")
	}
}

func TestRotation(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want int
		ok   bool
	}{
		{`{"tags":{"rotate":"-90"}}`, 270, true},
		{`{"tags":{"rotate":"45"}}`, 45, false},
		{`{"tags":{"rotate":"abc"}}`, 0, false},
		{`{"side_data_list":[{"side_data_type":"other"},{"side_data_type":"Display Matrix","rotation":-90}],"tags":{"rotate":"270"}}`, 270, true},
		{`{"side_data_list":[{"side_data_type":"Display Matrix","rotation":-90}],"tags":{"rotate":"90"}}`, 0, false},
		{`{"side_data_list":[{"side_data_type":"Display Matrix"}]}`, 0, false},
	} {
		var v stream
		if err := json.Unmarshal([]byte(tc.raw), &v); err != nil {
			t.Fatal(err)
		}
		if got, ok := rotation(v); ok != tc.ok || (ok && got != tc.want) {
			t.Errorf("回転情報 %s = %d, %t", tc.raw, got, ok)
		}
	}
}

func TestMediaInspectionFailure(t *testing.T) {
	mv := NewMediaValidator()
	if _, err := mv.Inspect(t.Context(), nil); !errors.Is(err, model.ErrTooLarge) {
		t.Fatal("空ファイルを許可しました")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := mv.Inspect(ctx, []byte("invalid")); !errors.Is(err, model.ErrUnavailable) {
		t.Fatal("中断時に検査結果を確定しました")
	}
	t.Setenv("PATH", t.TempDir())
	if _, err := mv.Inspect(t.Context(), []byte("invalid")); !errors.Is(err, model.ErrUnavailable) {
		t.Fatal("検査ツールの欠落を動画不良として扱いました")
	}
	var buf limitedBuffer
	if n, err := buf.Write(make([]byte, 1<<20+1)); n != 0 || !errors.Is(err, model.ErrMedia) {
		t.Fatal("検査出力の上限が無効です")
	}
}
