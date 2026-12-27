package usecase

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"reeleditor/model"
	"strings"
	"testing"
	"time"
)

type badMediaReader struct{}

func (badMediaReader) Read([]byte) (int, error) { return 0, errors.New("read failure") }
func TestStorageSignedLinks(t *testing.T) {
	u, _, _, _, _, s := mediaFixture()
	until := time.Now().Add(time.Minute)
	token := mediaToken(t, u.link(s, 9, 1, "PUT", until))
	got, p, ok := u.verify("PUT", 1, token)
	if !ok || got != s || p != 9 {
		t.Fatal("valid token rejected")
	}
	for _, tc := range []struct {
		name, method, token string
		id                  uint64
	}{
		{"wrong method", "GET", token, 1}, {"wrong id", "PUT", token, 2}, {"tamper", "PUT", "8" + token[1:], 1}, {"malformed", "PUT", "a.b", 1}, {"oversize", "PUT", strings.Repeat("x", 161), 1}, {"expired", "PUT", mediaToken(t, u.link(s, 9, 1, "PUT", time.Now().Add(-time.Second))), 1}, {"signed malformed", "PUT", "bad.2.9.123." + u.signature("PUT", 1, "bad.2.9.123"), 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, ok := u.verify(tc.method, tc.id, tc.token); ok {
				t.Fatal("invalid token accepted")
			}
		})
	}
}
func TestStorageTransfer(t *testing.T) {
	ctx := context.Background()
	u, r, _, a, _, s := mediaFixture()
	addMedia(r, 1, "reserved")
	put := mediaToken(t, u.link(s, 9, 1, "PUT", time.Now().Add(time.Minute)))
	data := []byte("video bytes")
	assertMediaErr(t, u.Upload(ctx, 1, "bad", bytes.NewReader(data)), model.ErrUpload)
	assertMediaErr(t, u.Upload(ctx, 1, put, badMediaReader{}), model.ErrInvalid)
	assertMediaErr(t, u.Upload(ctx, 1, put, bytes.NewReader(nil)), model.ErrTooLarge)
	assertMediaErr(t, u.Upload(ctx, 1, put, bytes.NewReader(make([]byte, model.MaxSourceBytes+1))), model.ErrTooLarge)
	if r.calls["save-file"] != 0 {
		t.Fatal("invalid upload wrote file")
	}
	assertMediaErr(t, u.Upload(ctx, 1, put, bytes.NewReader(data)), nil)
	assertMediaErr(t, u.Upload(ctx, 1, put, bytes.NewReader([]byte("changed"))), model.ErrUploaded)
	if !bytes.Equal(r.files[1], data) {
		t.Fatal("file changed")
	}
	_, err := u.ReadURL(ctx, s, 9, 1)
	assertMediaErr(t, err, model.ErrNotFound)
	_, err = u.Read(ctx, 1, put)
	assertMediaErr(t, err, model.ErrRead)
	get := mediaToken(t, u.link(s, 9, 1, "GET", time.Now().Add(time.Minute)))
	_, err = u.Read(ctx, 1, get)
	assertMediaErr(t, err, model.ErrRead)
	src := r.sources[1]
	src.State = "ready"
	r.sources[1] = src
	link, err := u.ReadURL(ctx, s, 9, 1)
	assertMediaErr(t, err, nil)
	get = mediaToken(t, link)
	raw, err := u.Read(ctx, 1, get)
	assertMediaErr(t, err, nil)
	if !bytes.Equal(raw, data) {
		t.Fatal("read mismatch")
	}
	assertMediaErr(t, u.Upload(ctx, 1, put, bytes.NewReader(data)), model.ErrUpload)
	a.user.TokenVersion++
	_, err = u.Read(ctx, 1, get)
	assertMediaErr(t, err, model.ErrAuth)
	assertMediaErr(t, u.Upload(ctx, 1, put, bytes.NewReader(data)), model.ErrAuth)
}
func TestStorageAccessFailures(t *testing.T) {
	ctx := context.Background()
	for _, state := range []string{"reserved", "ready"} {
		t.Run(state, func(t *testing.T) {
			u, r, p, _, _, s := mediaFixture()
			src := addMedia(r, 1, state)
			token := mediaToken(t, u.link(s, 9, 1, "PUT", time.Now().Add(time.Minute)))
			p.detailErr = model.ErrNotFound
			assertMediaErr(t, u.Upload(ctx, 1, token, strings.NewReader("data")), model.ErrNotFound)
			if r.calls["save-file"] != 0 {
				t.Fatal("other project wrote file")
			}
			p.detailErr = nil
			_, err := u.ReadURL(ctx, s, 9, 99)
			assertMediaErr(t, err, model.ErrNotFound)
			r.fail = "get"
			r.failure = model.ErrUnavailable
			assertMediaErr(t, u.Upload(ctx, 1, token, strings.NewReader("data")), model.ErrUnavailable)
			r.fail = ""
			src.UploadExpiresAt = nil
			r.sources[1] = src
			assertMediaErr(t, u.Upload(ctx, 1, token, strings.NewReader("data")), model.ErrUpload)
			got, err := u.GetSource(ctx, s, 9, 1)
			assertMediaErr(t, err, nil)
			if state == "reserved" && got.State != "expired" {
				t.Fatal("expired state missing")
			}
			if state == "ready" {
				link, err := u.ReadURL(ctx, s, 9, 1)
				assertMediaErr(t, err, nil)
				_, err = u.Read(ctx, 1, mediaToken(t, link))
				assertMediaErr(t, err, model.ErrNotFound)
			}
			if r.calls["save-file"] != 0 {
				t.Fatal(fmt.Sprintf("unexpected writes %v", r.calls))
			}
		})
	}
}

func TestStorageReadFailure(t *testing.T) {
	u, r, p, _, _, s := mediaFixture()
	addMedia(r, 1, "ready")
	link, err := u.ReadURL(context.Background(), s, 9, 1)
	assertMediaErr(t, err, nil)
	token := mediaToken(t, link)
	r.fail = "get"
	r.failure = model.ErrUnavailable
	_, err = u.Read(context.Background(), 1, token)
	assertMediaErr(t, err, model.ErrUnavailable)
	if r.calls["file"] != 0 {
		t.Fatal("read bytes after source failure")
	}
	r.fail = ""
	p.detailErr = model.ErrNotFound
	_, err = u.Read(context.Background(), 1, token)
	assertMediaErr(t, err, model.ErrNotFound)
	if r.calls["file"] != 0 {
		t.Fatal("read bytes after project failure")
	}
}
