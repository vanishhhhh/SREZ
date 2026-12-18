package usecase

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"srez/internal/entities"
	"srez/internal/security"
)

type authSpy struct{ calls int }

func (s *authSpy) Register(context.Context, entities.User) (*entities.User, error) {
	s.calls++
	return nil, ErrAccountExists
}
func (s *authSpy) FindLogin(context.Context, string) (*entities.User, error) {
	s.calls++
	return nil, nil
}
func (s *authSpy) Rehash(context.Context, int64, string, string) error        { return nil }
func (s *authSpy) AccessSession(context.Context, int64, string) (bool, error) { return true, nil }
func (s *authSpy) CreateSession(context.Context, entities.AuthSession, []byte, string) error {
	s.calls++
	return nil
}
func (s *authSpy) Session(context.Context, []byte) (*entities.AuthSession, error) {
	s.calls++
	return nil, nil
}
func (s *authSpy) Rotate(context.Context, []byte, []byte, string, bool) (*entities.AuthSession, error) {
	s.calls++
	return nil, ErrAuth
}
func TestAuthRejectsInvalidBeforeStorage(t *testing.T) {
	repo := &authSpy{}
	tokens, _ := security.NewTokens([]byte(strings.Repeat("a", 32)), []byte(strings.Repeat("b", 32)), "srez", "api")
	a := NewAuth(repo, security.NewPasswords(1), tokens)
	ctx := context.Background()
	for _, email := range []string{"invalid", "юзер@example.com", strings.Repeat("a", 255) + "@example.com"} {
		if _, err := a.Register(ctx, email, "valid_user", "Test", "a long enough password", true, CurrentAgreementVersion); !errors.Is(err, entities.ErrInvalidValue) {
			t.Fatal(err)
		}
	}
	if _, err := a.Register(ctx, "valid@example.com", "valid_user", "Test", "short", true, CurrentAgreementVersion); err == nil {
		t.Fatal("short password")
	}
	if _, err := a.Refresh(ctx, "bad", "csrf", false); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	if _, err := a.CSRF(ctx, ""); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	if repo.calls != 0 {
		t.Fatal("storage called for malformed request")
	}
	if _, err := a.Login(ctx, "missing", "a wrong long password"); !errors.Is(err, ErrAuth) {
		t.Fatal(err)
	}
	if repo.calls != 1 {
		t.Fatal("unexpected storage calls")
	}
}

type blockedVerificationSender struct {
	started chan struct{}
	release chan struct{}
}

func (s *blockedVerificationSender) SendPasswordReset(context.Context, string, string) error {
	return errors.New("unexpected reset")
}
func (s *blockedVerificationSender) SendVerification(ctx context.Context, _, _ string) error {
	s.started <- struct{}{}
	select {
	case <-s.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestVerificationSaturationDoesNotBlockHTTP(t *testing.T) {
	sender := &blockedVerificationSender{make(chan struct{}, 10), make(chan struct{})}
	defer close(sender.release)
	v := NewEmailVerification(nil, sender, "http://127.0.0.1", security.Digest("local"), DefaultVerificationPolicy())
	reported := make(chan struct{}, 1)
	v.OnDeliveryError = func() { reported <- struct{}{}; <-sender.release }
	done := make(chan struct{})
	go func() {
		for range 10 {
			v.send("fixture@example.test", security.Random())
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("blocked on SMTP or overflow logger")
	}
	select {
	case <-reported:
	case <-time.After(2 * time.Second):
		t.Fatal("missing overflow event")
	}
	for range 8 {
		select {
		case <-sender.started:
		case <-time.After(2 * time.Second):
			t.Fatal("sender was not scheduled")
		}
	}
	if len(v.slots) != 8 || len(sender.started) != 0 || len(reported) != 0 {
		t.Fatal("unbounded senders or overflow reports")
	}
}
