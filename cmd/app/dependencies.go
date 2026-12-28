package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"srez/internal/address"
	"srez/internal/config"
	"srez/internal/entities"
	"srez/internal/handler"
	"srez/internal/mailer"
	"srez/internal/payments"
	"srez/internal/security"
	"srez/internal/storage/postgresql"
	"srez/internal/usecase"
)

type application struct {
	discovery   *postgresql.Discovery
	drops       *usecase.Drops
	handler     *handler.Handler
	orders      *usecase.Orders
	media       *usecase.Media
	payments    *payments.Service
	exports     *postgresql.CRMExportQueue
	crm         *usecase.CRM
	fileImports *postgresql.CRMImports
}

func buildApplication(db *sqlx.DB, authCfg config.Auth, mailCfg config.Mail, tokens *security.Tokens, analyticsEnabled bool) (application, error) {
	productRepo, err := openProductRepository(db)
	if err != nil {
		return application{}, err
	}
	brandsRepo := postgresql.NewBrands(db)
	users := usecase.NewUsers(postgresql.NewUsers(db))
	brands := usecase.NewBrands(brandsRepo)
	products := usecase.NewProducts(productRepo, brandsRepo)
	h := handler.New(users, brands, products)

	management, err := buildManagement(db)
	if err != nil {
		return application{}, err
	}
	wishlists, err := buildWishlists(db)
	if err != nil {
		return application{}, err
	}
	media, err := buildMedia(db, management)
	if err != nil {
		return application{}, err
	}
	paymentService, operator, err := buildPayments(db, authCfg)
	if err != nil {
		return application{}, err
	}
	orderRepo := postgresql.NewOrders(db)
	demo, err := demoEnabled()
	if err != nil {
		return application{}, err
	}
	if (paymentService != nil && paymentService.CreationEnabled()) || demo {
		orderRepo = postgresql.NewSandboxOrders(db)
	}
	if os.Getenv("SREZ_PROMOCODE_SANDBOX_CHECKOUT") == "true" && paymentService != nil && paymentService.CreationEnabled() {
		orderRepo.EnablePromoSandbox()
	}
	orders := usecase.NewOrders(orderRepo)
	orders.ConfigureCommerce(authCfg.CSRFKey)
	switch os.Getenv("SREZ_CHECKOUT_DELIVERY_MODE") {
	case "", "compatibility":
	case "strict":
		orders.RequireDelivery()
	default:
		return application{}, fmt.Errorf("SREZ_CHECKOUT_DELIVERY_MODE must be compatibility or strict")
	}
	if os.Getenv("SREZ_ADDRESS_SUGGESTIONS_ENABLED") == "true" {
		if token := strings.TrimSpace(os.Getenv("SREZ_DADATA_API_KEY")); token != "" {
			h.SetAddressSuggestions(usecase.NewAddressSuggestions(address.NewDaData(token), postgresql.NewAddressBudget(db), authCfg.CSRFKey))
		}
	}
	h.SetQR(brandsRepo, authCfg)
	h.SetFollowing(brandsRepo)
	h.SetManagement(management)
	drops := usecase.NewDrops(management, postgresql.NewManagement(db))
	h.SetDrops(drops)
	crm := buildCRM(db, authCfg)
	h.SetCRM(crm)
	var fileImports *postgresql.CRMImports
	if os.Getenv("SREZ_PRODUCT_FILE_IMPORT_ENABLED") == "true" {
		fileImports = postgresql.NewCRMImports(db)
		h.SetFileImports(fileImports)
	}
	discovery := postgresql.NewDiscovery(db, authCfg.LocalHTTP || demo || paymentService != nil || os.Getenv("SREZ_BITRIX24_SIMULATOR") == "true")
	// Retention runs even when neither producer is wired.
	shopping := postgresql.NewShopping(db)
	if analyticsEnabled {
		h.SetDiscovery(discovery)
		shopping = shopping.WithDiscovery(discovery)
	}
	h.SetShopping(usecase.NewShopping(shopping))
	h.SetOrders(orders)
	h.SetReviews(usecase.NewReviews(postgresql.NewReviews(db)))
	h.SetPayments(paymentService, operator)
	h.SetWishlists(wishlists)
	h.SetMedia(media)
	if err := h.EnableAuth(buildAuth(db, authCfg, mailCfg, tokens), tokens, authCfg); err != nil {
		return application{}, fmt.Errorf("invalid trusted proxies")
	}
	return application{discovery: discovery, drops: drops, handler: h, orders: orders, media: media, payments: paymentService, crm: crm, exports: buildExportQueue(db, crm), fileImports: fileImports}, nil
}

