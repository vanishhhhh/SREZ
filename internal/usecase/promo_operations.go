package usecase

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"strings"
	"time"

	"srez/internal/entities"
)

const recoveredOperationPrefix = "srez-op:"

type PromoOperation struct {
	Key      string `json:"key"`
	ResultID int64  `json:"result_id,omitempty"`
}

type promoOperationTx interface {
	PromoOperation(context.Context, int64, string, string) (PromoOperation, error)
}

func operation(ctx context.Context, tx any, actor int64, action, key string) (PromoOperation, error) {
	repo, ok := tx.(promoOperationTx)
	if !ok {
		return PromoOperation{}, ErrConflict
	}
	switch action {
	case "begin":
		var random [16]byte
		if _, err := rand.Read(random[:]); err != nil {
			return PromoOperation{}, err
		}
		key = recoveredOperationPrefix + hex.EncodeToString(random[:])
	case "clear", "ack":
		requestKey, _, _ := strings.Cut(key, "/")
		if !strings.HasPrefix(requestKey, recoveredOperationPrefix) || !promoRequestKey.MatchString(requestKey) {
			return PromoOperation{}, entities.ErrInvalidValue
		}
	}
	return repo.PromoOperation(ctx, actor, action, key)
}

func guardPromoOperation(ctx context.Context, tx any, actor int64, key string) error {
	if _, ok := tx.(promoOperationTx); !ok && !strings.HasPrefix(key, recoveredOperationPrefix) {
		return nil // Existing adapters can continue handling legacy keys.
	}
	_, err := operation(ctx, tx, actor, "execute", key)
	return err
}

func (o *Orders) CheckoutOperation(ctx context.Context, actor int64, action, key string) (result PromoOperation, err error) {
	if err = buyerID(actor); err != nil {
		return
	}
	err = o.repo.WithinCheckout(ctx, actor, func(tx CheckoutTx) error {
		var err error
		result, err = operation(ctx, tx, actor, action, key)
		return err
	})
	return
}

func (m *Management) CampaignOperation(ctx context.Context, actor, brand int64, action, key string) (result PromoOperation, err error) {
	run := m.withinPromo
	if action == "read" {
		run = m.readPromos
	}
	err = run(ctx, actor, brand, func(tx promoTx, status entities.BrandStatus, _ time.Time) error {
		if action == "begin" && status == entities.BrandSuspended {
			return ErrForbidden
		}
		var err error
		result, err = operation(ctx, tx, actor, action, key)
		return err
	})
	return
}
