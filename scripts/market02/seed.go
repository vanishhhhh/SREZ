//go:build marketqa

package main

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"fmt"
	"time"

	"github.com/jmoiron/sqlx"
	"srez/internal/entities"
	"srez/internal/security"
	pg "srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func accounts() []string {
	names := []string{"qa02_owner_a", "qa02_owner_b", "qa02_owner_c", "qa02_admin", "qa02_finance"}
	for i := 1; i <= 10; i++ {
		names = append(names, fmt.Sprintf("qa02_buyer_%02d", i))
	}
	return names
}

func credential(seed []byte, login string) string {
	mac := hmac.New(sha256.New, seed)
	mac.Write([]byte(login))
	return fmt.Sprintf("%X", mac.Sum(nil))
}

type product struct {
	name     string
	category entities.ProductCategory
	price    int64
}

var catalog = []product{
	{"Футболка", "tshirt", 500000}, {"Лонгслив", "tshirt", 200000}, {"Худи", "hoodie", 670000}, {"Поло", "tshirt", 350000}, {"Топ", "tshirt", 240050},
	{"Джинсы", "pants", 1000000}, {"Карго", "pants", 870000}, {"Брюки", "pants", 940000}, {"Джоггеры", "pants", 640000}, {"Шорты", "pants", 499099},
	{"Куртка", "outerwear", 1500000}, {"Плащ", "outerwear", 1330000}, {"Жилет", "outerwear", 790000}, {"Парка", "outerwear", 1740000}, {"Бомбер", "outerwear", 1120050},
}

type basket struct {
	scenario string
	products []int
	quantity int64
}

func cases() []basket {
	three := []int{1, 6, 11}
	result := []basket{
		{"paid", three, 1}, {"paid", []int{1}, 1}, {"paid", []int{1, 6}, 1},
		{"paid", []int{1, 2, 3}, 1}, {"paid", []int{6}, 3}, {"promo", []int{2}, 2},
		{"unpaid", []int{11}, 1}, {"cancelled", []int{1, 11}, 1},
		{"full", []int{6}, 1}, {"partial", three, 1}, {"unknown", []int{1}, 1},
		{"manual", three, 1}, {"pending", []int{6, 11}, 1}, {"promo-refund", []int{2}, 2},
		{"full", three, 1},
	}
	for i := 1; i <= 15; i++ {
		result = append(result, basket{"paid", []int{i}, int64(1 + i%3)})
	}
	return result
}

func populate(ctx context.Context, db *sqlx.DB, seed []byte) error {
	// This registry is private to the disposable schema. It does not change
	// the application migrations or introduce payment or order statuses.
	if _, err := db.ExecContext(ctx, `CREATE TABLE market02.qa02_cases (
		order_id bigint PRIMARY KEY REFERENCES orders(id),
		scenario text NOT NULL,
		source text NOT NULL CHECK (source IN ('simulation','no_payment'))
	)`); err != nil {
		return err
	}
	if err := seedCatalog(ctx, db, seed); err != nil {
		return err
	}
	m := usecase.NewManagement(pg.NewManagement(db))
	start := time.Now().UTC().Truncate(time.Second).Add(-24 * time.Hour)
	campaign, err := m.CreatePromocode(ctx, 1, 1, "market02-campaign-v1", usecase.PromoCreate{Code: "QA02-400", Name: "QA02 400", Terms: entities.PromoTerms{
		Kind: entities.PromoFixed, Value: 40000, Scope: entities.PromoAllProducts, StartsAt: start, EndsAt: start.AddDate(2, 0, 0)}})
	if err != nil {
		return fmt.Errorf("promo: %w", err)
	}
	if _, err = m.SetPromocodeActivation(ctx, 1, 1, campaign.Campaign.ID, campaign.ETag(), true); err != nil {
		return err
	}

	repo := pg.NewSandboxOrders(db)
	repo.EnablePromoSandbox()
	orders := usecase.NewOrders(repo)
	orders.ConfigureCommerce([]byte(security.Random()))
	cart := usecase.NewShopping(pg.NewShopping(db))
	pay := pg.NewSimulatedPayments(db)
	for i, c := range cases() {
		id, buyer := int64(i+1), int64(6+i%10)
		for _, productID := range c.products {
			variant := int64(3*(productID-1) + 1 + i%3)
			if _, err = cart.ChangeCart(ctx, buyer, variant, c.quantity, true); err != nil {
				return fmt.Errorf("cart %d: %w", id, err)
			}
		}
		delivery := &entities.Delivery{City: "Тестоград", NoStreet: true, House: "1", PostalCode: "000000", Recipient: fmt.Sprintf("Покупатель QA02 %02d", buyer-5), Phone: "+70000000000"}
		var order *entities.Order
		if c.scenario == "promo" || c.scenario == "promo-refund" {
			quote, e := orders.ChoosePromotion(ctx, buyer, fmt.Sprint(buyer), "QA02-400", 0, 0)
			if e != nil {
				return fmt.Errorf("quote %d: %w", id, e)
			}
			order, err = orders.CheckoutWithQuote(ctx, buyer, delivery, quote.Token, fmt.Sprintf("market02-checkout-%02d", id))
		} else {
			order, err = orders.CheckoutWithDelivery(ctx, buyer, delivery)
		}
		if err != nil || order.ID() != id {
			return fmt.Errorf("checkout %d: %v", id, err)
		}
		source := "simulation"
		if c.scenario == "unpaid" || c.scenario == "cancelled" {
			source = "no_payment"
		}
		if _, err = db.ExecContext(ctx, "INSERT INTO market02.qa02_cases VALUES($1,$2,$3)", id, c.scenario, source); err != nil {
			return err
		}
		switch c.scenario {
		case "unpaid":
			continue
		case "cancelled":
			_, err = orders.Cancel(ctx, buyer, id)
		default:
			err = simulate(ctx, pay, buyer, id, c.scenario)
		}
		if err != nil {
			return fmt.Errorf("settlement %d: %w", id, err)
		}
	}
	// Leave a deliberate contrast between a live catalog price and its order snapshots.
	newPrice := int64(520000)
	_, err = m.ChangeProduct(ctx, 1, 1, usecase.ProductPatch{PriceKopecks: &newPrice}, "patch")
	return err
}

