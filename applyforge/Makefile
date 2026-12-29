# ApplyForge developer tasks. Run `make help` for the list.
# Paths: backend/ (FastAPI), extension/ (Chrome MV3), e2e/ (Playwright, Python), test-forms/ (synthetic replicas).

SHELL := /bin/bash
PYTHON ?= python3
VENV ?= backend/.venv
VPY := $(abspath $(VENV))/bin/python
COMPOSE ?= docker compose
# Chrome used by the e2e suite (e2e/conftest.py reads APPLYFORGE_CHROME).
APPLYFORGE_CHROME ?= /opt/cft/chrome-linux64/chrome
export APPLYFORGE_CHROME

.DEFAULT_GOAL := help
.PHONY: help env install install-backend install-extension install-e2e test test-backend test-integration test-extension \
        typecheck e2e build-extension lint up down logs seed clean

help: ## list targets
	@grep -hE '^[a-zA-Z0-9_-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*## "}{printf "  %-18s %s\n", $$1, $$2}'

env: ## create .env from .env.example with random JWT_SECRET, FERNET_KEY, POSTGRES_PASSWORD (never overwrites)
	@if [ -f .env ]; then echo ".env exists; not overwriting"; exit 0; fi; \
	$(PYTHON) -c "import base64,os,secrets,pathlib; s=pathlib.Path('.env.example').read_text(); \
	s=s.replace('JWT_SECRET=\n','JWT_SECRET='+secrets.token_urlsafe(48)+'\n',1); \
	s=s.replace('FERNET_KEY=\n','FERNET_KEY='+base64.urlsafe_b64encode(os.urandom(32)).decode()+'\n',1); \
	s=s.replace('POSTGRES_PASSWORD=\n','POSTGRES_PASSWORD='+secrets.token_hex(16)+'\n',1); \
	pathlib.Path('.env').write_text(s)" && chmod 600 .env && echo "wrote .env (secrets generated; keep it out of git)"

install: install-backend install-extension install-e2e ## install backend venv, extension node_modules and e2e deps

install-backend: ## backend venv with dev deps (backend/.venv)
	$(PYTHON) -m venv $(VENV)
	$(VPY) -m pip install --upgrade pip
	$(VPY) -m pip install -r backend/requirements-dev.txt

install-extension: ## npm ci for the extension
	cd extension && npm ci

install-e2e: ## Playwright (Python) for the e2e suite; Chrome itself comes from APPLYFORGE_CHROME
	$(VPY) -m pip install "pytest>=8" "playwright>=1.45"

test: test-backend test-extension ## backend pytest + extension typecheck and vitest

test-backend: ## backend unit + API tests (SQLite + fakeredis; integration tests skip without TEST_* vars)
	cd backend && $(VPY) -m pytest -q

test-integration: ## backend tests against real Postgres/Redis: set TEST_DATABASE_URL and TEST_REDIS_URL first
	@test -n "$$TEST_DATABASE_URL" -a -n "$$TEST_REDIS_URL" || { echo "set TEST_DATABASE_URL and TEST_REDIS_URL (throwaway instances)"; exit 1; }
	cd backend && $(VPY) -m pytest -m integration -q

test-extension: typecheck ## extension vitest (jsdom)
	cd extension && npm test

typecheck: ## tsc --noEmit (strict)
	cd extension && npm run typecheck

build-extension: ## extension/dist (load unpacked) + dist-test/engine.iife.js (test hook) + dist-e2e/ (e2e-only build)
	cd extension && npm run build:all && npm run build:e2e

e2e: build-extension ## Playwright suite against the synthetic forms in test-forms/ (needs Chrome, see APPLYFORGE_CHROME)
	$(VPY) -m pytest e2e -q

lint: ## ruff (backend) + tsc (extension)
	cd backend && $(VPY) -m ruff check .
	cd extension && npm run typecheck

up: ## docker compose up -d --build (api on 127.0.0.1:8000, postgres, redis)
	@test -f .env || { echo "no .env: run 'make env' first"; exit 1; }
	$(COMPOSE) up -d --build
	@echo "API: http://127.0.0.1:8000/readyz"

down: ## stop the stack (volumes kept; add -v by hand to delete data)
	$(COMPOSE) down

seed: ## load backend/seed/candidate_profile.local.json into the compose DB: make seed EMAIL=you@example.com [CREATE=1]
	@test -n "$(EMAIL)" || { echo "usage: make seed EMAIL=you@example.com [CREATE=1]  (password from SEED_PASSWORD or a prompt)"; exit 1; }
	@test -f backend/seed/candidate_profile.local.json || { echo "copy backend/seed/candidate_profile.example.json to candidate_profile.local.json first"; exit 1; }
	$(COMPOSE) run --rm -e SEED_PASSWORD -v "$(CURDIR)/backend/seed:/app/seed:ro" api \
	  python -m applyforge.seed --email "$(EMAIL)" $(if $(CREATE),--create,)

logs: ## follow api logs
	$(COMPOSE) logs -f api

clean: ## remove build outputs and caches (keeps node_modules, venv and .env)
	rm -rf extension/dist extension/dist-test extension/dist-e2e backend/.pytest_cache backend/.ruff_cache .pytest_cache test-results
