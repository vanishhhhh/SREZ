package postgresql_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lib/pq"
	"srez/internal/entities"
	"srez/internal/payments"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func commerceFixture(t *testing.T, f pvmFixture) (*usecase.Orders, *usecase.Shopping) {
	t.Helper()
	var name string
	pvmCheck(t, f.db.Get(&name, "SELECT current_database()"))
	if name != "srez_payments_sandbox" {
		t.Skip("requires disposable srez_payments_sandbox")
	}
	repo := postgresql.NewSandboxOrders(f.db)
	repo.EnablePromoSandbox()
	orders := usecase.NewOrders(repo)
	orders.ConfigureCommerce([]byte("isolated-commerce-test-purpose-key"))
	return orders, usecase.NewShopping(postgresql.NewShopping(f.db))
}

func commerceCampaign(t *testing.T, f pvmFixture, code string, amount int64, limit *int64, first bool) usecase.PromoView {
	t.Helper()
	ctx := t.Context()
	input := pgPromoInput(code)
	input.Terms.Value, input.Terms.TotalLimit, input.Terms.BuyerLimit, input.Terms.FirstPurchaseOnly = amount, limit, limit, first
	campaign, err := f.m.CreatePromocode(ctx, f.owner, f.brand, "commerce-key-"+code, input)
	pvmCheck(t, err)
	active, err := f.m.SetPromocodeActivation(ctx, f.owner, f.brand, campaign.Campaign.ID, campaign.ETag(), true)
	pvmCheck(t, err)
	return active
}
func commerceBuyer(t *testing.T, f pvmFixture, name string) int64 {
	t.Helper()
	return managedUser(t, usecase.NewUsers(postgresql.NewUsers(f.db)), name)
}
func pickCommerce(t *testing.T, orders *usecase.Orders, cart *usecase.Shopping, buyer, variant int64, code string) *usecase.Quote {
	t.Helper()
	_, err := cart.ChangeCart(t.Context(), buyer, variant, 1, true)
	pvmCheck(t, err)
	q, err := orders.ChoosePromotion(t.Context(), buyer, fmt.Sprint(buyer), code, 0, 0)
	pvmCheck(t, err)
	return q
}
func redemptionState(t *testing.T, f pvmFixture, id int64, want string) {
	t.Helper()
	var actual string
	pvmCheck(t, f.db.Get(&actual, "SELECT state FROM order_promocode_redemptions WHERE order_id=$1", id))
	if actual != want {
		t.Fatalf("redemption %s, expected %s", actual, want)
	}
}

