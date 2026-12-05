package main

//go:generate go run github.com/swaggo/swag/cmd/swag@v1.16.6 init -g main.go -o docs --parseDependency --parseInternal

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	_ "ai-api-portal/backend/docs"
	"ai-api-portal/backend/internal/cache"
	"ai-api-portal/backend/internal/config"
	"ai-api-portal/backend/internal/db"
	"ai-api-portal/backend/internal/httpapi"
	"ai-api-portal/backend/internal/mailer"
	"ai-api-portal/backend/internal/proxy"
	portalstripe "ai-api-portal/backend/internal/stripe"
	"ai-api-portal/backend/internal/sub2apiauth"
	"ai-api-portal/backend/internal/user"
	httpSwagger "github.com/swaggo/http-swagger/v2"
)

type healthResponse struct {
	Status string `json:"status"`
}

func healthzHandler(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(healthResponse{Status: "ok"})
}

// loadIntEnv reads a positive int from the environment, falling back to
// `fallback` when unset, blank, non-numeric, or non-positive.
func loadIntEnv(key string, fallback int) int {
	if v, ok := os.LookupEnv(key); ok {
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}

// @title AI API Portal Backend API
// @version 1.0
// @description API documentation for AI API Portal backend service.
// @BasePath /

func main() {
	defaultConfigPath := "./config.yaml"
	if envPath := strings.TrimSpace(os.Getenv("CONFIG_PATH")); envPath != "" {
		defaultConfigPath = envPath
	}

	configPath := flag.String("config", defaultConfigPath, "path to backend YAML config file")
	flag.Parse()

	cfg, err := config.Load(*configPath)
	if err != nil {
		slog.Error("failed to load config", "error", err)
		os.Exit(1)
	}

	initLogger(cfg.LogLevel)
	slog.Info("config loaded", "log_level", cfg.LogLevel, "db_driver", cfg.Database.Driver, "port", cfg.Server.Port)

	if cfg.Sub2APIBaseURL == "" {
		slog.Error("failed to load config: sub2api_base_url is required (set in config file or SUB2API_BASE_URL env)")
		os.Exit(1)
	}
	if err := sub2apiauth.ValidateTokenEncryptionKey(cfg.Sub2APITokenEncryptionKey); err != nil {
		slog.Error("failed to load config: invalid sub2api token encryption key", "error", err)
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	database, err := db.Open(ctx, cfg.Database.Driver, cfg.Database.EffectiveDSN())
	if err != nil {
		slog.Error("failed to open database", "error", err)
		os.Exit(1)
	}
	defer func() {
		if err := database.Close(); err != nil {
			slog.Error("failed to close database", "error", err)
		}
	}()
	slog.Info("database connected", "driver", cfg.Database.Driver)

	if err := db.ApplyMigrations(ctx, database, cfg.Database.Driver); err != nil {
		slog.Error("failed to apply migrations", "error", err)
		os.Exit(1)
	}
	slog.Info("database migrations applied")
	tokenStore := sub2apiauth.NewServiceWithDialectAndKey(database, cfg.Database.Driver, cfg.Sub2APITokenEncryptionKey)
	encryptionCtx, cancelEncryption := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancelEncryption()
	if err := tokenStore.ReencryptLegacyCredentials(encryptionCtx); err != nil {
		slog.Error("failed to encrypt stored sub2api credentials", "error", err)
		os.Exit(1)
	}
	slog.Info("stored sub2api credentials encrypted")

	if cfg.Register.EmailVerificationEnabled() && !cfg.SMTP.Enabled {
		slog.Warn("register.require_email_verification is enabled but smtp is not configured — codes cannot be delivered and the admin toggle stays blocked; configure smtp.* and restart")
	}

	opts := user.ServiceOptions{
		AllowedEmailDomains:      cfg.Register.AllowedEmailDomains,
		RequireEmailVerification: cfg.Register.RequireEmailVerification,
	}
	if cfg.SMTP.Enabled {
		sender, err := mailer.NewSMTPSender(mailer.SMTPConfig{
			Host:     cfg.SMTP.Host,
			Port:     cfg.SMTP.Port,
			Username: cfg.SMTP.Username,
			Password: cfg.SMTP.Password,
			From:     cfg.SMTP.From,
			FromName: cfg.SMTP.FromName,
		})
		if err != nil {
			slog.Error("failed to init smtp sender", "error", err)
			os.Exit(1)
		}
		opts.MailSender = sender
	}
	// user.Service runs parameterized SQL; on postgres it MUST rebind `?`→`$N`
	// (raw `?` is a syntax error — it broke scan-login /auth/scan/confirm's
	// session mint). Seed the dialect from the configured DB driver.
	opts.SQLDialect = cfg.Database.Driver
	userSvc := user.NewServiceWithOptions(database, opts)

	var userUsageCache httpapi.UserUsageCache
	if cfg.Redis.Enabled {
		slog.Info("redis configured", "addr", cfg.Redis.Addr, "db", cfg.Redis.DB)
		redisClient, err := cache.NewRedisClient(cache.RedisConfig{
			Addr:     cfg.Redis.Addr,
			Password: cfg.Redis.Password,
			DB:       cfg.Redis.DB,
			Timeout:  2 * time.Second,
		})
		if err != nil {
			slog.Error("failed to init redis client", "error", err)
			os.Exit(1)
		}
		userUsageCache = redisClient
	}

	proxyClient, err := proxy.NewClientWithOptions(cfg.Sub2APIBaseURL, &http.Client{Timeout: proxy.RequestTimeout}, proxy.ClientOptions{AdminAPIKey: cfg.Sub2APIAdminKey})
	if err != nil {
		slog.Error("failed to init sub2api proxy client", "error", err)
		os.Exit(1)
	}
	slog.Info("sub2api proxy client initialized", "base_url", cfg.Sub2APIBaseURL)

	var stripeClient *portalstripe.Client
	if cfg.Stripe.SecretKey != "" {
		stripeClient, err = portalstripe.NewClient(portalstripe.Config{
			SecretKey:     cfg.Stripe.SecretKey,
			WebhookSecret: cfg.Stripe.WebhookSecret,
			Currency:      cfg.Stripe.Currency,
			SuccessURL:    cfg.Stripe.SuccessURL,
			CancelURL:     cfg.Stripe.CancelURL,
		})
		if err != nil {
			slog.Error("failed to init stripe client", "error", err)
			os.Exit(1)
		}
		slog.Info("stripe client initialized")
	}

	// Root context cancelled on SIGINT/SIGTERM. It drives the background
	// fulfillment worker and the HTTP server's graceful shutdown.
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", healthzHandler)
	mux.Handle("/swagger/", httpSwagger.Handler())
	httpapi.RegisterRoutesWithOptions(mux, database, httpapi.RoutesOptions{
		UserService:                 userSvc,
		ProxyClient:                 proxyClient,
		StripeClient:                stripeClient,
		UserUsageCache:              userUsageCache,
		AdminBootstrapSecret:        cfg.Auth.AdminBootstrapSecret,
		SQLDialect:                  cfg.Database.Driver,
		Sub2APITokenEncryptionKey:   cfg.Sub2APITokenEncryptionKey,
		PhoneServerAdminURL:         cfg.PhoneServerAdminURL,
		PhoneServerAdminPassword:    cfg.PhoneServerAdminPassword,
		PhoneServerAdminWSPublicURL: cfg.PhoneServerAdminWSPublicURL,
		TurnstileSecretKey:          cfg.Register.TurnstileSecretKey,
		RegisterMaxPerIPPerHour:     cfg.Register.MaxPerIPPerHour,
		RegisterMaxPerEmailPerDay:   cfg.Register.MaxPerEmailPerDay,
		// Zero was already defaulted in config; a negative limit means the
		// operator explicitly disabled that dimension.
		RegisterBlockDisposableDomains:   cfg.Register.ShouldBlockDisposableDomains(),
		RegisterSliderCaptcha:            cfg.Register.SliderCaptchaEnabled(),
		RegisterEmailVerificationDefault: cfg.Register.EmailVerificationEnabled(),
		SmtpConfigured:                   cfg.SMTP.Enabled,
		RegisterAllowedEmailDomains:      cfg.Register.AllowedEmailDomains,
		BackgroundCtx:                    ctx,
		WorkerInterval:                   time.Duration(loadIntEnv("FULFILLMENT_WORKER_INTERVAL_MS", 10000)) * time.Millisecond,
		WorkerBatchSize:                  loadIntEnv("FULFILLMENT_WORKER_BATCH_SIZE", 25),
	})

	handler := requestLogger(mux)
	srv := &http.Server{
		Addr:              ":" + cfg.Server.Port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		<-ctx.Done()
		stop()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			slog.Error("graceful shutdown failed", "error", err)
		}
	}()

	slog.Info("backend server listening", "addr", srv.Addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
	slog.Info("backend server shut down cleanly")
}

func initLogger(level string) {
	var slogLevel slog.Level
	switch level {
	case "debug":
		slogLevel = slog.LevelDebug
	case "info":
		slogLevel = slog.LevelInfo
	case "warn":
		slogLevel = slog.LevelWarn
	case "error":
		slogLevel = slog.LevelError
	default:
		slogLevel = slog.LevelInfo
	}

	handler := slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{
		Level:     slogLevel,
		AddSource: true,
	})
	slog.SetDefault(slog.New(handler))
}

func requestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}

		next.ServeHTTP(sw, r)

		duration := time.Since(start)
		slog.Info("http request",
			"method", r.Method,
			"path", r.URL.Path,
			"query", r.URL.RawQuery,
			"status", sw.status,
			"duration", duration.String(),
			"remote", r.RemoteAddr,
		)
	})
}

type statusWriter struct {
	http.ResponseWriter
	status int
}

func (w *statusWriter) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}
