package main

import (
	"log"
	"os"
	"slices"

	"github.com/jmoiron/sqlx"

	"srez/internal/config"
	"srez/internal/integration"
	"srez/internal/integration/bitrix24"
	"srez/internal/integration/moysklad"
	"srez/internal/knobs"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func crmKeys(auth config.Auth) (*integration.CredentialKeys, error) {
	wishlistKey, _ := config.LoadWishlistKey()
	return integration.ParseCredentialKeys(os.Getenv("SREZ_CRM_ACTIVE_KEY_ID"), os.Getenv("SREZ_CRM_KEYS"),
		auth.JWTKey, auth.CSRFKey, wishlistKey)
}

func buildCRM(db *sqlx.DB, auth config.Auth) *usecase.CRM {
	if os.Getenv("SREZ_CRM_ENABLED") != "true" {
		return nil
	}
	keys, err := crmKeys(auth)
	scope := os.Getenv("SREZ_CRM_PILOT_BRANDS")
	brands := knobs.BrandIDs(scope)
	if err != nil || (scope != "all" && len(brands) == 0) {
		log.Print("CRM integration disabled: invalid key or pilot configuration")
		return nil
	}
	var portal integration.Provider = integration.ReservedProvider(integration.Bitrix24)
	if os.Getenv("SREZ_BITRIX24_SIMULATOR") == "true" {
		portal = bitrix24.NewSimulator()
	}
	registry, err := integration.NewRegistry(moysklad.New(), portal)
	if err != nil {
		log.Print("CRM integration disabled: provider unavailable")
		return nil
	}
	repo := postgresql.NewCRM(db)
	var service *usecase.CRM
	if scope == "all" {
		service = usecase.NewCRMForAllBrands(repo, registry, keys, repo.ConnectedBrandIDs)
	} else {
		service = usecase.NewCRM(repo, registry, keys, brands)
	}
	if os.Getenv("SREZ_BITRIX24_ENABLED") == "true" && os.Getenv("SREZ_BITRIX24_CONNECTIONS_ENABLED") == "true" {
		service.ConfigureBitrix24(knobs.BrandIDs(os.Getenv("SREZ_BITRIX24_PILOT_BRANDS")))
	}
	service.SimulationEnvironment = os.Getenv("SREZ_BITRIX24_EXPORT_ENV")
	service.ConfigureSync(postgresql.NewCRMQueue(db), os.Getenv("SREZ_CRM_WORKER_ENABLED") == "true")
	service.ConfigureImport(postgresql.NewCRMImports(db))
	return service
}

func buildExportQueue(db *sqlx.DB, crm *usecase.CRM) *postgresql.CRMExportQueue {
	env := os.Getenv("SREZ_BITRIX24_EXPORT_ENV")
	if crm == nil || env == "" || os.Getenv("SREZ_BITRIX24_EXPORT_QUEUE_ENABLED") != "true" ||
		os.Getenv("SREZ_BITRIX24_ENABLED") != "true" || os.Getenv("SREZ_BITRIX24_CONNECTIONS_ENABLED") != "true" {
		return nil
	}
	q := &postgresql.CRMExportQueue{DB: db, Environment: env}
	scope := os.Getenv("SREZ_CRM_PILOT_BRANDS")
	pilots := knobs.BrandIDs(scope)
	for _, b := range knobs.BrandIDs(os.Getenv("SREZ_BITRIX24_PILOT_BRANDS")) {
		if scope == "all" || slices.Contains(pilots, b) {
			q.Brands = append(q.Brands, b)
		}
	}
	if len(q.Brands) == 0 {
		return nil
	}
	return q
}