func TestPostgresPromocodeCommerceSettlement(t *testing.T) {
	f := newPVMFixture(t, true)
	orders, cart := commerceFixture(t, f)
	ctx := t.Context()
	promo := commerceCampaign(t, f, "CAPTURE-V2", 9900, nil, true)
	buyer := commerceBuyer(t, f, "promo_capture_buyer")
	q := pickCommerce(t, orders, cart, buyer, f.variant, promo.Campaign.Code)
	if q.Cart.TotalKopecks-q.Discount != 100 || q.Block != "" {
		t.Fatal("minimum sandbox amount", q)
	}
	key := "capture-commerce-request-01"
	order, err := orders.CheckoutWithQuote(ctx, buyer, nil, q.Token, key)
	pvmCheck(t, err)
	if order.TotalKopecks() != 100 || order.DiscountKopecks() != 9900 {
		t.Fatal("incorrect financial snapshot", order.State())
	}
	redemptionState(t, f, order.ID(), "held")
	view, err := f.m.Promocode(ctx, f.owner, f.brand, promo.Campaign.ID)
	pvmCheck(t, err)
	if view.Campaign.TermsLockedAt == nil || view.Campaign.Revision != promo.Campaign.Revision+1 {
		t.Fatal("terms did not lock with first hold", view)
	}
	expiredToken := strings.Replace(q.Token, strings.Split(q.Token, ".")[0], "1", 1)
	if _, err = orders.CheckoutWithQuote(ctx, buyer, nil, expiredToken, key); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal("different idempotent request accepted", err)
	}
	replay, err := orders.CheckoutWithQuote(ctx, buyer, nil, q.Token, key)
	pvmCheck(t, err)
	if replay.ID() != order.ID() {
		t.Fatal("replay returned different order")
	}
	mode := postgresql.NewSandboxOrders(f.db)
	mode.EnablePromoSandbox()
	expiredOrders := usecase.NewOrders(expiredCommerceClock{mode})
	expiredOrders.ConfigureCommerce([]byte("isolated-commerce-test-purpose-key"))
	same, err := expiredOrders.CheckoutWithQuote(ctx, buyer, nil, q.Token, key)
	pvmCheck(t, err)
	if same.ID() != order.ID() {
		t.Fatal("expired quote lost committed order")
	}

	payment := postgresql.NewPayments(f.db)
	a, err := payment.Begin(ctx, buyer, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	if a.Amount != 100 {
		t.Fatal("provider amount differs from payable")
	}
	pvmCheck(t, payment.Apply(ctx, a, payments.ProviderPayment{ID: "promo-cancelled", Status: "canceled", Amount: a.Amount}))
	redemptionState(t, f, order.ID(), "held")
	a, err = payment.Begin(ctx, buyer, order.ID(), strings.Repeat("b", 32), "return")
	pvmCheck(t, err)
	pvmCheck(t, payment.Apply(ctx, a, payments.ProviderPayment{ID: "promo-captured", Status: "succeeded", Amount: a.Amount, CapturedAt: a.Created}))
	redemptionState(t, f, order.ID(), "consumed")
	checkAnalytics := func() {
		period, e := usecase.ParseDashboardRange("", "", time.Now())
		pvmCheck(t, e)
		stats, e := f.m.PromoStats(ctx, f.owner, f.brand, promo.Campaign.ID, period)
		pvmCheck(t, e)
		if stats.Held != 0 || stats.Confirmed != 1 || stats.Buyers != 1 || stats.Discount != "9900" || stats.Remaining != nil {
			t.Fatal(stats)
		}
		view, e := f.m.Dashboard(ctx, f.owner, f.brand, period)
		pvmCheck(t, e)
		if view.Finance.Commercial != nil || view.Finance.Demo.NetKopecks != "100" || view.Finance.Demo.DiscountKopecks != "9900" {
			t.Fatal(view.Finance)
		}

		previous, e := usecase.ParseDashboardRange("2000-01-01", "2000-01-02", time.Now())
		pvmCheck(t, e)
		outside, e := f.m.PromoStats(ctx, f.owner, f.brand, promo.Campaign.ID, previous)
		pvmCheck(t, e)
		if outside.Confirmed != 0 || outside.Discount != "0" || outside.Buyers != 0 {
			t.Fatal(outside)
		}
	}
	checkAnalytics()
	for _, statement := range []string{
		"UPDATE orders SET total_kopecks=101 WHERE id=$1",
		"UPDATE order_items SET discount_kopecks=9901 WHERE order_id=$1",
		"UPDATE order_promocode_redemptions SET state='released',settlement_reason='order_cancelled' WHERE order_id=$1",
	} {
		if _, err := f.db.ExecContext(ctx, statement, order.ID()); err == nil {
			t.Fatal("historical state was mutable", statement)
		}
	}
	list, _, err := f.m.BrandOrders(ctx, f.owner, f.brand, usecase.BrandOrderQuery{Limit: 10})
	pvmCheck(t, err)
	if len(list) != 1 || list[0].Total != 100 || list[0].Discount != 9900 || list[0].PromoCode != "CAPTURE-V2" {
		t.Fatal("brand monetary reader mismatch", list)
	}
	refund, err := payment.BeginRefund(ctx, order.ID(), "partial-refund", 40)
	pvmCheck(t, err)
	if refund.Amount != 40 {
		t.Fatal("partial refund amount", refund)
	}
	pvmCheck(t, payment.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "promo-refund-40", PaymentID: "promo-captured", Amount: 40, Status: "succeeded"}))
	refund, err = payment.BeginRefund(ctx, order.ID(), "final-refund", 0)
	pvmCheck(t, err)
	if refund.Amount != 60 {
		t.Fatal("refund exceeded net payment", refund)
	}
	pvmCheck(t, payment.ApplyRefund(ctx, refund, payments.ProviderRefund{ID: "promo-refund-60", PaymentID: "promo-captured", Amount: 60, Status: "succeeded"}))
	redemptionState(t, f, order.ID(), "consumed")
	checkAnalytics()
}

