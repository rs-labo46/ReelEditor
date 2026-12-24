package validator

import "regexp"

type IProjectValidator interface {
	Name(string) bool
	Key(string) bool
}

type projectValidator struct{}

func NewProjectValidator() IProjectValidator { return &projectValidator{} }

var requestKey = regexp.MustCompile(`^[A-Za-z0-9_-]{8,128}$`)

func (pv *projectValidator) Name(s string) bool { return validName(s, 50) }

func (pv *projectValidator) Key(s string) bool { return requestKey.MatchString(s) }
