package main

import (
	"context"
	"fmt"
	"os"
	"time"

	"github.com/jmoiron/sqlx"
	_ "github.com/lib/pq"

	"srez/internal/catalogsearch"
	"srez/internal/config"
	"srez/internal/storage/postgresql"
	"srez/internal/storage/s3"
	"srez/migrations"
)

func openPostgres(databaseURL string) (*sqlx.DB, error) {
	sandbox, err := paymentsEnabled()
	if err != nil {
		return nil, err
	}
	sandbox, err = reconciliationEnabled(sandbox)
	if err != nil {
		return nil, err
	}
	demo, err := demoEnabled()
	if err != nil {
		return nil, err
	}
	if databaseURL == "" {
		return nil, fmt.Errorf("задайте DATABASE_URL или запустите проект через docker compose up --build")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	db, err := sqlx.ConnectContext(ctx, "postgres", databaseURL)
	cancel()
	if err != nil {
		return nil, fmt.Errorf("не удалось подключиться к PostgreSQL: проверьте DATABASE_URL и доступность базы")
	}
	// Bearer revocation checks add one indexed read per private request.
	db.SetMaxOpenConns(20)
	db.SetMaxIdleConns(5)
	db.SetConnMaxIdleTime(5 * time.Minute)
	db.SetConnMaxLifetime(30 * time.Minute)

	migrationCtx, migrationCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer migrationCancel()
	if sandbox || demo {
		var database string
		if err := db.GetContext(migrationCtx, &database, "SELECT current_database()"); err != nil || !allowedPaymentDatabase(database, demo) || (demo && database != "srez") {
			db.Close()
			return nil, fmt.Errorf("invalid database for payments or demo mode")
		}
	}
	if err := migrations.Apply(migrationCtx, db); err != nil {
		db.Close()
		return nil, fmt.Errorf("не удалось применить миграции: %w", err)
	}
	// Validate payment settings before permanently classifying the database.
	if _, _, err := buildPayments(db, config.Auth{Origin: os.Getenv("SREZ_PUBLIC_ORIGIN")}); err != nil {
		db.Close()
		return nil, err
	}
	if err := configureDemoDatabase(migrationCtx, db, demo); err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

func openObjectStorage(cfg s3.Config) (*s3.S3, error) {
	objects, err := s3.New(cfg)
	if err != nil {
		return nil, fmt.Errorf("invalid media configuration")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	if err := objects.EnsureBucket(ctx); err != nil {
		return nil, fmt.Errorf("media storage unavailable or bucket initialization failed")
	}
	if err := objects.RetireStaging(ctx); err != nil {
		return nil, fmt.Errorf("media storage unavailable or bucket initialization failed")
	}
	return objects, nil
}

func openProductRepository(db *sqlx.DB) (*postgresql.Products, error) {
	repo := postgresql.NewProducts(db)
	endpoint := os.Getenv("SREZ_ELASTICSEARCH_URL")
	if endpoint == "" {
		return repo, nil
	}
	index, err := catalogsearch.New(endpoint, os.Getenv("SREZ_ELASTICSEARCH_USERNAME"), os.Getenv("SREZ_ELASTICSEARCH_PASSWORD"))
	if err != nil {
		return nil, err
	}
	return repo.WithCatalogIndex(index), nil
}
