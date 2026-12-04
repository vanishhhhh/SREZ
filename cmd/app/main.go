package main

import (
	"context"
	"fmt"
	"log"

	"srez/internal/config"
	"srez/internal/security"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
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

	db, err := openPostgres(cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer db.Close()

	app, err := buildApplication(db, authCfg, mailCfg, tokens)
	if err != nil {
		return err
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	app.startWorkers(ctx)

	log.Printf("HTTP-сервер запускается на %s", cfg.Addr)
	if err := app.handler.Run(cfg.Addr); err != nil {
		return fmt.Errorf("не удалось запустить HTTP-сервер: %w", err)
	}
	return nil
}
