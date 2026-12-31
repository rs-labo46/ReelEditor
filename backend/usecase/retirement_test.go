package usecase

import (
	"context"
	"errors"
	"testing"

	"reeleditor/model"
)

func (r *authRepo) MarkDeleting(_ context.Context, id uint64) error {
	if r.user.ID != id || r.user.Status != "active" {
		return model.ErrAuth
	}
	r.user.Status = "deleting"
	return nil
}

func (r *authRepo) DeleteRetired(context.Context) error {
	if r.user.Status == "deleting" {
		r.user = model.User{}
	}
	return nil
}

func TestRetireUsecase(t *testing.T) {
	s := model.Session{UserID: 1, Version: 2}
	in := model.RetireInput{Confirm: true, Password: "Password123!"}
	unavailable := errors.New("database unavailable")
	for _, tc := range []struct {
		name    string
		prepare func(*authRepo)
	}{
		{"lookup", func(r *authRepo) { r.idErr = unavailable }},
		{"lock", func(r *authRepo) { r.lockErr = unavailable }},
		{"revoke", func(r *authRepo) { r.revokeErr = unavailable }},
		{"version", func(r *authRepo) { r.versionErr = unavailable }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			uu, r := fixture(t)
			tc.prepare(r)
			if err := uu.Retire(t.Context(), s, in); !errors.Is(err, unavailable) || r.user.Status != "active" {
				t.Fatal("DBエラーのときは退会を受け付けない")
			}
		})
	}
	uu, r := fixture(t)
	if err := uu.Retire(t.Context(), s, in); err != nil || r.user.Status != "deleting" || r.revokes != 1 || r.user.TokenVersion != 3 {
		t.Fatal("認証失効と退会の受付")
	}
}

// パスワード照合から行ロックまでの間に認証情報が変わった状況を再現する。
type retirementRepo struct {
	*authRepo
}

func (r retirementRepo) LockUser(ctx context.Context, id uint64) (model.User, error) {
	current, err := r.authRepo.LockUser(ctx, id)
	current.PasswordHash = "changed after verification"
	return current, err
}

func TestRetirePasswordChanged(t *testing.T) {
	uu, r := fixture(t)
	uu.ur = retirementRepo{r}
	err := uu.Retire(t.Context(), model.Session{UserID: 1, Version: 2}, model.RetireInput{Confirm: true, Password: "Password123!"})
	if !errors.Is(err, model.ErrAuth) || r.revokes != 0 || r.versions != 0 || r.user.Status != "active" {
		t.Fatal("照合後にパスワードが変更された利用者を退会させてはいけません")
	}
}
