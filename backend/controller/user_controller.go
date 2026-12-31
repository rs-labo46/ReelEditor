package controller

import (
	"errors"
	"net/http"
	"time"

	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/labstack/echo/v4"
)

// ユーザー認証に関する
type IUserController interface {
	CsrfToken(c echo.Context) error
	SignUp(c echo.Context) error
	Login(c echo.Context) error
	Refresh(c echo.Context) error
	Me(c echo.Context) error
	Logout(c echo.Context) error
	Retire(c echo.Context) error
}

// Usecaseへの依存関係と実行環境を保持
type userController struct {
	uu         usecase.IUserUsecase
	production bool
}

// DI
func NewUserController(
	uu usecase.IUserUsecase,
	production bool,
) IUserController {

	return &userController{
		uu:         uu,
		production: production,
	}
}

// CSRF Tokenを取得する。
func (uc *userController) CsrfToken(c echo.Context) error {

	token, ok := c.Get("csrf").(string)
	if !ok || token == "" {
		return model.ErrUnavailable
	}

	c.Response().Header().Set("Cache-Control", "no-store")

	return c.JSON(http.StatusOK, map[string]string{
		"csrf_token": token,
	})
}

// 新規ユーザーを登録し、自動ログインする。
func (uc *userController) SignUp(c echo.Context) error {

	// リクエストBodyを格納する。
	input := model.SignupInput{}

	// JSONをGoの構造体に変換する。
	if err := decode(c, &input); err != nil {
		return err
	}

	// ユーザー登録とトークン発行をUsecaseに委譲する。
	tokens, err := uc.uu.SignUp(
		c.Request().Context(),
		input,
	)
	if err != nil {
		return err
	}

	// RefreshTokenをHttpOnly Cookieに設定する。
	uc.setRefreshCookie(
		c,
		tokens.RefreshToken,
		tokens.RefreshTokenExpiresAt,
	)

	// 認証情報をキャッシュさせない。
	c.Response().Header().Set("Cache-Control", "no-store")

	// クライアントに公開できる認証情報だけを返す。
	return c.JSON(http.StatusCreated, model.AuthResponse{
		AccessToken: tokens.AccessToken,
		TokenType:   "Bearer",
		ExpiresIn:   900,
		User:        tokens.User,
	})
}

// メールアドレスとパスワードを使用してログインする。
func (uc *userController) Login(c echo.Context) error {

	// ログインに必要な入力情報を格納する。
	input := model.LoginInput{}

	// JSONをGoの構造体に変換する。
	if err := decode(c, &input); err != nil {
		return err
	}

	// パスワードの照合とトークン発行をUsecaseに委譲する。
	tokens, err := uc.uu.Login(
		c.Request().Context(),
		input,
	)
	if err != nil {
		return err
	}

	// RefreshTokenをHttpOnly Cookieに設定する。
	uc.setRefreshCookie(
		c,
		tokens.RefreshToken,
		tokens.RefreshTokenExpiresAt,
	)

	c.Response().Header().Set("Cache-Control", "no-store")

	return c.JSON(http.StatusOK, model.AuthResponse{
		AccessToken: tokens.AccessToken,
		TokenType:   "Bearer",
		ExpiresIn:   900,
		User:        tokens.User,
	})
}

// RefreshTokenを使用して認証状態を更新する。
func (uc *userController) Refresh(c echo.Context) error {

	// refresh_tokenという名前のCookieを取得する。
	cookies := c.Request().CookiesNamed("refresh_token")

	// Cookieが存在しない場合や、複数存在する場合は拒否する。
	if len(cookies) != 1 {
		return model.ErrAuth
	}

	// Cookieの値が空の場合は拒否する。
	cookie := cookies[0]
	if cookie.Value == "" {
		return model.ErrAuth
	}

	// RefreshTokenの検証とローテーションをUsecaseに委譲する。
	tokens, err := uc.uu.Refresh(
		c.Request().Context(),
		cookie.Value,
	)
	if err != nil {

		// 認証情報が無効な場合のみCookieを削除する。
		if errors.Is(err, model.ErrAuth) {
			uc.clearRefreshCookie(c)
		}

		return err
	}

	// 新しく発行したRefreshTokenをCookieに設定する。
	uc.setRefreshCookie(
		c,
		tokens.RefreshToken,
		tokens.RefreshTokenExpiresAt,
	)

	c.Response().Header().Set("Cache-Control", "no-store")

	// 新しいAccessTokenとユーザー情報を返す。
	return c.JSON(http.StatusOK, model.AuthResponse{
		AccessToken: tokens.AccessToken,
		TokenType:   "Bearer",
		ExpiresIn:   900,
		User:        tokens.User,
	})
}

// ログイン中のユーザー情報を取得する。
func (uc *userController) Me(c echo.Context) error {

	// 認証Middlewareが格納したユーザー情報を取得する。
	user, ok := c.Get("profile").(model.UserResponse)
	if !ok || user.ID == 0 {
		return model.ErrAuth
	}

	c.Response().Header().Set("Cache-Control", "no-store")

	return c.JSON(http.StatusOK, map[string]model.UserResponse{
		"user": user,
	})
}

// 全端末の認証状態を無効化する。
func (uc *userController) Logout(c echo.Context) error {

	// 認証Middlewareが格納した認証情報を取得する。
	s := session(c)

	// ユーザーIDが取得できない場合は拒否する。
	if s.UserID == 0 {
		return model.ErrAuth
	}

	// RefreshTokenの失効とTokenVersionの更新をUsecaseに委譲する。
	if err := uc.uu.Logout(
		c.Request().Context(),
		s,
	); err != nil {
		return err
	}

	// ブラウザに保存されたRefreshTokenを削除する。
	uc.clearRefreshCookie(c)

	return c.NoContent(http.StatusNoContent)
}

// RefreshTokenをCookieに設定する。
func (uc *userController) setRefreshCookie(
	c echo.Context,
	token string,
	exp time.Time,
) {

	cookie := new(http.Cookie)

	cookie.Name = "refresh_token"
	cookie.Value = token
	cookie.Expires = exp
	cookie.Path = "/api/refresh"
	cookie.HttpOnly = true

	// 本番環境と開発環境で設定を切り替える。
	if uc.production {
		cookie.Secure = true
		cookie.SameSite = http.SameSiteNoneMode
	} else {
		cookie.Secure = false
		cookie.SameSite = http.SameSiteLaxMode
	}

	// 空のTokenを設定する場合はCookieを即時無効化する。
	if token == "" {
		cookie.MaxAge = -1
	}

	c.SetCookie(cookie)
}

// RefreshTokenのCookieを削除する。
func (uc *userController) clearRefreshCookie(c echo.Context) {

	uc.setRefreshCookie(
		c,
		"",
		time.Unix(1, 0),
	)
}

func (uc *userController) Retire(c echo.Context) error {
	var in model.RetireInput
	if err := decode(c, &in); err != nil {
		return err
	}
	if err := uc.uu.Retire(c.Request().Context(), session(c), in); err != nil {
		return err
	}
	uc.clearRefreshCookie(c)
	return c.JSON(http.StatusAccepted, map[string]string{"status": "deleting"})
}
