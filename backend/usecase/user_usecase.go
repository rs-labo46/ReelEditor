package usecase

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"time"

	"reeleditor/model"
	"reeleditor/repository"
	"reeleditor/validator"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

// 認証成功時に発行したトークンと有効期限、利用者情報を保持
type AuthTokens struct {
	AccessToken           string
	RefreshToken          string
	AccessTokenExpiresAt  time.Time
	RefreshTokenExpiresAt time.Time
	User                  model.UserResponse
}

// AccessTokenの内部に格納する情報
type AccessClaims struct {
	Version uint64
	jwt.RegisteredClaims
}
type IUserUsecase interface {
	SignUp(context.Context, model.SignupInput) (AuthTokens, error)
	Login(context.Context, model.LoginInput) (AuthTokens, error)
	Refresh(context.Context, string) (AuthTokens, error)
	Logout(context.Context, model.Session) error
	Retire(context.Context, model.Session, model.RetireInput) error
	ValidateTokenVersion(context.Context, model.Session) (model.UserResponse, error)
}

// ユーザー認証に必要な依存関係を保持
type userUsecase struct {
	ur  repository.IUserRepository
	rtr repository.IRefreshTokenRepository
	tx  repository.ITransaction
	uv  validator.IUserValidator

	signingKey []byte
	hashKey    []byte
	dummy      []byte
}

// 認証処理に必要なRepositoryやValidator、秘密鍵を受け取り、userUsecaseを生成
func NewUserUsecase(
	ur repository.IUserRepository,
	rtr repository.IRefreshTokenRepository,
	tx repository.ITransaction,
	uv validator.IUserValidator,
	signingKey,
	hashKey []byte,
) IUserUsecase {
	return newUserUsecase(ur, rtr, tx, uv, signingKey, hashKey, bcrypt.GenerateFromPassword)
}

func newUserUsecase(
	ur repository.IUserRepository,
	rtr repository.IRefreshTokenRepository,
	tx repository.ITransaction,
	uv validator.IUserValidator,
	signingKey, hashKey []byte,
	generate func([]byte, int) ([]byte, error),
) IUserUsecase {

	// 未登録アドレスでも同じコストで照合。登録済みかどうかを処理時間から推測されにくくする
	dummy, err := generate(
		[]byte(rand.Text()),
		bcrypt.DefaultCost,
	)

	// ダミーハッシュの生成に失敗した場合は起動を停止
	if err != nil {
		panic("bcrypt初期化失敗")
	}

	// DI
	return &userUsecase{
		ur:         ur,
		rtr:        rtr,
		tx:         tx,
		uv:         uv,
		signingKey: signingKey,
		hashKey:    hashKey,
		dummy:      dummy,
	}
}

// 新規ユーザーを登録し、AccessTokenとRefreshTokenを発行。登録とトークン発行を同じTransactionで実行し、自動ログイン
func (uu *userUsecase) SignUp(
	ctx context.Context,
	in model.SignupInput,
) (AuthTokens, error) {

	// 名前の前後にある空白を取り除く。
	in.Name = strings.TrimSpace(in.Name)

	// メールアドレスの前後の空白を取り除き、小文字に統一
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))

	// 名前・メールアドレス・パスワードなどの入力内容を検証
	if err := uu.uv.UserValidate(in); err != nil {
		return AuthTokens{}, err
	}
	// パスワードをbcryptでハッシュ化
	// 平文のパスワードをDBに保存しない。
	hash, err := bcrypt.GenerateFromPassword(
		[]byte(in.Password),
		bcrypt.DefaultCost,
	)
	if err != nil {
		return AuthTokens{}, err
	}

	// 時刻をUTCに統一
	now := time.Now().UTC()

	// DBに登録するユーザー情報を生成
	u := model.User{
		Name:         in.Name,
		Email:        in.Email,
		PasswordHash: string(hash),
		Status:       "active",
		CreatedAt:    now,
		UpdatedAt:    now,
	}

	var tokens AuthTokens

	// 登録と自動ログインを両方成功させる。途中で失敗した場合は登録処理も取り消す。
	err = uu.tx.Within(ctx, func(ctx context.Context) error {

		// ユーザー情報をDBに登録
		if err := uu.ur.CreateUser(ctx, &u); err != nil {
			return err
		}

		// 新規認証では有効期限を30日後にする。DBへの保存前にPostgreSQLのマイクロ秒精度にそろえる。
		var issueErr error
		tokens, issueErr = uu.issue(
			ctx,
			u,
			"",
			now.Add(30*24*time.Hour).Truncate(time.Microsecond),
		)

		// エラーが返ればTransactionをRollback
		return issueErr
	})

	return tokens, err
}

