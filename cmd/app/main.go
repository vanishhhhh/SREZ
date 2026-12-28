package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"srez/internal/config"
	"srez/internal/knobs"
	"srez/internal/security"
	"srez/internal/usecase"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	if os.Getenv("SREZ_VALIDATE_KNOBS") == "true" {
		if err := knobs.Validate(os.LookupEnv); err != nil {
			return err
		}
		if os.Getenv("SREZ_BITRIX24_EXPORT_QUEUE_ENABLED") == "true" && os.Getenv("SREZ_BITRIX24_EXPORT_ENV") == "" {
			return fmt.Errorf("Bitrix24 export environment is missing")
		}
	}
	analyticsEnabled, err := config.DiscoveryAnalyticsEnabled()
	if err != nil {
		return err
	}
	cfg := config.Must()
	authCfg, err := config.LoadAuth()
	if err != nil {
		return err
	}
	mailCfg, err := config.LoadMail(authCfg.Origin, authCfg.LocalHTTP)
	if err != nil {
		return fmt.Errorf("invalid mail configuration")
	}
	tokens, err := security.NewTokens(authCfg.JWTKey, authCfg.CSRFKey, authCfg.Issuer, authCfg.Audience)
	if err != nil {
		return fmt.Errorf("invalid security keys")
	}

	if os.Getenv("SREZ_VALIDATE_KNOBS") == "true" && os.Getenv("SREZ_CRM_ENABLED") == "true" {
		if _, err := crmKeys(authCfg); err != nil {
			return fmt.Errorf("invalid CRM configuration")
		}
	}
	db, err := openPostgres(cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()

	app, err := buildApplication(db, authCfg, mailCfg, tokens, analyticsEnabled)
	if err != nil {
		return err
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	app.startWorkers(ctx)
	// In-flight shopping requests may enqueue until HTTP shutdown completes.
	// Join the writer before closing its database pool.
	discoveryCtx, stopDiscovery := context.WithCancel(context.Background())
	discoveryDone := make(chan struct{})
	go func() {
		defer close(discoveryDone)
		app.discovery.Run(discoveryCtx)
	}()
	defer func() {
		stopDiscovery()
		<-discoveryDone
	}()
	dropsDone := make(chan struct{})
	go func() {
		defer close(dropsDone)
		app.drops.Run(ctx, func(id int64, err error) {
			log.Printf("drop_release_failed id=%d reason=%s error_type=%T", id, usecase.DropErrorCode(err), err)
		}, func(b usecase.DropBacklog, e error) {
			if e != nil {
				log.Print("drop_backlog_read_failed")
				return
			}
			log.Printf("drop_backlog overdue=%d oldest_seconds=%.1f released_60s=%d max_delay_seconds_60s=%.3f", b.Overdue, b.OldestSeconds, b.Released, b.MaxDelaySeconds)
		})
	}()
	importDone := make(chan struct{})
	go func() {
		defer close(importDone)
		app.crm.RunImportWorker(ctx, func() { log.Print("product_import_worker_operation_failed") })
	}()
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		app.crm.RunWorker(ctx, func() { log.Print("crm_worker_operation_failed") })
	}()
	fileImportDone := make(chan struct{})
	go func() {
		defer close(fileImportDone)
		if app.fileImports == nil {
			return
		}
		var cleanupAt time.Time
		usecase.RunProductImportWorker(ctx, func(ctx context.Context) (bool, error) {
			if time.Now().After(cleanupAt) {
				cleanupAt = time.Now().Add(time.Minute)
				if err := app.fileImports.CleanupFileImports(ctx); err != nil {
					log.Print("product_file_import_cleanup_failed")
				}
			}
			return app.fileImports.ProcessFile(ctx)
		}, func() { log.Print("product_file_import_worker_operation_failed") })
	}()
	defer func() {
		cancel()
		<-dropsDone
		<-workerDone
		<-importDone
		<-fileImportDone
	}()

	server := app.handler.HTTPServer(cfg.Addr)
	serverDone := make(chan error, 1)
	log.Printf("HTTP-сервер запускается на %s", cfg.Addr)
	go func() { serverDone <- server.ListenAndServe() }()
	select {
	case err := <-serverDone:
		if !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("не удалось запустить HTTP-сервер: %w", err)
		}
		return nil
	case <-ctx.Done():
		shutdown, stop := context.WithTimeout(context.Background(), 25*time.Second)
		defer stop()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return fmt.Errorf("не удалось остановить HTTP-сервер: %w", err)
		}
		return nil
	}
}
