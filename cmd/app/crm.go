package main

import (
	"log"
	"os"
	"strconv"
	"strings"

	"github.com/jmoiron/sqlx"

	"srez/internal/config"
	"srez/internal/integration"
	"srez/internal/integration/moysklad"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

func buildCRM(db *sqlx.DB, auth config.Auth) *usecase.CRM {
	if os.Getenv("SREZ_CRM_ENABLED") != "true" {
		return nil
	}
	wishlistKey, _ := config.LoadWishlistKey()
	keys, err := integration.ParseCredentialKeys(os.Getenv("SREZ_CRM_ACTIVE_KEY_ID"), os.Getenv("SREZ_CRM_KEYS"),
		auth.JWTKey, auth.CSRFKey, wishlistKey)
	brands := crmPilotBrands(os.Getenv("SREZ_CRM_PILOT_BRANDS"))
	if err != nil || len(brands) == 0 {
		log.Print("CRM integration disabled: invalid key or pilot configuration")
		return nil
	}
	registry, err := integration.NewRegistry(moysklad.New())
	if err != nil {
		log.Print("CRM integration disabled: provider unavailable")
		return nil
	}
	service := usecase.NewCRM(postgresql.NewCRM(db), registry, keys, brands)
	service.ConfigureSync(postgresql.NewCRMQueue(db), os.Getenv("SREZ_CRM_WORKER_ENABLED") == "true")
	service.ConfigureImport(postgresql.NewCRMImports(db))
	return service
}

func crmPilotBrands(value string) []int64 {
	if len(value) > 1024 {
		return nil
	}
	var brands []int64
	seen := map[int64]bool{}
	for _, part := range strings.Split(value, ",") {
		id, err := strconv.ParseInt(part, 10, 64)
		if err != nil || id <= 0 || seen[id] {
			return nil
		}
		brands = append(brands, id)
		seen[id] = true
	}
	return brands
}