func TestPostgresPromocodeCommerceQuotaRollbackAndLate(t *testing.T) {
	f := newPVMFixture(t, true)
	orders, cart := commerceFixture(t, f)
	ctx := t.Context()
	one := int64(1)
	promo := commerceCampaign(t, f, "QUOTA-V2", 500, &one, false)
	exec(t, f.db, "UPDATE product_variants SET stock=4 WHERE id=$1", f.variant)
	buyers := []int64{commerceBuyer(t, f, "promo_quota_first"), commerceBuyer(t, f, "promo_quota_second")}
	quotes := []*usecase.Quote{pickCommerce(t, orders, cart, buyers[0], f.variant, promo.Campaign.Code), pickCommerce(t, orders, cart, buyers[1], f.variant, promo.Campaign.Code)}
	// Deliberately fail the last insert and verify the preceding order, stock
	// reservation, campaign lock, redemption and cart cleanup all roll back.
	exec(t, f.db, `ALTER TABLE promocode_checkout_requests ADD CHECK (request_key <> 'rollback-commerce-request')`)
	if _, err := orders.CheckoutWithQuote(ctx, buyers[0], nil, quotes[0].Token, "rollback-commerce-request"); err == nil {
		t.Fatal("fixture failure did not roll back")
	}
	if count(t, f.db, "orders") != 0 || count(t, f.db, "order_promocode_redemptions") != 0 || count(t, f.db, "cart_promocodes") != 2 || count(t, f.db, "cart_items") != 2 {
		t.Fatal("partial checkout survived rollback")
	}
	var stock int64
	pvmCheck(t, f.db.Get(&stock, "SELECT stock FROM product_variants WHERE id=$1", f.variant))
	if stock != 4 {
		t.Fatal("stock did not roll back", stock)
	}

	type result struct {
		order *entities.Order
		err   error
	}
	results := make([]result, 2)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := range buyers {
		wg.Go(func() {
			<-start
			results[i].order, results[i].err = orders.CheckoutWithQuote(ctx, buyers[i], nil, quotes[i].Token, fmt.Sprintf("quota-commerce-request-%d", i))
		})
	}
	close(start)
	wg.Wait()
	winner := -1
	for i, r := range results {
		if r.err == nil {
			if winner != -1 {
				t.Fatal("two buyers spent the final slot")
			}
			winner = i
		} else {
			var changed *usecase.QuoteChanged
			if !errors.As(r.err, &changed) || changed.Quote.Promotions[0].Reason != "limit_reached" {
				t.Fatal("unexpected quota loser", r.err)
			}
		}
	}
	if winner < 0 {
		t.Fatal("quota race had no winner")
	}
	order := results[winner].order
	payment := postgresql.NewPayments(f.db)
	a, err := payment.Begin(ctx, buyers[winner], order.ID(), strings.Repeat("c", 32), "return")
	pvmCheck(t, err)
	_, err = orders.Cancel(ctx, buyers[winner], order.ID())
	pvmCheck(t, err)
	redemptionState(t, f, order.ID(), "released")
	event := payments.ProviderPayment{ID: "promo-late", Status: "succeeded", Amount: a.Amount, CapturedAt: a.Created}
	pvmCheck(t, payment.Apply(ctx, a, event))
	pvmCheck(t, payment.Apply(ctx, a, event))
	redemptionState(t, f, order.ID(), "released")
	if count(t, f.db, "payment_refunds") != 1 {
		t.Fatal("late compensation was duplicated")
	}
	loser := buyers[1-winner]
	q, err := orders.QuoteCart(ctx, loser)
	pvmCheck(t, err)
	second, err := orders.CheckoutWithQuote(ctx, loser, nil, q.Token, "quota-after-release-request")
	pvmCheck(t, err)
	redemptionState(t, f, second.ID(), "held")
	// Move only the sandbox fixture deadline back and expire through the real worker path.
	exec(t, f.db, "UPDATE orders SET created_at=created_at-interval '16 minutes',cancel_before=cancel_before-interval '16 minutes' WHERE id=$1", second.ID())
	_, err = orders.Expire(ctx, time.Now().UTC(), 10)
	pvmCheck(t, err)
	redemptionState(t, f, second.ID(), "released")
}

