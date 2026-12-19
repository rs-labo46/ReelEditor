package middleware

import (
	"strconv"

	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/golang-jwt/jwt/v5"
	"github.com/labstack/echo/v4"
)

type TokenVersionMiddleware struct {
	uu usecase.IUserUsecase
}

func NewTokenVersionMiddleware(uu usecase.IUserUsecase) *TokenVersionMiddleware {
	return &TokenVersionMiddleware{uu: uu}
}

// 署名検証済みJWTとDBの認証状態を照合する。
// Routerでは必ずJWTの署名検証Middlewareの後に接続。
func (m *TokenVersionMiddleware) Check(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		// JWT MiddlewareがContextに格納したTokenを取得。
		user := c.Get("user")
		token, ok := user.(*jwt.Token)
		if !ok || token == nil || !token.Valid || token.Method != jwt.SigningMethodHS256 {
			return model.ErrAuth
		}

		// AccessToken専用のClaimsに型アサーションする。
		claims, ok := token.Claims.(*usecase.AccessClaims)
		if !ok || claims == nil {
			return model.ErrAuth
		}

		// 発行元と必須の時刻情報を確認。
		if claims.Issuer != "reeleditor" || claims.ExpiresAt == nil || claims.IssuedAt == nil {
			return model.ErrAuth
		}
		// v5ではClaims.Valid()ではなくValidatorで時刻情報を検証する。
		validator := jwt.NewValidator(
			jwt.WithIssuer("reeleditor"),
			jwt.WithExpirationRequired(),
			jwt.WithIssuedAt(),
		)
		if err := validator.Validate(claims); err != nil {
			return model.ErrAuth
		}

		// SubjectからユーザーIDを取得する。PostgreSQL bigintの範囲に制限する。
		userID, err := strconv.ParseUint(claims.Subject, 10, 63)
		if err != nil || userID == 0 {
			return model.ErrAuth
		}

		session := model.Session{
			UserID:  userID,
			Version: claims.Version,
		}

		// DBのTokenVersionとユーザーの状態をUsecaseで確認。
		profile, err := m.uu.ValidateTokenVersion(c.Request().Context(), session)
		if err != nil {
			return err
		}

		// 検証済みの認証情報をControllerへ渡す。
		c.Set("session", session)
		c.Set("profile", profile)

		return next(c)
	}
}
