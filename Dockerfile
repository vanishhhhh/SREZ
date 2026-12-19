FROM golang:1.27.5-alpine@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS build

WORKDIR /app

COPY go.mod go.sum ./
RUN go mod download

COPY cmd ./cmd
COPY internal ./internal
COPY migrations ./migrations
# Non-secret fixture for internal/knobs tests, build stage only.
COPY config/knobs.env.example ./config/knobs.env.example
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -o /out/server ./cmd/app
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -o /out/seed ./cmd/seed
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -o /out/healthcheck ./cmd/healthcheck

FROM scratch

# Trust HTTPS endpoints when switching from local SeaweedFS to another S3 service.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

COPY --from=build /out/server /server
COPY --from=build /out/seed /seed
COPY --from=build /out/healthcheck /healthcheck

ENV HTTP_ADDR=:8080
ENV GIN_MODE=release

EXPOSE 8080
USER 65532:65532

ENTRYPOINT ["/server"]
