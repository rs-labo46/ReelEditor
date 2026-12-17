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