// Loginはメールアドレスとパスワードを照合し、認証に成功したユーザーにトークンを発行
func (uu *userUsecase) Login(
	ctx context.Context,
	in model.LoginInput,
) (AuthTokens, error) {

	// メールアドレスを登録時と同じ形式に統一
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))

	// ログインに必要な入力内容を検証
	if err := uu.uv.LoginValidate(in); err != nil {
		return AuthTokens{}, err
	}

	// メールアドレスを使用してユーザー情報を取得
	u, err := uu.ur.GetUserByEmail(ctx, in.Email)

	// 未登録の場合もbcryptを実行。登録済みユーザーとの処理時間の差を小さく
	if errors.Is(err, model.ErrNotFound) {
		_ = bcrypt.CompareHashAndPassword(
			uu.dummy,
			[]byte(in.Password),
		)

		// 照合結果に関係なくログインを拒否
		return AuthTokens{}, model.ErrLogin
	}

	// DB接続エラーなど、未登録以外のエラーを返す。
	if err != nil {
		return AuthTokens{}, err
	}

	// 入力されたパスワードとDBのハッシュ値を照合。パスワードが間違っている場合や、アカウントが有効でない場合はログインを拒否
	if bcrypt.CompareHashAndPassword(
		[]byte(u.PasswordHash),
		[]byte(in.Password),
	) != nil || u.Status != "active" {
		return AuthTokens{}, model.ErrLogin
	}

	var tokens AuthTokens

	err = uu.tx.Within(ctx, func(ctx context.Context) error {

		// ユーザーの行をロックで、ログアウトやRefreshなど、同じ利用者の操作を直列化
		current, err := uu.ur.LockUser(ctx, u.ID)

		// パスワード照合後にアカウント状態やTokenVersionが変更されていないか再確認
		if err = checkSession(
			current,
			model.Session{
				UserID:  u.ID,
				Version: u.TokenVersion,
			},
			err,
		); err != nil {
			return err
		}

		// 新しい認証としてトークンを発行
		tokens, err = uu.issue(
			ctx,
			current,
			"",
			time.Now().UTC().Add(30*24*time.Hour).Truncate(time.Microsecond),
		)

		return err
	})

	return tokens, err
}

// hashTokenはRefreshTokenをHMAC-SHA256でハッシュ化。RefreshTokenの生の値をDBに保存しないために使用
func hashToken(key []byte, s string) string {

	// 秘密鍵を使用するHMAC-SHA256の処理を生成
	h := hmac.New(sha256.New, key)

	// ハッシュ化するRefreshTokenを渡す。
	h.Write([]byte(s))

	// 計算したハッシュ値を16進数の文字列に変換
	return hex.EncodeToString(h.Sum(nil))
}

// AccessTokenとRefreshTokenを発行する共通関数で、SignUp・Login・Refreshから呼び出される。
func (uu *userUsecase) issue(
	ctx context.Context,
	u model.User,
	family string,
	until time.Time,
) (AuthTokens, error) {
	return uu.issueWithSigner(ctx, u, family, until, func(claims AccessClaims, key []byte) (string, error) {
		return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
	})
}

