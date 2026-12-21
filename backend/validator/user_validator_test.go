package validator

import (
	"strings"
	"testing"

	"reeleditor/model"
)

func TestPasswordBytes(t *testing.T) {
	uv := NewUserValidator()
	in := model.SignupInput{Name: "利用者", Email: "x@example.com", Password: strings.Repeat("あ", 24)}
	if uv.UserValidate(in) != nil {
		t.Fatal("72バイト")
	}
	in.Password += "a"
	if uv.UserValidate(in) == nil {
		t.Fatal("73バイト")
	}
}

func TestSignupValidation(t *testing.T) {
	uv := NewUserValidator()
	for _, tc := range []struct {
		name  string
		in    model.SignupInput
		valid bool
	}{
		{"valid", model.SignupInput{Name: "利用者", Email: "x@example.com", Password: "Password123!"}, true},
		{"empty name", model.SignupInput{Name: "", Email: "x@example.com", Password: "Password123!"}, false},
		{"long name", model.SignupInput{Name: strings.Repeat("あ", 51), Email: "x@example.com", Password: "Password123!"}, false},
		{"control", model.SignupInput{Name: "x\n", Email: "x@example.com", Password: "Password123!"}, false},
		{"short password", model.SignupInput{Name: "x", Email: "x@example.com", Password: "1234567"}, false},
		{"invalid email", model.SignupInput{Name: "x", Email: "bad", Password: "Password123!"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := uv.UserValidate(tc.in); (err == nil) != tc.valid {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}
func TestLoginValidation(t *testing.T) {
	uv := NewUserValidator()
	for _, tc := range []struct {
		email, password string
		valid           bool
	}{{"x@example.com", "p", true}, {"bad", "p", false}, {"Name <x@example.com>", "p", false}, {strings.Repeat("x", 250) + "@example.com", "p", false}, {"x@localhost", "p", false}, {"x@example.com", "", false}, {"x@example.com", strings.Repeat("a", 73), false}} {
		if err := uv.LoginValidate(model.LoginInput{Email: tc.email, Password: tc.password}); (err == nil) != tc.valid {
			t.Errorf("email length=%d password length=%d: %v", len(tc.email), len(tc.password), err)
		}
	}
}