func TestPostgresPromocodeCommerceFirstOnlyAndStale(t *testing.T) {
	f := newPVMFixture(t, true)
	orders, cart := commerceFixture(t, f)
	ctx := t.Context()
	promo := commerceCampaign(t, f, "FIRST-V2", 500, nil, true)
	exec(t, f.db, "UPDATE product_variants SET stock=6 WHERE id=$1", f.variant)
	buyer := commerceBuyer(t, f, "promo_first_only")
	_, err := cart.ChangeCart(ctx, buyer, f.variant, 1, true)
	pvmCheck(t, err)
	ordinary, err := orders.Checkout(ctx, buyer)
	pvmCheck(t, err)
	_, err = cart.ChangeCart(ctx, buyer, f.variant, 1, true)
	pvmCheck(t, err)
	if _, err = orders.ChoosePromotion(ctx, buyer, "test", promo.Campaign.Code, 0, 0); !errors.Is(err, usecase.ErrPromoUnavailable) {
		t.Fatal("existing ordinary order did not block first-only", err)
	}
	_, err = orders.Cancel(ctx, buyer, ordinary.ID())
	pvmCheck(t, err)
	q, err := orders.ChoosePromotion(ctx, buyer, "test", promo.Campaign.Code, 0, 0)
	pvmCheck(t, err)
	exec(t, f.db, "UPDATE products SET price_kopecks=12000 WHERE id=$1", f.product)
	_, err = orders.CheckoutWithQuote(ctx, buyer, nil, q.Token, "first-only-stale-price")
	var stale *usecase.QuoteChanged
	if !errors.As(err, &stale) || stale.Quote.Cart.TotalKopecks != 12000 {
		t.Fatal("price change did not invalidate quote", err)
	}
	promo, err = f.m.SetPromocodeActivation(ctx, f.owner, f.brand, promo.Campaign.ID, promo.ETag(), false)
	pvmCheck(t, err)
	_, err = orders.CheckoutWithQuote(ctx, buyer, nil, stale.Quote.Token, "first-only-stale-campaign")
	if !errors.As(err, &stale) || stale.Quote.Promotions[0].Reason != "inactive" {
		t.Fatal("disabled campaign accepted", err)
	}
	_, err = f.m.SetPromocodeActivation(ctx, f.owner, f.brand, promo.Campaign.ID, promo.ETag(), true)
	pvmCheck(t, err)
	q, err = orders.QuoteCart(ctx, buyer)
	pvmCheck(t, err)
	first, err := orders.CheckoutWithQuote(ctx, buyer, nil, q.Token, "first-only-request-accepted")
	pvmCheck(t, err)
	_, err = cart.ChangeCart(ctx, buyer, f.variant, 1, true)
	pvmCheck(t, err)
	if _, err = orders.Checkout(ctx, buyer); !errors.Is(err, usecase.ErrFirstPurchasePending) {
		t.Fatal("legacy checkout bypassed pending first-only", err)
	}
	_, err = orders.Cancel(ctx, buyer, first.ID())
	pvmCheck(t, err)
	_, err = orders.Checkout(ctx, buyer)
	pvmCheck(t, err)
}

func TestPostgresPromocodeCommerceUpgradeFrom039(t *testing.T) {
	db := testDB(t)
	applyMigrationPrefix(t, db, "042_promocode_commerce.sql")
	f := seedPVMFixture(t, db, true)
	var id int64
	pvmCheck(t, db.Get(&id, `INSERT INTO orders(user_id,status,total_kopecks,created_at,cancel_before)
 VALUES($1,'unpaid',10000,now(),now()+interval '15 minutes') RETURNING id`, f.owner))
	exec(t, db, `INSERT INTO brand_orders(order_id,brand_id,created_at) VALUES($1,$2,now())`, id, f.brand)
	exec(t, db, `INSERT INTO order_items(order_id,product_variant_id,product_id,brand_id,product_name,color,size,quantity,unit_price_kopecks,subtotal_kopecks)
 VALUES($1,$2,$3,$4,'Product','Black','One Size',1,10000,10000)`, id, f.variant, f.product, f.brand)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	order, err := postgresql.NewOrders(db).FindOrder(context.Background(), f.owner, id)
	pvmCheck(t, err)
	if order.DiscountKopecks() != 0 || order.TotalKopecks() != 10000 {
		t.Fatal("old order changed")
	}
}

