package usecase

import (
	"context"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"reeleditor/model"
	"reeleditor/repository"
)

// APIのアクセス回数を制限するための操作を定義する。
type IRateLimitUsecase interface {
	Allow(
		ctx context.Context,
		action string,
		subject string,
		limit int,
		period time.Duration,
	) (retryAfter int, err error)
}

// RateLimitに必要な依存関係を保持する。
type rateLimitUsecase struct {
	rr  repository.IRateLimitRepository
	key []byte // IPアドレスやメールのHMAC化に使用する秘密鍵
}

// NewRateLimitUsecaseはRepositoryと秘密鍵を受け取り、
// RateLimitのUsecaseを生成する。
func NewRateLimitUsecase(
	rr repository.IRateLimitRepository,
	key []byte,
) IRateLimitUsecase {
	return &rateLimitUsecase{
		rr:  rr,
		key: key,
	}
}

// Allowは指定された時間内のアクセス回数を集計し、
// APIへのアクセスを許可するか判断する。
// 制限超過時は再試行までの待機秒数とエラーを返す。
func (ru *rateLimitUsecase) Allow(
	ctx context.Context,
	action string,
	subject string,
	limit int,
	period time.Duration,
) (int, error) {

	// 不正な制限設定で処理を続行しない。
	// 時間枠のキーは秒単位で生成するため、整数秒の期間を使用する。
	if limit <= 0 ||
		period < time.Second ||
		period%time.Second != 0 ||
		action == "" ||
		subject == "" {
		return 0, model.ErrUnavailable
	}

	// 現在時刻をUTCで取得する。
	now := time.Now().UTC()

	// 現在の時間枠の終了時刻を取得する。
	end := now.Truncate(period).Add(period)

	// IPやメールの原文は保存しない。
	// 期間が変わったら別の行で集計する。
	// actionとsubjectの種類は呼び出し元で統一する。
	key := hashToken(
		ru.key,
		action+"|"+subject+"|"+
			strconv.FormatInt(end.Unix(), 10),
	)

	// Repositoryでアクセス回数を原子的に1加算し、
	// 加算後の回数を取得する。
	hits, err := ru.rr.Hit(ctx, key, end)

	// DB障害時にアクセス制限を無条件に解除しない。
	if err != nil {
		return 0, model.ErrUnavailable
	}

	// 許可回数を超えている場合はアクセスを拒否する。
	if hits > limit {

		// 次の時間枠までの待機時間を計算する。
		remaining := end.Sub(now)

		// 待機時間を秒単位に変換する。
		retryAfter := int(remaining / time.Second)

		// 秒未満の端数があれば切り上げる。
		if remaining%time.Second != 0 {
			retryAfter++
		}

		return retryAfter, model.ErrLimited
	}

	// 制限回数以内の場合はアクセスを許可する。
	return 0, nil
}

// IPアドレスを正規化し、表記の違いによる制限回避を防ぐ。
func RateLimitIPKey(raw string) string {
	s := strings.TrimSpace(raw)

	// IPアドレスとして有効か確認する。
	addr, err := netip.ParseAddr(s)
	if err != nil || addr.Zone() != "" {
		return "unknown"
	}

	// IPv4 mapped IPv6を通常のIPv4に変換する。
	return addr.Unmap().String()
}
