# TEST FIXTURE ONLY (never part of the staging image): a Go binary that embeds a deliberately old, known-vulnerable module, so
# CI can prove the image scan detects embedded Go module vulnerabilities. Built and scanned only by the staging-edge job.
FROM golang:1.24-alpine@sha256:8bee1901f1e530bfb4a7850aa7a479d17ae3a18beb6e09064ed54cfd245b7191 AS build
WORKDIR /src
COPY go.mod main.go ./
RUN GOFLAGS=-mod=mod go build -o /fixture .
FROM alpine:3.20
COPY --from=build /fixture /usr/local/bin/fixture
