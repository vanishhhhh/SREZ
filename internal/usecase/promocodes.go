package usecase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"srez/internal/entities"
)

const maxBrandPromocodes = 200
const promoCreateWindow = 10 * time.Minute
const maxPromoCreatesPerBrandWindow = 10
const maxPromoCreatesPerActorWindow = 25

var (
	ErrPromoVersion         = errors.New("promocode version changed")
	ErrPromoCodeUnavailable = errors.New("promocode code unavailable")
	ErrPromoCampaignCap     = errors.New("promocode campaign limit reached")
	ErrPromoKeyConflict     = errors.New("promocode creation key was used with different data")
)

type PromoCreateRate struct{ RetryAfter int64 }

func (e *PromoCreateRate) Error() string { return "promocode creation rate limited" }

var promoRequestKey = regexp.MustCompile(`^[A-Za-z0-9._:-]{16,128}$`)

type PromoCreate struct {
	Code, Name string
	Terms      entities.PromoTerms
}

type PromoPatch struct {
	Name  *string
	Terms *entities.PromoTerms
}

type PromoQuery struct {
	Search, Scope, Status string
	BeforeID              int64
	Limit                 int
}

type PromoView struct {
	Campaign    entities.Promocode
	Status      string
	BrandStatus entities.BrandStatus
}

// ETag reflects live catalog deletion and scheduled status changes as well as
// stored edits. It is an opaque strong validator for an individual resource.
func (v PromoView) ETag() string {
	h := sha256.New()
	fmt.Fprintf(h, "%d:%d:%s:%s:", v.Campaign.ID, v.Campaign.Revision, v.BrandStatus, v.Status)
	if at := v.Campaign.TermsLockedAt; at != nil {
		fmt.Fprintf(h, "%d:", at.UnixMicro())
	}
	for _, id := range v.Campaign.Terms.ProductIDs {
		fmt.Fprintf(h, "%d,", id)
	}
	return `"` + hex.EncodeToString(h.Sum(nil)) + `"`
}

type promoTx interface {
	PromoNow(context.Context) (time.Time, error)
	Promo(context.Context, int64) (entities.Promocode, error)
	ListPromos(context.Context, PromoQuery, entities.BrandStatus, time.Time) ([]entities.Promocode, error)
	PromoCount(context.Context) (int, error)
	OwnPromoProducts(context.Context, []int64) (bool, error)
	PromoCreateRequest(context.Context, int64, string) (int64, []byte, error)
	ReservePromoCreate(context.Context, int64, time.Time, time.Time, int, int) (int64, error)
	InsertPromo(context.Context, entities.Promocode) (int64, error)
	SavePromo(context.Context, entities.Promocode, bool) error
	RecordPromoCreateRequest(context.Context, int64, string, [32]byte, int64) error
	AuditPromo(context.Context, int64, string, *entities.Promocode, entities.Promocode) error
}

func (m *Management) withinPromo(ctx context.Context, actor, brand int64, fn func(promoTx, entities.BrandStatus, time.Time) error) error {
	return m.brand(ctx, actor, brand, promocodesManage, func(tx ManagementTx, b *entities.Brand) error {
		promos, ok := tx.(promoTx)
		if !ok {
			return errors.New("promocode repository unavailable")
		}
		now, err := promos.PromoNow(ctx)
		if err != nil {
			return err
		}
		return fn(promos, b.Status(), now)
	})
}

func (m *Management) readPromos(ctx context.Context, actor, brand int64, fn func(promoTx, entities.BrandStatus, time.Time) error) error {
	store, ok := m.repo.(interface {
		WithinPromoRead(context.Context, int64, int64, func(ManagementTx, entities.BrandStatus, time.Time) error) error
	})
	if !ok {
		return errors.New("promocode read repository unavailable")
	}
	return store.WithinPromoRead(ctx, actor, brand, func(tx ManagementTx, status entities.BrandStatus, now time.Time) error {
		if err := authorize(ctx, tx, actor, promocodesManage); err != nil {
			return err
		}
		promos, ok := tx.(promoTx)
		if !ok {
			return errors.New("promocode repository unavailable")
		}
		return fn(promos, status, now)
	})
}

