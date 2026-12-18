package validator

import (
	"net/mail"
	"strings"
	"unicode"
	"unicode/utf8"

	"reeleditor/model"
)

type IUserValidator interface {
	UserValidate(model.SignupInput) error
	LoginValidate(model.LoginInput) error
}

type userValidator struct{}

func NewUserValidator() IUserValidator { return &userValidator{} }

func validName(s string, max int) bool {
	return s != "" && utf8.RuneCountInString(s) <= max && strings.IndexFunc(s, unicode.IsControl) < 0
}

func (uv *userValidator) UserValidate(in model.SignupInput) error {

	if !validName(in.Name, 50) ||
		utf8.RuneCountInString(in.Password) < 8 ||
		len(in.Password) > 72 {

		return model.ErrInvalid
	}

	if err := uv.LoginValidate(model.LoginInput{
		Email:    in.Email,
		Password: in.Password,
	}); err != nil {
		return model.ErrInvalid
	}

	return nil
}

func (uv *userValidator) LoginValidate(in model.LoginInput) error {
	address, err := mail.ParseAddress(in.Email)
	_, domain, ok := strings.Cut(in.Email, "@")
	if err != nil || address.Address != in.Email || len(in.Email) > 254 || !ok || !strings.Contains(domain, ".") ||
		in.Password == "" || len(in.Password) > 72 {
		return model.ErrLogin
	}
	return nil
}
