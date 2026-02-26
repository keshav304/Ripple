# Ripple — Dependency Intelligence Platform

A coordination platform for tracking cross-team dependencies in enterprise projects. Ripple makes invisible dependency chains visible and actionable.

## Core Concepts

- **Nodes** — Work items organized in a tree (project → streams → tasks)
- **Edges** — Dependencies between nodes, with two modes:
  - `pending` — planned dependency (proactive, informational)
  - `active_blocker` — real-time blocker created via "Mark as Blocked" (reactive)
- **Three Views** — My Blockers, Waiting on Me, Project Health

## Quick Start

### Prerequisites
- Node.js 22+
- PostgreSQL 15+

### Setup

```bash
# 1. Install dependencies
npm install
cd server && npm install
cd ../client && npm install
cd ..

# 2. Configure database
cp server/.env.example server/.env
# Edit server/.env with your PostgreSQL credentials

# 3. Run migrations
npm run db:migrate

# 4. Seed demo data
npm run db:seed

# 5. Start development servers
npm run dev
```

Server runs on `http://localhost:3001`, client on `http://localhost:5173`.

### Demo Credentials
- `alice@dunnhumby.com` / `password123` (Backend team)
- `bob@dunnhumby.com` / `password123` (Frontend team)
- `charlie@dunnhumby.com` / `password123` (Data Engineering team)
- `diana@dunnhumby.com` / `password123` (QA team)

> **⚠️ Security Warning:** These demo accounts use weak, hard-coded passwords and must **never** be used in production or any non-local environment. The seed data should only be applied to local development databases. For real deployments, rotate all credentials immediately and use a proper secret management solution (e.g., Vault, AWS Secrets Manager, or environment-injected secrets). Remove or change these accounts before pushing to shared, staging, or production environments.

## Architecture

```
ripple/
├── server/                     # Fastify + TypeScript API
│   └── src/
│       ├── config/             # Environment configuration
│       ├── db/                 # PostgreSQL pool, migrations, seed
│       ├── events/             # Domain event bus
│       └── modules/
│           ├── auth/           # JWT auth, user CRUD
│           ├── nodes/          # Node CRUD, hierarchy, closure table
│           ├── edges/          # Dependency engine, cycle detection
│           ├── projects/       # Project CRUD, settings, members
│           ├── views/          # My Blockers, Waiting on Me, Project Health
│           └── notifications/  # In-app notifications, daily digest
└── client/                     # React + Vite SPA
    └── src/
        ├── components/         # Layout, MarkBlockedModal
        ├── hooks/              # useAuth, useFetch
        ├── services/           # API client
        ├── types/              # Shared TypeScript types
        └── views/              # LoginPage, MyBlockers, WaitingOnMe, ProjectHealth
```

## Key Design Decisions

1. **Blocking-as-creation** — Active blocker edges can only be created by marking a task "blocked" (reactive signal, not speculative)
2. **Proactive edges** — Created as `pending` for planned dependencies
3. **Effective status** — Computed on read, not stored. `in_progress` + unresolved `active_blocker` = effectively `blocked`
4. **48hr auto-ack** — Prevents acknowledgment enforcement from creating new bottlenecks
5. **Minimal context** — 300 chars + 1 URL per node (not a documentation tool)
6. **Opt-in enforcement** — Per-project toggles for ack requirements and premature start prevention

## Note for Dunnhumby Windows machines

The corporate Application Control policy blocks Rollup's native `.node` binary. The client `package.json` includes an `overrides` entry that redirects `rollup` to `@rollup/wasm-node` as a workaround.