func promoView(p entities.Promocode, brand entities.BrandStatus, now time.Time) PromoView {
	return PromoView{Campaign: p, Status: p.Status(now, brand), BrandStatus: brand}
}

func (m *Management) CreatePromocode(ctx context.Context, actor, brand int64, key string, input PromoCreate) (result PromoView, err error) {
	if !promoRequestKey.MatchString(key) {
		return result, entities.ErrInvalidValue
	}
	input.Code, err = entities.NormalizePromoCode(input.Code)
	if err != nil {
		return result, err
	}
	input.Name, err = entities.NormalizePromoName(input.Name)
	if err != nil {
		return result, err
	}
	input.Terms, err = input.Terms.Normalize(true)
	if err != nil {
		return result, err
	}
	// Both omitted and empty all-products selections describe the same request.
	if len(input.Terms.ProductIDs) == 0 {
		input.Terms.ProductIDs = nil
	}
	body, err := json.Marshal(input)
	if err != nil {
		return result, err
	}
	hash := sha256.Sum256(body)

	var rejected error
	err = m.withinPromo(ctx, actor, brand, func(tx promoTx, status entities.BrandStatus, now time.Time) error {
		id, previousHash, err := tx.PromoCreateRequest(ctx, actor, key)
		if err != nil {
			return err
		}
		if id != 0 {
			if !slices.Equal(previousHash, hash[:]) {
				return ErrPromoKeyConflict
			}
			p, err := tx.Promo(ctx, id)
			result = promoView(p, status, now)
			return err
		}
		if err := guardPromoOperation(ctx, tx, actor, key); err != nil {
			return err
		}
		if status == entities.BrandSuspended {
			return ErrForbidden
		}
		count, err := tx.PromoCount(ctx)
		if err != nil {
			return err
		}
		if count >= maxBrandPromocodes {
			return ErrPromoCampaignCap
		}
		retry, err := tx.ReservePromoCreate(ctx, actor, now, now.Add(promoCreateWindow), maxPromoCreatesPerBrandWindow, maxPromoCreatesPerActorWindow)
		if err != nil {
			return err
		}
		if retry > 0 {
			return &PromoCreateRate{RetryAfter: retry}
		}
		owned, err := tx.OwnPromoProducts(ctx, input.Terms.ProductIDs)
		if err != nil {
			return err
		}
		if !owned {
			// Commit the charged attempt for a scoped lookup failure.
			rejected = ErrResourceHidden
			return nil
		}
		p := entities.Promocode{
			BrandID: brand, CreatedBy: actor, Revision: 1, Code: input.Code, Name: input.Name,
			Terms: input.Terms, CreatedAt: now, UpdatedAt: now,
		}
		p.ID, err = tx.InsertPromo(ctx, p)
		if errors.Is(err, ErrPromoCodeUnavailable) {
			// DO NOTHING left the transaction usable. Charge collisions too.
			rejected = err
			return nil
		}
		if err != nil {
			return err
		}
		if err = tx.AuditPromo(ctx, actor, "create", nil, p); err != nil {
			return err
		}
		if err = tx.RecordPromoCreateRequest(ctx, actor, key, hash, p.ID); err != nil {
			return err
		}
		result = promoView(p, status, now)
		return nil
	})
	if err != nil {
		return PromoView{}, err
	}
	return result, rejected
}

func (m *Management) Promocode(ctx context.Context, actor, brand, id int64) (result PromoView, err error) {
	err = m.readPromos(ctx, actor, brand, func(tx promoTx, status entities.BrandStatus, now time.Time) error {
		p, err := tx.Promo(ctx, id)
		result = promoView(p, status, now)
		return err
	})
	return
}

