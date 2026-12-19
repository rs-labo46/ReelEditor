package model

type AuthResponse struct {
	AccessToken string       `json:"access_token"`
	TokenType   string       `json:"token_type"`
	ExpiresIn   int          `json:"expires_in"`
	User        UserResponse `json:"user"`
}

type ErrorResponse struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"request_id"`
}

type ConfigResponse struct {
	Stage         int    `json:"stage"`
	MinPassword   int    `json:"min_password"`
	StorageOrigin string `json:"storage_origin"`
	Saves         bool   `json:"saves"`
	Reads         bool   `json:"reads"`
}
