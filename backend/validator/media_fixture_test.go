package validator

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"reeleditor/model"
	"testing"
)

func TestMediaRealFile(t *testing.T) {
	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Fatalf("install %s for stage 4 tests: %v", tool, err)
		}
	}
	data, err := os.ReadFile("../testdata/stage4-sample.mp4")
	if err != nil {
		t.Fatal(err)
	}
	v := NewMediaValidator()
	got, err := v.Inspect(context.Background(), data)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(data)
	if got.Width == nil || *got.Width != 160 || got.Height == nil || *got.Height != 288 || got.DurationUS == nil || *got.DurationUS != 2_000_000 || got.HasAudio == nil || *got.HasAudio || got.SizeBytes == nil || *got.SizeBytes != int64(len(data)) || got.SHA256 == nil || *got.SHA256 != hex.EncodeToString(digest[:]) {
		t.Fatalf("wrong media info: %+v", got)
	}
	for _, b := range [][]byte{[]byte("not an mp4"), data[:32]} {
		if _, err := v.Inspect(context.Background(), b); !errors.Is(err, model.ErrMedia) {
			t.Fatalf("corrupt file: %v", err)
		}
	}
	if _, err := v.Inspect(context.Background(), make([]byte, model.MaxSourceBytes+1)); !errors.Is(err, model.ErrTooLarge) {
		t.Fatalf("oversize: %v", err)
	}
}
