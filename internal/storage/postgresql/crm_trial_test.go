package postgresql_test

import (
	"errors"
	"srez/internal/integration/bitrix24"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"testing"
)

func TestPostgresCRMTrial(t *testing.T) {
	f := newCRMFixture(t, crmProvider{}, bitrix24.NewSimulator())
	f.crm.ConfigureBitrix24(f.brands[:])
	q := postgresql.NewCRMQueue(f.db)
	f.crm.ConfigureSync(q, true)
	conn := openSimulatorRoute(t, f, 0)
	target := bitrix24.Trial{Brand: f.brands[0], Connection: conn.ID, Account: conn.Account, Domain: "pilot.bitrix24.invalid", Category: 7, Responsible: 42, Initial: "C7:NEW", Work: "C7:PREPARATION", KeyField: "UF_CRM_SREZ", PaymentField: "UF_CRM_PAYMENT"}
	owner := f.owners[0]
	if _, err := f.crm.RunPortalTrial(f.ctx, f.owners[1], target, 1, q); err == nil {
		t.Fatal("foreign owner")
	}
	if _, err := f.crm.RunPortalTrial(f.ctx, owner, target, 3, q); err == nil {
		t.Fatal("third slot")
	}
	pvmCheck(t, f.crm.CheckPortalTrial(f.ctx, owner, target))
	if count(t, f.db, "crm_bitrix24_trial_slots") != 0 {
		t.Fatal("read created slots")
	}
	old, err := q.ClaimTrial(f.ctx, target, 1)
	pvmCheck(t, err)
	if _, err = q.ClaimTrial(f.ctx, target, 1); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
	changed := target
	changed.Work = "NEW"
	if _, err = q.ClaimTrial(f.ctx, changed, 2); !errors.Is(err, usecase.ErrConflict) {
		t.Fatal(err)
	}
	exec(t, f.db, "UPDATE crm_bitrix24_trial_slots SET lease_until=now()-interval '1 second'")
	for slot := 1; slot <= 2; slot++ {
		r, err := f.crm.RunPortalTrial(f.ctx, owner, target, slot, q)
		pvmCheck(t, err)
		if r.State != "done" || r.DealID != int64(slot) {
			t.Fatal(r)
		}
		if _, err = q.ClaimTrial(f.ctx, target, slot); !errors.Is(err, usecase.ErrConflict) {
			t.Fatal(err)
		}
	}
	if !errors.Is(q.CheckTrialLease(f.ctx, old), usecase.ErrCRMLeaseLost) || count(t, f.db, "crm_order_exports") != 0 || count(t, f.db, "crm_bitrix24_trial_slots") != 2 {
		t.Fatal("isolation")
	}
}