func buildManagement(db *sqlx.DB) (*usecase.Management, error) {
	management := usecase.NewManagement(postgresql.NewManagement(db))
	if os.Getenv("SREZ_BRAND_PAGE_CUSTOM_SECTION_WRITES") == "true" {
		management.EnableCustomSectionWrites()
	}
	if value := os.Getenv("SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE"); value != "" {
		version, err := strconv.Atoi(value)
		if err != nil || management.LimitBrandPageWrites(version) != nil {
			return nil, fmt.Errorf("SREZ_BRAND_PAGE_SCHEMA_MAX_WRITE must be between 1 and 5")
		}
		if version == entities.BrandPageGlobalStyleVersion {
			origin := os.Getenv("SREZ_PUBLIC_ORIGIN")
			localHTTP := os.Getenv("SREZ_AUTH_LOCAL_HTTP")
			volta := origin == "https://srez.store" && localHTTP == "false"
			qa := origin == "http://localhost:5175" && localHTTP == "true" &&
				os.Getenv("SREZ_BRAND_PAGE_V5_ISOLATED_QA") == "true"
			if !volta && !qa {
				return nil, fmt.Errorf("brand page V5 writes require Volta HTTPS or isolated local QA")
			}
		}
	}
	if os.Getenv("SREZ_BRAND_PAGE_VIDEO_WRITES") == "true" {
		management.EnableVideoWrites()
	}
	if os.Getenv("SREZ_BRAND_PAGE_LOOK_WRITES") == "true" {
		management.EnableLookWrites()
	}
	switch os.Getenv("SREZ_BRAND_PAGE_COLLECTION_WRITES") {
	case "", "false":
	case "true":
		management.EnableCollectionWrites()
	default:
		return nil, fmt.Errorf("SREZ_BRAND_PAGE_COLLECTION_WRITES must be true or false")
	}
	switch os.Getenv("SREZ_INVENTORY_ISOLATED_QA") {
	case "", "false":
	case "true":
		enabled, err := paymentsEnabled()
		if err != nil {
			return nil, err
		}
		reconcile, err := reconciliationEnabled(enabled)
		if err != nil || enabled || reconcile || os.Getenv("SREZ_DEMO_MODE") == "true" ||
			os.Getenv("SREZ_AUTH_LOCAL_HTTP") != "true" || os.Getenv("SREZ_PUBLIC_ORIGIN") != "http://localhost:5175" {
			return nil, fmt.Errorf("inventory activation requires loopback QA with payments disabled")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		var allowed bool
		if err := db.GetContext(ctx, &allowed, "SELECT inventory_qa_activation_allowed()"); err != nil || !allowed {
			return nil, fmt.Errorf("inventory activation requires the dedicated QA database and role")
		}
		management.EnableInventoryQA()
	default:
		return nil, fmt.Errorf("invalid inventory QA setting")
	}
	return management, nil
}

func buildWishlists(db *sqlx.DB) (*usecase.Wishlists, error) {
	key, err := config.LoadWishlistKey()
	if err != nil {
		return nil, fmt.Errorf("configure an independent SREZ_WISHLIST_KEY")
	}
	links, err := security.NewWishlistLinks(key)
	if err != nil {
		return nil, fmt.Errorf("invalid wishlist encryption key")
	}
	return usecase.NewWishlists(postgresql.NewWishlists(db), links), nil
}

func buildMedia(db *sqlx.DB, management *usecase.Management) (*usecase.Media, error) {
	cfg, enabled := config.LoadMedia()
	if !enabled {
		return nil, nil
	}
	objects, err := openObjectStorage(cfg)
	if err != nil {
		return nil, err
	}
	media := usecase.NewMedia(postgresql.NewMedia(db), objects, cfg.Bucket, management)
	if os.Getenv("SREZ_BRAND_CAMPAIGN_VIDEO_WRITES") == "true" {
		media.EnableBrandVideoWrites()
	}
	return media, nil
}

func buildAuth(db *sqlx.DB, authCfg config.Auth, mailCfg config.Mail, tokens *security.Tokens) *usecase.Auth {
	repo := postgresql.NewAuth(db)
	sender := mailer.NewSMTP(mailCfg)
	passwords := security.NewPasswords(authCfg.HashWorkers)
	policy := usecase.VerificationPolicy{IPMinute: mailCfg.IPMinute, IPHour: mailCfg.IPHour, AccountHour: 5}

	verification := usecase.NewEmailVerification(repo, sender, mailCfg.FrontendBaseURL, authCfg.CSRFKey, policy)
	verification.OnDeliveryError = func() { log.Print("verification_delivery_failed") }
	recovery := usecase.NewPasswordRecovery(repo, sender, passwords, mailCfg.FrontendBaseURL, authCfg.CSRFKey, policy)
	recovery.OnDeliveryError = func() { log.Print("recovery_delivery_failed") }

	auth := usecase.NewAuth(repo, passwords, tokens, verification)
	auth.SetRecovery(recovery)
	return auth
}

func (app application) startWorkers(ctx context.Context) {
	if app.exports != nil {
		if os.Getenv("SREZ_BITRIX24_SIMULATOR") == "true" && os.Getenv("SREZ_BITRIX24_SIMULATE_DEALS") == "true" {
			go (postgresql.SimulatorWorker{Queue: app.exports, CRM: app.crm}).Run(ctx, func() { log.Print("crm_simulation_failed") })
		}
		go app.exports.Run(ctx, func() { log.Print("crm_export_preview_failed") })
	}
	if app.payments != nil {
		go app.payments.Run(ctx, func(error) { log.Print("sandbox_payment_reconciliation_failed") })
	}
	go app.orders.RunReservationExpiry(ctx, 5*time.Second, func(error) {
		log.Print("order_reservation_expiry_failed")
	})
	if app.media != nil {
		go app.media.RunCleanup(ctx, logMediaCleanupError, logMediaCleanupBacklog)
	}
}

func logMediaCleanupError(err error) {
	if errors.Is(err, usecase.ErrMediaBucketMismatch) {
		log.Print("media_bucket_configuration_mismatch")
		return
	}
	log.Print("media_cleanup_failed")
}

func logMediaCleanupBacklog(backlog usecase.MediaGCBacklog) {
	log.Printf("media_gc pending=%d oldest_seconds=%.0f reconciliation=%d", backlog.Pending, backlog.OldestSeconds, backlog.Reconciliation)
}
