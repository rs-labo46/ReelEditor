package validator

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"reeleditor/model"
)

// 一時ファイルを作成できない場合は、動画の不備と区別し、再試行できるエラーを返す。
func TestMediaTempFileCreationFailure(t *testing.T) {
	t.Setenv("TMPDIR", filepath.Join(t.TempDir(), "missing"))
	_, err := NewMediaValidator().Inspect(t.Context(), []byte("video"))
	if !errors.Is(err, model.ErrUnavailable) {
		t.Fatalf("一時ファイルの作成に失敗したのに、ErrUnavailable が返りませんでした。実際のエラーは %v です", err)
	}
}

// 読み取り専用のファイルを渡し、保存に失敗した動画を検査に回さないことを確認する。
func TestMediaTempFileWriteFailure(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.mp4")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	file, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = inspectTempFile(t.Context(), file, []byte("video"))
	if !errors.Is(err, model.ErrUnavailable) {
		t.Fatalf("書き込みに失敗したのに、ErrUnavailable が返りませんでした。実際のエラーは %v です", err)
	}
}

// 検査ツールの出力だけをテスト用に置き換え、判定できない動画を受け付けないことを確認する。
func TestMediaToolOutput(t *testing.T) {
	const video = `{"format":{"format_name":"mp4","duration":"2","tags":{"major_brand":"isom"}},"streams":[{"codec_type":"video","codec_name":"h264","width":160,"height":288,"pix_fmt":"yuv420p","avg_frame_rate":"30/1","time_base":"1/90000","start_time":"0","duration":"2"}]}`
	const validProbe = "echo '" + video + "'"
	badRotation := strings.Replace(validProbe, `"width":160`, `"width":160,"tags":{"rotate":"45"}`, 1)
	for _, tc := range []struct {
		name, probe, decode string
		want                error
	}{
		{"動画情報が正常でフレームを読み取れる", validProbe, "echo frame=1", nil},
		{"標準エラー出力に検査エラーがある", validProbe + "\necho error >&2", "echo frame=1", model.ErrMedia},
		{"動画情報がJSONとして読み取れない", "echo '{'", "echo frame=1", model.ErrMedia},
		{"映像の情報がない", "echo '{}'", "echo frame=1", model.ErrMedia},
		{"回転角度が90度の倍数ではない", badRotation, "echo frame=1", model.ErrMedia},
		{"デコードに失敗する", validProbe, "exit 1", model.ErrMedia},
		{"デコードできたフレームがない", validProbe, "echo frame=0", model.ErrMedia},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			for name, script := range map[string]string{"ffprobe": tc.probe, "ffmpeg": tc.decode} {
				if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"+script+"\n"), 0700); err != nil {
					t.Fatal(err)
				}
			}
			t.Setenv("PATH", dir)
			t.Setenv("TMPDIR", dir)
			_, err := NewMediaValidator().Inspect(t.Context(), []byte("video"))
			if !errors.Is(err, tc.want) {
				t.Fatalf("検査時のエラーは %v です。期待値は %v です", err, tc.want)
			}
			if files, err := filepath.Glob(filepath.Join(dir, "reel-*.mp4")); err != nil || len(files) != 0 {
				t.Fatalf("検査後に一時ファイルが残っています。残数 %d、エラー %v", len(files), err)
			}
		})
	}
}
