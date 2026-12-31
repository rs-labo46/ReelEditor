package validator

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"reeleditor/model"
)

type IMediaValidator interface {
	Inspect(context.Context, []byte) (model.MediaInfo, error)
}

type mediaValidator struct{}

func NewMediaValidator() IMediaValidator { return &mediaValidator{} }

type stream struct {
	Type        string `json:"codec_type"`
	Codec       string `json:"codec_name"`
	Width       int    `json:"width"`
	Height      int    `json:"height"`
	CodedWidth  int    `json:"coded_width"`
	CodedHeight int    `json:"coded_height"`
	Pixel       string `json:"pix_fmt"`
	Transfer    string `json:"color_transfer"`
	Primaries   string `json:"color_primaries"`
	FPS         string `json:"avg_frame_rate"`
	SAR         string `json:"sample_aspect_ratio"`
	TimeBase    string `json:"time_base"`
	Start       string `json:"start_time"`
	Duration    string `json:"duration"`
	Channels    int    `json:"channels"`
	Layout      string `json:"channel_layout"`
	Disposition struct {
		Attached int `json:"attached_pic"`
	} `json:"disposition"`
	Side []struct {
		Type     string `json:"side_data_type"`
		Rotation *int   `json:"rotation"`
	} `json:"side_data_list"`
	Tags struct {
		Rotate *string `json:"rotate"`
	} `json:"tags"`
}

type probe struct {
	Streams []stream `json:"streams"`
	Format  struct {
		Name     string `json:"format_name"`
		Duration string `json:"duration"`
		Tags     struct {
			Brand string `json:"major_brand"`
		} `json:"tags"`
	} `json:"format"`
}

var brands = regexp.MustCompile(`^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash|cmfc|cmfs)$`)

var decodedFrame = regexp.MustCompile(`(?m)^frame=[1-9][0-9]*$`)

func micros(raw string) (int64, bool) {
	seconds, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(seconds) || math.Abs(seconds) > 300 {
		return 0, false
	}
	return int64(math.Round(seconds * 1_000_000)), true
}

func fraction(raw, sep string) (int, int, bool) {
	a, b, ok := strings.Cut(raw, sep)
	n, e1 := strconv.ParseUint(a, 10, 31)
	d, e2 := strconv.ParseUint(b, 10, 31)
	return int(n), int(d), ok && e1 == nil && e2 == nil && n > 0 && d > 0
}

func rotation(v stream) (int, bool) {
	var angle *int
	for _, s := range v.Side {
		if s.Type != "Display Matrix" {
			continue
		}
		if angle != nil || s.Rotation == nil || *s.Rotation < -360 || *s.Rotation > 360 {
			return 0, false
		}
		angle = s.Rotation
	}
	if v.Tags.Rotate != nil {
		n, err := strconv.Atoi(*v.Tags.Rotate)
		if err != nil || n < -360 || n > 360 || (angle != nil && (*angle-n)%360 != 0) {
			return 0, false
		}
		angle = &n
	}
	if angle == nil {
		return 0, true
	}
	return (*angle + 360) % 360, *angle%90 == 0
}

