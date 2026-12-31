package router

import (
	"crypto/rand"
	"net/http"
	"time"

	"reeleditor/controller"
	"reeleditor/middleware"
	"reeleditor/model"
	"reeleditor/usecase"

	"github.com/golang-jwt/jwt/v5"
	echojwt "github.com/labstack/echo-jwt/v4"
	"github.com/labstack/echo/v4"
	echomw "github.com/labstack/echo/v4/middleware"
)

// 公開する機能だけを登録する。authはJWTとTokenVersionの検証を通る。
type Register func(e *echo.Echo, auth *echo.Group, rl *middleware.RateLimitMiddleware)

func NewRouter(
	uc controller.IUserController,
	cc controller.IConfigController,
	rlmw *middleware.RateLimitMiddleware,
	tvmw *middleware.TokenVersionMiddleware,
	key []byte,
	origin string,
	production bool,
	register ...Register,
) *echo.Echo {
	e := echo.New()
	e.HideBanner = true

	// 直接接続用。プロキシ経由の本番環境では信頼済みプロキシの構成に合わせる。
	e.IPExtractor = echo.ExtractIPDirect()
	e.HTTPErrorHandler = controller.ErrorHandler

	// 共通のレスポンスヘッダーを設定する。
	e.Use(responseHeaders)
	e.Use(echomw.RecoverWithConfig(echomw.RecoverConfig{
		DisablePrintStack: true,
	}))

	// 許可されたOriginに対してブラウザのクロスオリジン通信を許可する。
	e.Use(echomw.CORSWithConfig(echomw.CORSConfig{
		AllowOrigins:     []string{origin},
		AllowCredentials: true,
		AllowMethods:     []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete, http.MethodPatch, http.MethodOptions},
		AllowHeaders:     []string{"Content-Type", "Authorization", "X-CSRF-Token"},
		ExposeHeaders:    []string{"X-Request-ID", "Retry-After"},
	}))

	// API全体をIP単位で制限してからCSRFを検証する。
	// CSRFで拒否されるリクエストも集計対象にする。
	api := e.Group("/api",
		rlmw.IPLimiter("api", 300, time.Minute),
		middleware.CSRF(origin, production),
	)

	api.GET("/config", cc.Config)
	api.GET("/csrf", uc.CsrfToken)

	// 会員登録・ログインではBodyを読み込む前に容量を制限する。
	api.POST("/signup", uc.SignUp,
		echomw.BodyLimit("16KiB"),
		rlmw.SignupLimiter(10, 15*time.Minute),
	)
	api.POST("/login", uc.Login,
		echomw.BodyLimit("16KiB"),
		rlmw.LoginLimiter(30, 15*time.Minute),
	)
	// RefreshはCookieを使用する。
	api.POST("/refresh", uc.Refresh,
		echomw.BodyLimit("16KiB"),
		rlmw.IPLimiter("refresh", 60, time.Minute),
	)

	// AccessTokenを必要とするAPIをグループ化する。
	auth := api.Group("")

	// JWTの署名と有効期限を検証する。
	auth.Use(echojwt.WithConfig(echojwt.Config{
		SigningKey:    key,
		SigningMethod: "HS256",
		TokenLookup:   "header:Authorization:Bearer ",
		NewClaimsFunc: func(c echo.Context) jwt.Claims {
			return &usecase.AccessClaims{}
		},
		ErrorHandler: func(c echo.Context, err error) error {
			return model.ErrAuth
		},
	}))

	// 署名検証済みJWTのTokenVersionとDBの状態を照合する。
	auth.Use(tvmw.Check)
	auth.GET("/me", uc.Me)
	auth.POST("/logout", uc.Logout, echomw.BodyLimit("16KiB"))

	for _, add := range register {
		add(e, auth, rlmw)
	}
	return e
}

// APIレスポンスのキャッシュや不要なコンテンツ解釈を抑止する。
func responseHeaders(next echo.HandlerFunc) echo.HandlerFunc {
	return func(c echo.Context) error {
		h := c.Response().Header()
		h.Set("X-Request-ID", rand.Text())
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		h.Set("Referrer-Policy", "no-referrer")
		return next(c)
	}
}

func ProjectRoutes(pc controller.IProjectController) Register {
	return func(_ *echo.Echo, auth *echo.Group, rl *middleware.RateLimitMiddleware) {
		projects := auth.Group("/projects", echomw.BodyLimit("16KiB"))
		projects.GET("", pc.GetAllProjects)
		projects.POST("", pc.CreateProject, rl.IPLimiter("project-create", 30, time.Minute))
		projects.GET("/:projectId", pc.GetProjectByID)
		projects.PATCH("/:projectId", pc.UpdateProject)
		projects.DELETE("/:projectId", pc.DeleteProject)
	}
}

func SourceRoutes(sc controller.ISourceController) Register {
	return func(e *echo.Echo, auth *echo.Group, rl *middleware.RateLimitMiddleware) {
		mediaLimit := middleware.MediaLimit(2)
		project := auth.Group("/projects/:projectId", echomw.BodyLimit("16KiB"))
		project.PUT("/edit", sc.SaveEdit)
		sources := project.Group("/sources")
		sources.POST("", sc.Reserve, rl.IPLimiter("reserve", 30, time.Minute))
		sources.GET("/:sourceId", sc.GetSource)
		sources.POST("/:sourceId/complete", sc.Complete, rl.IPLimiter("probe", 30, time.Minute), mediaLimit)
		sources.POST("/:sourceId/read-url", sc.ReadURL)
		sources.DELETE("/:sourceId", sc.DeleteSource)

		// 転送用URLは署名・有効期限・所有者・TokenVersionをUsecaseで照合する。
		storage := e.Group("/__local-storage", rl.IPLimiter("transfer", 60, time.Minute), mediaLimit)
		storage.PUT("/:sourceId", sc.Upload)
		storage.GET("/:sourceId", sc.Read)
	}
}

// 退会には本人確認が必要なため、認証済みのルートに登録する。
// 15分間のリクエスト数を、IPアドレスごとに30回、ユーザーごとに5回までに制限する。
func RetirementRoutes(uc controller.IUserController) Register {
	return func(_ *echo.Echo, auth *echo.Group, rl *middleware.RateLimitMiddleware) {
		auth.DELETE("/me", uc.Retire,
			echomw.BodyLimit("16KiB"),
			rl.IPLimiter("retire", 30, 15*time.Minute),
			rl.UserLimiter("retire-user", 5, 15*time.Minute),
		)
	}
}