func TestPostgresPromocodeCommerceDeactivationWait(t *testing.T) {
	f := newPVMFixture(t, true)
	orders, cart := commerceFixture(t, f)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	promo := commerceCampaign(t, f, "RACE-DISABLE", 500, nil, false)
	q := pickCommerce(t, orders, cart, f.owner, f.variant, promo.Campaign.Code)
	tx, err := f.db.BeginTxx(ctx, nil)
	pvmCheck(t, err)
	defer tx.Rollback()
	var pid, brand int64
	pvmCheck(t, tx.GetContext(ctx, &pid, "SELECT pg_backend_pid()"))
	pvmCheck(t, tx.GetContext(ctx, &brand, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
	done := make(chan error, 1)
	go func() {
		_, err := orders.CheckoutWithQuote(ctx, f.owner, nil, q.Token, "waiting-for-deactivation")
		done <- err
	}()
	ticker := time.NewTicker(5 * time.Millisecond)
	defer ticker.Stop()
	for {
		var blocked bool
		pvmCheck(t, f.db.GetContext(ctx, &blocked, `SELECT EXISTS (
		 SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)))`, pid))
		if blocked {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("checkout finished before the brand lock released: %v", err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-ticker.C:
		}
	}
	_, err = tx.ExecContext(ctx, `UPDATE promocodes SET enabled=false,revision=revision+1,updated_at=clock_timestamp()
	  WHERE id=$1 AND brand_id=$2`, promo.Campaign.ID, f.brand)
	pvmCheck(t, err)
	pvmCheck(t, tx.Commit())
	var changed *usecase.QuoteChanged
	if err := <-done; !errors.As(err, &changed) || changed.Quote.Promotions[0].Reason != "inactive" {
		t.Fatal("waiting checkout accepted deactivated campaign", err)
	}
	if count(t, f.db, "orders") != 0 || count(t, f.db, "order_promocode_redemptions") != 0 {
		t.Fatal("deactivated campaign created a hold")
	}
}

func TestPostgresPromocodeCommercePersonalLimitAndMissingHold(t *testing.T) {
	f := newPVMFixture(t, true)
	orders, cart := commerceFixture(t, f)
	ctx := t.Context()
	promo := commerceCampaign(t, f, "PERSONAL-LIMIT", 500, nil, false)
	terms := promo.Campaign.Terms
	five, one := int64(5), int64(1)
	terms.TotalLimit, terms.BuyerLimit = &five, &one
	promo, err := f.m.EditPromocode(ctx, f.owner, f.brand, promo.Campaign.ID, promo.ETag(), usecase.PromoPatch{Terms: &terms})
	pvmCheck(t, err)
	exec(t, f.db, "UPDATE product_variants SET stock=3 WHERE id=$1", f.variant)
	q := pickCommerce(t, orders, cart, f.owner, f.variant, promo.Campaign.Code)
	type result struct {
		order *entities.Order
		err   error
	}
	concurrent := make(chan result, 2)
	start := make(chan struct{})
	for i := range 2 {
		go func() {
			<-start
			order, err := orders.CheckoutWithQuote(ctx, f.owner, nil, q.Token, fmt.Sprintf("personal-limit-request-%d", i))
			concurrent <- result{order, err}
		}()
	}
	close(start)
	var order *entities.Order
	for range 2 {
		out := <-concurrent
		if out.err == nil {
			if order != nil {
				t.Fatal("two concurrent requests spent the final personal slot")
			}
			order = out.order
		} else {
			var changed *usecase.QuoteChanged
			if !errors.As(out.err, &changed) {
				t.Fatal(out.err)
			}
		}
	}
	if order == nil {
		t.Fatal("no checkout won the personal slot")
	}
	_, err = cart.ChangeCart(ctx, f.owner, f.variant, 1, true)
	pvmCheck(t, err)
	_, err = orders.ChoosePromotion(ctx, f.owner, "personal", promo.Campaign.Code, 0, 0)
	if !errors.Is(err, usecase.ErrPromoUnavailable) {
		t.Fatal("buyer exceeded personal limit", err)
	}
	other := commerceBuyer(t, f, "promo_personal_other")
	pickCommerce(t, orders, cart, other, f.variant, promo.Campaign.Code)

	payment := postgresql.NewPayments(f.db)
	attempt, err := payment.Begin(ctx, f.owner, order.ID(), strings.Repeat("e", 32), "return")
	pvmCheck(t, err)
	// A privileged fixture introduces corruption that a normal writer cannot commit.
	exec(t, f.db, "ALTER TABLE order_promocode_redemptions DISABLE TRIGGER promo_redemption_transition")
	exec(t, f.db, "DELETE FROM order_promocode_redemptions WHERE order_id=$1", order.ID())
	event := payments.ProviderPayment{ID: "promo-damaged", Status: "succeeded", Amount: attempt.Amount, CapturedAt: attempt.Created}
	pvmCheck(t, payment.Apply(ctx, attempt, event))
	pvmCheck(t, payment.Apply(ctx, attempt, event))
	current, err := payment.Current(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	final, err := orders.Get(ctx, f.owner, order.ID())
	pvmCheck(t, err)
	if current.Status != "late_succeeded" || final.Status() != "unpaid" || count(t, f.db, "payment_refunds") != 1 {
		t.Fatal("missing hold reached paid or lost compensation", current.Status, final.Status())
	}
}

func TestPostgresPromocodeCommerceFirstOnlyConcurrentLegacy(t *testing.T) {
	for _, firstWins := range []bool{false, true} {
		t.Run(fmt.Sprintf("first_only_wins_%t", firstWins), func(t *testing.T) {
			f := newPVMFixture(t, true)
			orders, cart := commerceFixture(t, f)
			ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
			defer cancel()
			exec(t, f.db, "UPDATE product_variants SET stock=3 WHERE id=$1", f.variant)
			promo := commerceCampaign(t, f, "FIRST-ADVISORY", 100, nil, true)
			_, err := cart.ChangeCart(ctx, f.owner, f.variant, 1, true)
			pvmCheck(t, err)
			var q *usecase.Quote
			if firstWins {
				q, err = orders.ChoosePromotion(ctx, f.owner, "first-race", promo.Campaign.Code, 0, 0)
				pvmCheck(t, err)
			}
			barrier, err := f.db.BeginTxx(ctx, nil)
			pvmCheck(t, err)
			defer barrier.Rollback()
			var locked int64
			pvmCheck(t, barrier.GetContext(ctx, &locked, "SELECT id FROM brands WHERE id=$1 FOR UPDATE", f.brand))
			waitFor := func(query string) {
				t.Helper()
				ticker := time.NewTicker(5 * time.Millisecond)
				defer ticker.Stop()
				for {
					var waiting bool
					pvmCheck(t, f.db.GetContext(ctx, &waiting, `SELECT EXISTS(SELECT 1 FROM pg_stat_activity
					  WHERE wait_event_type='Lock' AND strpos(query,$1)>0)`, query))
					if waiting {
						return
					}
					select {
					case <-ticker.C:
					case <-ctx.Done():
						t.Fatal(ctx.Err())
					}
				}
			}
			winner, contender := make(chan error, 1), make(chan error, 1)
			go func() {
				if firstWins {
					_, err := orders.CheckoutWithQuote(ctx, f.owner, nil, q.Token, "concurrent-first-only-winner")
					winner <- err
				} else {
					_, err := orders.Checkout(ctx, f.owner)
					winner <- err
				}
			}()
			waitFor("SELECT id FROM brands WHERE id=ANY")
			go func() {
				// Refill the shared cart when its previous checkout commits.
				// This must wait for the same buyer advisory lock.
				_, err := cart.ChangeCart(ctx, f.owner, f.variant, 1, true)
				if err != nil {
					contender <- err
					return
				}
				if firstWins {
					_, err = orders.Checkout(ctx, f.owner)
				} else {
					_, err = orders.ChoosePromotion(ctx, f.owner, "first-race", promo.Campaign.Code, 0, 0)
				}
				contender <- err
			}()
			waitFor("pg_advisory_xact_lock")
			pvmCheck(t, barrier.Commit())
			pvmCheck(t, <-winner)
			expected := usecase.ErrPromoUnavailable
			if firstWins {
				expected = usecase.ErrFirstPurchasePending
			}
			if err := <-contender; !errors.Is(err, expected) {
				t.Fatalf("contender got %v, want %v", err, expected)
			}
			if count(t, f.db, "orders") != 1 {
				t.Fatal("a second order bypassed first-purchase serialization")
			}
		})
	}
}

// Simulate passing the quote deadline without waiting on wall-clock time.
// Replay must resolve before this transaction's quote clock is consulted.
type expiredCommerceClock struct{ *postgresql.Orders }
type expiredCommerceTx struct{ usecase.CommerceTx }

func (s expiredCommerceClock) WithinCheckout(ctx context.Context, buyer int64, fn func(usecase.CheckoutTx) error) error {
	return s.Orders.WithinCheckout(ctx, buyer, func(tx usecase.CheckoutTx) error {
		return fn(expiredCommerceTx{tx.(usecase.CommerceTx)})
	})
}

func (t expiredCommerceTx) PromoClock(ctx context.Context) (time.Time, error) {
	now, err := t.CommerceTx.PromoClock(ctx)
	return now.Add(time.Hour), err
}

func TestDemoPromoCheckoutAfterUpgrade(t *testing.T) {
	db := testDB(t)
	var name string
	pvmCheck(t, db.Get(&name, "SELECT current_database()"))
	if name != "srez" {
		t.Skip("requires disposable srez database")
	}
	applyMigrationPrefix(t, db, "053_demo_promocode_checkout.sql")
	f := seedPVMFixture(t, db, true)
	ctx := t.Context()
	repo := postgresql.NewSandboxOrders(f.db)
	orders := usecase.NewOrders(repo)
	orders.ConfigureCommerce([]byte("isolated-commerce-test-purpose-key"))
	cart := usecase.NewShopping(postgresql.NewShopping(f.db))
	promo := commerceCampaign(t, f, "DEMO-V2", 9900, nil, true)
	buyer := commerceBuyer(t, f, "promo_demo_buyer")
	_, err := cart.ChangeCart(ctx, buyer, f.variant, 1, true)
	pvmCheck(t, err)
	migrate(t, db)
	migrate(t, db)
	assertCurrentMigrationJournal(t, db)
	disabled := func() {
		if _, err := orders.ChoosePromotion(ctx, buyer, "demo", promo.Campaign.Code, 0, 0); !errors.Is(err, usecase.ErrPromoCheckoutDisabled) {
			t.Fatalf("expected disabled checkout, got %v", err)
		}
	}
	repo.EnablePromoSandbox()
	disabled()
	// Even a sandbox-marked order must be rejected on a non-demo srez database.
	_, err = db.ExecContext(ctx, `INSERT INTO orders
		(user_id,status,total_kopecks,created_at,cancel_before,payment_sandbox,promo_discount_kopecks)
		VALUES ($1,'unpaid',100,now(),now()+interval '15 minutes',true,9900)`, buyer)
	var pg *pq.Error
	if !errors.As(err, &pg) || pg.Code != "23514" || pg.Message != "discounted checkout requires test payments" {
		t.Fatalf("expected promo order guard to reject discount, got %v", err)
	}
	exec(t, f.db, "UPDATE deployment_mode SET demo=true WHERE singleton")
	repo = postgresql.NewSandboxOrders(f.db)
	orders = usecase.NewOrders(repo)
	orders.ConfigureCommerce([]byte("isolated-commerce-test-purpose-key"))
	disabled()
	repo.EnablePromoSandbox()
	q, err := orders.ChoosePromotion(ctx, buyer, "demo", promo.Campaign.Code, 0, 0)
	pvmCheck(t, err)
	order, err := orders.CheckoutWithQuote(ctx, buyer, nil, q.Token, "demo-commerce-request-01")
	pvmCheck(t, err)
	var testOnly bool
	pvmCheck(t, f.db.Get(&testOnly, "SELECT is_demo AND payment_sandbox FROM orders WHERE id=$1", order.ID()))
	a, err := postgresql.NewPayments(f.db).Begin(ctx, buyer, order.ID(), strings.Repeat("a", 32), "return")
	pvmCheck(t, err)
	if !testOnly || a.Amount != 100 || order.DiscountKopecks() != 9900 {
		t.Fatal("incorrect demo payment", a.Amount, testOnly)
	}
}