func parseProbe(p probe) (model.MediaInfo, error) {
	var info model.MediaInfo
	duration, ok := micros(p.Format.Duration)
	if !ok || duration <= 0 || duration > 60_000_000 || !brands.MatchString(p.Format.Tags.Brand) || !strings.Contains(","+p.Format.Name+",", ",mp4,") {
		return info, model.ErrMedia
	}
	var v, a *stream
	for i := range p.Streams {
		item := &p.Streams[i]
		switch {
		case item.Type == "video" && item.Codec == "h264" && v == nil:
			v = item
		case item.Type == "audio" && item.Codec == "aac" && a == nil:
			a = item
		default:
			return info, model.ErrMedia
		}
	}
	if v == nil || v.Disposition.Attached != 0 || min(v.Width, v.Height) < 1 || max(v.Width, v.Height) > 1920 || min(v.Width, v.Height) > 1080 ||
		max(v.CodedWidth, v.CodedHeight) > 1920 || min(v.CodedWidth, v.CodedHeight) > 1080 {
		return info, model.ErrMedia
	}
	if (v.Pixel != "yuv420p" && v.Pixel != "yuvj420p") || v.Transfer == "smpte2084" || v.Transfer == "arib-std-b67" || v.Primaries == "bt2020" {
		return info, model.ErrMedia
	}
	fn, fd, ok := fraction(v.FPS, "/")
	if !ok || fn > 30*fd {
		return info, model.ErrMedia
	}
	if v.SAR == "" || v.SAR == "N/A" {
		v.SAR = "1:1"
	}
	sn, sd, ok := fraction(v.SAR, ":")
	if !ok || sn > 8*sd || sd > 8*sn {
		return info, model.ErrMedia
	}
	if _, _, ok := fraction(v.TimeBase, "/"); !ok {
		return info, model.ErrMedia
	}
	r, ok := rotation(*v)
	if !ok {
		return info, model.ErrMedia
	}
	d, ok := micros(v.Duration)
	if !ok || d <= 0 || d > 60_000_000 {
		return info, model.ErrMedia
	}
	start, ok := micros(v.Start)
	if !ok {
		return info, model.ErrMedia
	}
	has := a != nil
	layout := ""
	if a != nil {
		if !((a.Channels == 1 && a.Layout == "mono") || (a.Channels == 2 && a.Layout == "stereo")) {
			return info, model.ErrMedia
		}
		if _, _, ok := fraction(a.TimeBase, "/"); !ok {
			return info, model.ErrMedia
		}
		t, ok := micros(a.Start)
		if !ok {
			return info, model.ErrMedia
		}
		offset := t - start
		info.AudioOffsetUS = &offset
		layout = a.Layout
	}
	info.Width = &v.Width
	info.Height = &v.Height
	info.DurationUS = &d
	info.VideoOriginUS = &start
	info.Rotation = &r
	info.FPSNum, info.FPSDen = &fn, &fd
	info.SARNum, info.SARDen = &sn, &sd
	info.HasAudio, info.AudioLayout = &has, &layout
	return info, nil
}

// 外部コマンドの出力に上限を設ける。標準エラーの内容はレスポンスに載せない。
type limitedBuffer struct{ buf bytes.Buffer }

func (b *limitedBuffer) Write(p []byte) (int, error) {
	if b.buf.Len()+len(p) > 1<<20 {
		return 0, model.ErrMedia
	}
	return b.buf.Write(p)
}

func run(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = []string{"LC_ALL=C"}
	var out, stderr limitedBuffer
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		return nil, model.ErrUnavailable
	}
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			return nil, model.ErrMedia
		}
		return nil, model.ErrUnavailable
	}
	if stderr.buf.Len() > 0 {
		return nil, model.ErrMedia
	}
	return out.buf.Bytes(), nil
}

func (m *mediaValidator) Inspect(ctx context.Context, data []byte) (model.MediaInfo, error) {
	var empty model.MediaInfo
	if len(data) == 0 || len(data) > model.MaxSourceBytes {
		return empty, model.ErrTooLarge
	}
	ctx, cancel := context.WithTimeout(ctx, 22*time.Second)
	defer cancel()
	// ユーザーが送ったファイル名はパスにも引数にも使わない。
	file, err := os.CreateTemp("", "reel-*.mp4")
	if err != nil {
		return empty, model.ErrUnavailable
	}
	defer os.Remove(file.Name())
	return inspectTempFile(ctx, file, data)
}

// ffprobe が書き込み途中の動画を読み込まないよう、一時ファイルを閉じてから検査する。
func inspectTempFile(ctx context.Context, file *os.File, data []byte) (model.MediaInfo, error) {
	var empty model.MediaInfo
	_, err := file.Write(data)
	closeErr := file.Close()
	if err != nil || closeErr != nil {
		return empty, model.ErrUnavailable
	}
	input := []string{"-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "file", "-f", "mov", "-enable_drefs", "0", "-threads", "1"}
	probeArgs := append(input, "-show_streams", "-show_format", "-of", "json", file.Name())
	raw, err := run(ctx, "ffprobe", probeArgs...)
	if err != nil {
		return empty, err
	}
	var p probe
	if json.Unmarshal(raw, &p) != nil {
		return empty, model.ErrMedia
	}
	info, err := parseProbe(p)
	if err != nil {
		return empty, err
	}
	args := append(input, "-nostdin", "-xerror", "-i", file.Name(), "-map", "0:v:0", "-map", "0:a:0?", "-t", "61", "-progress", "pipe:1", "-f", "null", "-")
	progress, err := run(ctx, "ffmpeg", args...)
	if err != nil {
		return empty, err
	}
	if !decodedFrame.Match(progress) {
		return empty, model.ErrMedia
	}
	size := int64(len(data))
	digest := sha256.Sum256(data)
	hash := hex.EncodeToString(digest[:])
	info.SizeBytes = &size
	info.SHA256 = &hash
	return info, nil
}
