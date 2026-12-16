package postgresql_test

import (
	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
	"testing"
)

func TestPostgresCRMBitrix24(t *testing.T) {
	f := newCRMFixture(t, crmProvider{}, bitrix24.NewSimulator())
	b, u, ctx := f.brands[0], f.owners[0], f.ctx
	f.crm.ConfigureBitrix24([]int64{b})
	f.crm.ConfigureSync(postgresql.NewCRMQueue(f.db), true)
	f.create(t, 0)
	const base = "https://pilot.bitrix24.invalid/rest/1/srez_mock_valid_"
	secret := integration.Secret(base + "1/")
	if _, err := f.crm.Discovery(ctx, f.owners[1], b, 0, integration.Bitrix24, secret); err == nil {
		t.Fatal("foreign owner")
	}
	opts, err := f.crm.Discovery(ctx, u, b, 0, integration.Bitrix24, secret)
	if err != nil || len(opts.Funnels) != 2 {
		t.Fatal(opts, err)
	}
	if count(t, f.db, "crm_discovery_limits") != 0 {
		t.Fatal("portal used MoySklad quota")
	}
	id := int64(7)
	settings := usecase.CRMSettings{Portal: &integration.PortalSettings{Category: &id, Stage: "C7:NEW", KeyField: "UF_CRM_SREZ", Responsible: 42}}
	c, err := f.crm.Create(ctx, u, b, integration.Bitrix24, settings, secret)
	if err != nil || c.Settings.Portal == nil || c.Settings.Portal.Responsible != 42 {
		t.Fatal(c, err)
	}
	reset := func() { exec(t, f.db, "UPDATE crm_portal_verification_limits SET available_at=now()") }
	reset()
	if _, err = f.crm.ReplaceCredentials(ctx, u, b, c.ID, integration.Secret(base+"2/")); err != nil {
		t.Fatal(err)
	}
	if _, err = f.crm.Disconnect(ctx, u, b, c.ID, false); err != nil {
		t.Fatal(err)
	}
	reset()
	active, err := f.crm.Resume(ctx, u, b, c.ID)
	if err != nil || active.State != "active" || active.Account != c.Account {
		t.Fatal(active, err)
	}
	if _, err = f.crm.Disconnect(ctx, u, b, c.ID, true); err != nil {
		t.Fatal(err)
	}
	if count(t, f.db, "crm_credentials") != 1 || count(t, f.db, "crm_jobs") != 0 {
		t.Fatal("unexpected credential or job")
	}
}