func (uu *userUsecase) issueWithSigner(
	ctx context.Context,
	u model.User,
	family string,
	until time.Time,
	sign func(AccessClaims, []byte) (string, error),
) (AuthTokens, error) {

	// トークンの発行時刻を取得
	now := time.Now().UTC()

	// AccessTokenに格納するClaims（認証情報）を生成
	claims := AccessClaims{
		Version: u.TokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:   "reeleditor",
			Subject:  strconv.FormatUint(u.ID, 10),
			ID:       rand.Text(),
			IssuedAt: jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(
				now.Add(15 * time.Minute),
			),
		},
	}

	// HS256と秘密鍵を使用してJWTに署名。改ざんされていないことを検証できるAccessTokenを生成
	access, err := sign(claims, uu.signingKey)

	if err != nil {
		return AuthTokens{}, err
	}

	// RefreshTokenに使用する32バイトの領域を確保
	data := make([]byte, 32)

	// 乱数で領域を埋める。
	rand.Read(data)

	// Cookieなどで扱えるURL安全な文字列に変換
	// 32バイトの場合、パディングなしで43文字になる。
	raw := base64.RawURLEncoding.EncodeToString(data)

	// 新規登録やログインの場合は新しいFamilyIDを生成
	// Refreshの場合は以前のFamilyIDを引き継ぐ。
	if family == "" {
		family = rand.Text()
	}

	// DBに保存するRefreshToken情報を生成
	// 生のRefreshTokenではなく、ハッシュ値を保存
	token := model.RefreshToken{
		UserID:    u.ID,
		TokenHash: hashToken(uu.hashKey, raw),
		FamilyID:  family,
		ExpiresAt: until,
	}

	// RefreshToken情報をDBに登録
	if err := uu.rtr.Create(ctx, &token); err != nil {
		return AuthTokens{}, err
	}

	// 発行したトークンと有効期限、公開用ユーザー情報を返す。
	// RefreshTokenのCookie設定はController側で行う。
	return AuthTokens{
		AccessToken:           access,
		RefreshToken:          raw,
		AccessTokenExpiresAt:  claims.ExpiresAt.Time,
		RefreshTokenExpiresAt: until,
		User:                  u.Response(),
	}, nil
}

// RefreshTokenを検証し、新しいAccessTokenとRefreshTokenを発行し、使用済みRefreshTokenの再利用も検知
func (uu *userUsecase) Refresh(
	ctx context.Context,
	raw string,
) (AuthTokens, error) {

	// RefreshTokenの文字数が想定した形式と一致するか確認し、43文字であることだけで正規のトークンとは判断しない。
	if len(raw) != 43 {
		return AuthTokens{}, model.ErrAuth
	}

	// クライアントから受け取ったRefreshTokenをハッシュ化
	hash := hashToken(uu.hashKey, raw)

	// ハッシュ値を使用してDBからRefreshToken情報を取得。この時点では所有者のIDを取得することが主な目的である。
	old, err := uu.rtr.FindByHash(ctx, hash)

	// 存在しないRefreshTokenの場合は認証を拒否
	if errors.Is(err, model.ErrNotFound) {
		return AuthTokens{}, model.ErrAuth
	}

	// DB接続エラーなどを返す。
	if err != nil {
		return AuthTokens{}, err
	}

	var tokens AuthTokens

	// 使用済みRefreshTokenの再利用を検知したか保持
	var reused bool

	err = uu.tx.Within(ctx, func(ctx context.Context) error {

		// RefreshTokenの所有者の行をロック。同じ利用者のRefreshやLogoutを順番に実行
		u, err := uu.ur.LockUser(ctx, old.UserID)

		if errors.Is(err, model.ErrNotFound) {
			return model.ErrAuth
		}
		if err != nil {
			return err
		}

		// 別端末の更新・ログアウトが終わった後の値を読み直す。ロック取得前の古い情報で認証を判断しない。
		t, err := uu.rtr.FindByHash(ctx, hash)

		if errors.Is(err, model.ErrNotFound) {
			return model.ErrAuth
		}
		if err != nil {
			return err
		}

		now := time.Now().UTC()

		// アカウントが有効でない・トークンが失効済み・トークンの有効期限が切れている場合は拒否
		if u.Status != "active" ||
			t.RevokedAt != nil ||
			!now.Before(t.ExpiresAt) {
			return model.ErrAuth
		}

		// 使用済みのRefreshTokenが再度送信された場合、トークンが盗まれている可能性があると判断
		if t.UsedAt != nil {

			reused = true

			// 全RefreshTokenを失効させ、TokenVersionを更新してAccessTokenも無効化
			return uu.revokeAll(ctx, u.ID)
		}

		// 現在のRefreshTokenを使用済みに。同じRefreshTokenを再利用できないようにする
		if err := uu.rtr.MarkUsed(
			ctx,
			t.ID,
			now,
		); err != nil {
			return err
		}

		// 新しいAccessTokenとRefreshTokenを発行し、FamilyIDとRefreshTokenの有効期限は引き継ぐ。
		// Refreshを繰り返しても有効期限を無制限に延長しない。
		tokens, err = uu.issue(
			ctx,
			u,
			t.FamilyID,
			t.ExpiresAt,
		)

		return err
	})

	// 失効処理を確定してから401を返す。内側でエラーを返すと失効が取り消される。
	if err == nil && reused {
		err = model.ErrAuth
	}

	return tokens, err
}

