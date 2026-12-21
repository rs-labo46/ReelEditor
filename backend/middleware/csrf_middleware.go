package middleware

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"net/http"

	"reeleditor/model"

	"github.com/labstack/echo/v4"
)

const csrfCookieName = "_csrf"

// 信頼済みOriginを確認し、更新のリクエストではCookieとHeaderを照合する。
func CSRF(origin string, production bool) echo.MiddlewareFunc {
	return csrfWithRandom(origin, production, rand.Read)
}

func csrfWithRandom(origin string, production bool, read func([]byte) (int, error)) echo.MiddlewareFunc {
	return func(next echo.HandlerFunc) echo.HandlerFunc {
		return func(c echo.Context) error {
			req := c.Request()
			origins := req.Header.Values("Origin")
			sites := req.Header.Values("Sec-Fetch-Site")
			if len(origins) > 1 || len(sites) > 1 {
				return model.ErrCSRF
			}

			// 許可していないOriginと、Originなしの別サイトからの通信を拒否する。
			from := req.Header.Get("Origin")
			site := req.Header.Get("Sec-Fetch-Site")
			if (from != "" && from != origin) ||
				(from == "" && (site == "cross-site" || site == "same-site")) {
				return model.ErrCSRF
			}

			token := getCSRFToken(req)

			// CSRF取得APIでは、必要な場合だけ新しいTokenを生成する。
			if req.Method == http.MethodGet && req.URL.Path == "/api/csrf" {
				if token == "" {
					data := make([]byte, 32)
					if _, err := read(data); err != nil {
						return model.ErrUnavailable
					}
					token = base64.RawURLEncoding.EncodeToString(data)
				}
				setCSRFCookie(c, token, production)
				c.Set("csrf", token)
				return next(c)
			}

			// 読み取り専用のHTTPメソッドはToken照合を省略。
			switch req.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
				return next(c)
			}

			// Sec-Fetch-Siteがなくても、更新系ではToken照合を必須とする。
			headers := req.Header.Values("X-CSRF-Token")
			if token == "" || len(headers) != 1 || len(headers[0]) != 43 ||
				subtle.ConstantTimeCompare([]byte(token), []byte(headers[0])) != 1 {
				return model.ErrCSRF
			}

			return next(c)
		}
	}
}

// 同名Cookieの重複や不正な形式のTokenを受け入れない。
func getCSRFToken(req *http.Request) string {
	cookies := req.CookiesNamed(csrfCookieName)
	if len(cookies) != 1 {
		return ""
	}

	token := cookies[0].Value
	if len(token) != 43 {
		return ""
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(data) != 32 {
		return ""
	}
	return token
}

// CSRF Cookieの設定を開発環境・本番環境で切り替え。
func setCSRFCookie(c echo.Context, token string, production bool) {
	cookie := new(http.Cookie)
	cookie.Name = csrfCookieName
	cookie.Value = token
	cookie.Path = "/"
	cookie.HttpOnly = true
	cookie.MaxAge = 86400
	if production {
		cookie.Secure = true
		cookie.SameSite = http.SameSiteNoneMode
	} else {
		cookie.Secure = false
		cookie.SameSite = http.SameSiteLaxMode
	}
	c.SetCookie(cookie)
}
