package usecase

import (
	"context"
	"errors"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"reeleditor/model"
)

// rateRepo は、DBに接続せずにアクセス回数の集計を再現する。
// Hit が何回呼ばれ、どのキーと終了時刻が渡されたかを記録する。
type rateRepo struct {
	hits  int       // 今回のアクセスを含めた回数
	err   error     // DBでの集計に失敗した場合に返すエラー
	calls int       // Hit が呼ばれた回数
	key   string    // 集計対象を識別するキー
	until time.Time // 今回の集計期間が終了する時刻
}

func (r *rateRepo) Hit(_ context.Context, key string, until time.Time) (int, error) {
	r.calls++
	r.key = key
	r.until = until
	return r.hits, r.err
}

// Allow は期限切れのデータを削除しないため、ここでは何もせずに正常終了する。
func (r *rateRepo) DeleteExpired(context.Context, time.Time) error {
	return nil
}

// TestRateLimitAllow は、アクセスを許可する条件と、拒否したときの戻り値を確認する。
func TestRateLimitAllow(t *testing.T) {
	for _, tc := range []struct {
		name, action, subject string
		limit, hits           int
		period                time.Duration
		dbErr, wantErr        error
		wantCalls             int
	}{
		// 1分間に2回まで許可する場合、2回目は受け付け、3回目は拒否する。
		{"allowed", "login", "user@example.com", 2, 2, time.Minute, nil, nil, 1},
		{"limited", "login", "user@example.com", 2, 3, time.Minute, nil, model.ErrLimited, 1},

		// DBで回数を集計できない場合は、アクセスを許可せずにエラーを返す。
		{"db fail", "login", "user@example.com", 2, 0, time.Minute, errors.New("DBでの集計に失敗"), model.ErrUnavailable, 1},

		// アクセス回数の上限は1回以上とする。集計期間は1秒単位で指定し、1秒未満の端数は認めない。
		// 設定が不正な場合は、DBに問い合わせる前に処理を中止する。
		{"zero limit", "login", "ip", 0, 0, time.Minute, nil, model.ErrUnavailable, 0},
		{"short period", "login", "ip", 1, 0, time.Millisecond, nil, model.ErrUnavailable, 0},
		{"fraction period", "login", "ip", 1, 0, 1500 * time.Millisecond, nil, model.ErrUnavailable, 0},

		// 操作名または集計対象が空の場合も、アクセス回数を集計しない。
		{"empty action", "", "ip", 1, 0, time.Minute, nil, model.ErrUnavailable, 0},
		{"empty subject", "login", "", 1, 0, time.Minute, nil, model.ErrUnavailable, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &rateRepo{hits: tc.hits, err: tc.dbErr}
			u := NewRateLimitUsecase(r, []byte(strings.Repeat("r", 32)))
			retry, err := u.Allow(t.Context(), tc.action, tc.subject, tc.limit, tc.period)
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("Allow が返したエラーは %v です。期待値は %v です", err, tc.wantErr)
			}

			// 上限を超えたときだけ、次の集計期間が始まるまでの待ち時間を秒単位で返す。
			if errors.Is(tc.wantErr, model.ErrLimited) {
				maxSeconds := int(tc.period / time.Second)
				if retry < 1 || retry > maxSeconds {
					t.Errorf("待ち時間が %d 秒です。1〜%d 秒の範囲に収まる必要があります", retry, maxSeconds)
				}
			} else if retry != 0 {
				t.Errorf("上限を超えていないのに、待ち時間が %d 秒になっています", retry)
			}

			if r.calls != tc.wantCalls {
				t.Fatalf("Hit が %d 回呼ばれました。期待した回数は %d 回です", r.calls, tc.wantCalls)
			}
			if tc.wantCalls == 0 {
				return
			}

			// メールアドレスをそのまま保存せず、64文字の集計キーに変換していることを確認する。
			if len(r.key) != 64 {
				t.Errorf("集計キーは64文字である必要があります。実際の長さは %d 文字です", len(r.key))
			}
			if strings.Contains(r.key, tc.subject) {
				t.Error("集計キーにメールアドレスがそのまま含まれています")
			}
			// 1分ごとに集計する場合、終了時刻は毎分0秒になる。
			if !r.until.Equal(r.until.Truncate(tc.period)) || r.until.IsZero() {
				t.Errorf("集計の終了時刻 %v が、指定した期間 %v の区切りと一致しません", r.until, tc.period)
			}
		})
	}
}

// TestRateLimitWindow は、待ち時間の切り上げと、集計期間が変わるときの動作を確認する。
func TestRateLimitWindow(t *testing.T) {
	// テスト用の時計を使い、実際に1分間待たずに時刻を進める。
	synctest.Test(t, func(t *testing.T) {
		r := &rateRepo{hits: 3}
		u := NewRateLimitUsecase(r, []byte(strings.Repeat("r", 32)))
		allow := func() (int, error) {
			return u.Allow(t.Context(), "login", "user@example.com", 2, time.Minute)
		}

		// 集計期間の残りが0.5秒でも、再試行までの待ち時間は1秒と案内する。
		end := time.Now().Truncate(time.Minute).Add(time.Minute)
		time.Sleep(time.Until(end) - 500*time.Millisecond)
		retry, err := allow()
		if !errors.Is(err, model.ErrLimited) || retry != 1 || !r.until.Equal(end) {
			t.Fatalf("残り0.5秒での制限結果が不正です。待ち時間は %d 秒、終了時刻は %v、エラーは %v です", retry, r.until, err)
		}
		previousKey := r.key

		// 次の1分が始まると、同じメールアドレスでも新しいキーで集計する。
		time.Sleep(500 * time.Millisecond)
		r.hits = 1
		retry, err = allow()
		if err != nil || retry != 0 || r.key == previousKey || !r.until.Equal(end.Add(time.Minute)) {
			t.Fatalf("次の集計期間に切り替わりませんでした。待ち時間は %d 秒、終了時刻は %v、エラーは %v です", retry, r.until, err)
		}
	})
}

// TestIPNormalization は、同じIPアドレスなら表記が違っても同じ集計キーになることを確認する。
func TestIPNormalization(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		// IPアドレスの前後にある空白を取り除く。
		{" 192.0.2.1 ", "192.0.2.1"},
		// IPv4射影IPv6アドレスを通常のIPv4表記にそろえる。
		{"::ffff:192.0.2.1", "192.0.2.1"},

		// IPv6アドレスでは、各ブロックの先頭にある不要なゼロを省く。
		{"2001:0db8::1", "2001:db8::1"},

		// ゾーン識別子付きのアドレスや、IPアドレスとして解釈できない文字列は "unknown" として扱う。
		{"fe80::1%eth0", "unknown"},
		{"bad", "unknown"},
	} {
		if got := RateLimitIPKey(tc.in); got != tc.want {
			t.Errorf("%q を正規化した結果は %q です。期待値は %q です", tc.in, got, tc.want)
		}
	}
}