// 対象ユーザーのすべてのRefreshTokenを失効させ、TokenVersionを加算して既存のAccessTokenも無効化
// LogoutとRefreshTokenの再利用検知時に使用し、呼び出し元でユーザーの行ロックとTransactionを管理
func (uu *userUsecase) revokeAll(
	ctx context.Context,
	id uint64,
) error {

	// 対象ユーザーのRefreshTokenをすべて失効させる。
	if err := uu.rtr.RevokeAll(
		ctx,
		id,
		time.Now().UTC(),
	); err != nil {
		return err
	}

	// DBのTokenVersionを1加算。以前に発行したAccessTokenのVersionと一致しなくなる。
	return uu.ur.IncrementTokenVersion(ctx, id)
}

// 対象ユーザーの全端末の認証状態を失効させる。
// RefreshTokenの失効とTokenVersionの更新を同じTransaction内で実行
func (uu *userUsecase) Logout(
	ctx context.Context,
	s model.Session,
) error {

	return uu.tx.Within(ctx, func(ctx context.Context) error {

		// 対象ユーザーの行をロック
		u, err := uu.ur.LockUser(ctx, s.UserID)

		// リクエストしたユーザーの認証状態が有効か確認
		if err = checkSession(u, s, err); err != nil {
			return err
		}

		// 全端末のRefreshTokenとAccessTokenを無効化
		return uu.revokeAll(ctx, s.UserID)
	})
}

// DBのユーザー情報と認証情報を比較し、現在も有効な認証状態であるか確認する
func checkSession(
	u model.User,
	s model.Session,
	err error,
) error {

	// ユーザーが存在しない場合は認証を拒否
	if errors.Is(err, model.ErrNotFound) {
		return model.ErrAuth
	}

	// DB接続エラーなどをそのまま返す。
	if err != nil {
		return err
	}

	// ユーザーIDが一致しない・アカウントが有効でない・TokenVersionが一致しない場合は認証を拒否
	if u.ID != s.UserID ||
		u.Status != "active" ||
		u.TokenVersion != s.Version {
		return model.ErrAuth
	}

	// すべての条件を満たした場合は認証を許可
	return nil
}

// AccessTokenのTokenVersionとDBのTokenVersionを比較し、認証状態が有効か確認
// 認証済みAPIで利用者の状態を確認するために使用
func (uu *userUsecase) ValidateTokenVersion(
	ctx context.Context,
	s model.Session,
) (model.UserResponse, error) {

	// AccessTokenから取得したユーザーIDでDBを検索
	u, err := uu.ur.GetByID(ctx, s.UserID)

	// ユーザーID・アカウント状態・TokenVersionを検証
	if err = checkSession(u, s, err); err != nil {
		return model.UserResponse{}, err
	}

	// パスワードハッシュなどを含まない公開用情報を返す。
	return u.Response(), nil
}

// 画面での2段階確認後、本人のパスワードを照合する。失効と退会受付は同時に確定する。
func (uu *userUsecase) Retire(ctx context.Context, s model.Session, in model.RetireInput) error {
	if !in.Confirm || in.Password == "" || len(in.Password) > 72 {
		return model.ErrInvalid
	}
	u, err := uu.ur.GetByID(ctx, s.UserID)
	if err = checkSession(u, s, err); err != nil {
		return err
	}
	if bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(in.Password)) != nil {
		return model.ErrPassword
	}
	return uu.tx.Within(ctx, func(ctx context.Context) error {
		current, err := uu.ur.LockUser(ctx, s.UserID)
		if err = checkSession(current, s, err); err != nil {
			return err
		}
		if current.PasswordHash != u.PasswordHash {
			return model.ErrAuth
		}
		if err := uu.revokeAll(ctx, s.UserID); err != nil {
			return err
		}
		return uu.ur.MarkDeleting(ctx, s.UserID)
	})
}