func (m *Management) Promocodes(ctx context.Context, actor, brand int64, q PromoQuery) (items []PromoView, next string, err error) {
	q.Search = strings.TrimSpace(q.Search)
	if q.Limit < 1 || q.Limit > 50 || q.BeforeID < 0 || len(q.Search) > 160 || strings.ContainsRune(q.Search, 0) ||
		(q.Scope != "" && q.Scope != entities.PromoAllProducts && q.Scope != entities.PromoSelectedProducts) ||
		(q.Status != "" && q.Status != "active" && q.Status != "disabled" && q.Status != "expired" && q.Status != "scheduled") {
		return nil, "", entities.ErrInvalidValue
	}
	items = make([]PromoView, 0, q.Limit)
	err = m.readPromos(ctx, actor, brand, func(tx promoTx, status entities.BrandStatus, now time.Time) error {
		promos, err := tx.ListPromos(ctx, q, status, now)
		if err != nil {
			return err
		}
		if len(promos) > q.Limit {
			promos = promos[:q.Limit]
			next = strconv.FormatInt(promos[len(promos)-1].ID, 10)
		}
		for _, p := range promos {
			items = append(items, promoView(p, status, now))
		}
		return nil
	})
	return
}

func (m *Management) EditPromocode(ctx context.Context, actor, brand, id int64, match string, patch PromoPatch) (PromoView, error) {
	if patch.Name == nil && patch.Terms == nil {
		return PromoView{}, entities.ErrInvalidValue
	}
	return m.changePromocode(ctx, actor, brand, id, match, "edit",
		func(tx promoTx, status entities.BrandStatus, _ time.Time, p *entities.Promocode) (bool, error) {
			if status == entities.BrandSuspended {
				return false, ErrForbidden
			}
			var err error
			if patch.Name != nil {
				p.Name, err = entities.NormalizePromoName(*patch.Name)
				if err != nil {
					return false, err
				}
			}
			if patch.Terms == nil {
				return false, nil
			}
			if p.TermsLockedAt != nil {
				return false, ErrConflict
			}
			terms, err := patch.Terms.Normalize(true)
			if err != nil {
				return false, err
			}
			owned, err := tx.OwnPromoProducts(ctx, terms.ProductIDs)
			if err != nil {
				return false, err
			}
			if !owned {
				return false, ErrResourceHidden
			}
			replaceProducts := !slices.Equal(p.Terms.ProductIDs, terms.ProductIDs)
			if !replaceProducts {
				terms.ProductIDs = p.Terms.ProductIDs
			}
			p.Terms = terms
			return replaceProducts, nil
		})
}

func (m *Management) SetPromocodeActivation(ctx context.Context, actor, brand, id int64, match string, enabled bool) (PromoView, error) {
	action := "disable"
	if enabled {
		action = "enable"
	}
	return m.changePromocode(ctx, actor, brand, id, match, action,
		func(_ promoTx, status entities.BrandStatus, now time.Time, p *entities.Promocode) (bool, error) {
			if enabled && status != entities.BrandActive {
				return false, ErrForbidden
			}
			if enabled && !p.CanEnable(now, status) {
				return false, ErrConflict
			}
			p.Enabled = enabled
			return false, nil
		})
}

func (m *Management) changePromocode(ctx context.Context, actor, brand, id int64, match, action string,
	change func(promoTx, entities.BrandStatus, time.Time, *entities.Promocode) (bool, error)) (result PromoView, err error) {
	err = m.withinPromo(ctx, actor, brand, func(tx promoTx, status entities.BrandStatus, now time.Time) error {
		before, err := tx.Promo(ctx, id)
		if err != nil {
			return err
		}
		result = promoView(before, status, now)
		if match != result.ETag() {
			return ErrPromoVersion
		}
		after := before
		replaceProducts, err := change(tx, status, now, &after)
		if err != nil {
			return err
		}
		if reflect.DeepEqual(before, after) {
			return nil
		}
		after.Revision++
		if now.After(before.UpdatedAt) {
			after.UpdatedAt = now
		}
		if err = tx.SavePromo(ctx, after, replaceProducts); err != nil {
			return err
		}
		if err = tx.AuditPromo(ctx, actor, action, &before, after); err != nil {
			return err
		}
		result = promoView(after, status, now)
		return nil
	})
	return
}