func seedCatalog(ctx context.Context, db *sqlx.DB, seed []byte) error {
	pw := security.NewPasswords(1)
	for i, name := range accounts() {
		hash, err := pw.Hash(ctx, credential(seed, name))
		if err != nil {
			return err
		}
		var uid int
		err = db.GetContext(ctx, &uid, `INSERT INTO users (username,email,display_name,password_hash,created_at,updated_at,email_verified_at,agreement_version,agreement_accepted_at)
  VALUES($1,$2,$3,$4,now(),now(),now(),'2026-12-07',now()) RETURNING id`, name, name+"@example.test", "QA02 "+name[5:], hash)
		if err != nil || uid != i+1 {
			return fmt.Errorf("account %d: %v", i+1, err)
		}
	}
	m := usecase.NewManagement(pg.NewManagement(db))
	for i, name := range []string{"А · Иней", "Б · Кромка", "В · Облако"} {
		owner := int64(i + 1)
		b, err := m.CreateBrand(ctx, owner, "QA02 "+name, fmt.Sprintf("qa02-%c", 'a'+i))
		if err != nil || b.ID() != owner {
			return fmt.Errorf("brand %d: %v", owner, err)
		}
		description, logo := "QA02 · Вымышленный бренд", "https://qa02.invalid/logo.svg"
		if _, err = m.ChangeBrand(ctx, owner, b.ID(), usecase.BrandPatch{Description: &description, LogoURL: &logo}, "patch"); err != nil {
			return err
		}
		if _, err = m.ChangeBrand(ctx, owner, b.ID(), usecase.BrandPatch{}, "publish"); err != nil {
			return err
		}
	}
	for i, p := range catalog {
		if err := makeProduct(ctx, m, i, p); err != nil {
			return fmt.Errorf("product %d: %w", i+1, err)
		}
	}
	return nil
}

func makeProduct(ctx context.Context, m *usecase.Management, i int, p product) error {
	owner := int64(1 + i/5)
	item, err := entities.NewProduct(owner, p.name, "QA02 · Тестовый товар", p.price, p.category, []string{"хлопок"}, time.Now().UTC())
	if err != nil {
		return err
	}
	item, err = m.CreateProduct(ctx, owner, *item)
	if err != nil {
		return err
	}
	color, err := m.CreateColor(ctx, owner, item.ID(), "Графит")
	if err != nil {
		return err
	}
	if _, err = m.CreateImage(ctx, owner, item.ID(), color.ID(), fmt.Sprintf("https://qa02.invalid/%02d.jpg", i+1), nil); err != nil {
		return err
	}
	for _, size := range []string{"S", "M", "L"} {
		if _, err = m.CreateVariant(ctx, owner, item.ID(), color.ID(), size, 40, fmt.Sprintf("QA02-%02d-%s", i+1, size)); err != nil {
			return err
		}
	}
	_, err = m.ChangeProduct(ctx, owner, item.ID(), usecase.ProductPatch{}, "publish")
	return err
}
