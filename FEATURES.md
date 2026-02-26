# Ripple — Feature Documentation

> **Ripple** is a Dependency Intelligence & Coordination Platform built to solve cross-team coordination failures in enterprise projects. It makes invisible dependency chains visible and actionable — so teams stop being surprised by what's blocked.

---

## Table of Contents

1. [Problem Statement](#1-problem-statement)
2. [Core Philosophy](#2-core-philosophy)
3. [Key Concepts](#3-key-concepts)
4. [Data Model](#4-data-model)
5. [The Three Coordination Views](#5-the-three-coordination-views)
6. [The Dependency Engine](#6-the-dependency-engine)
7. [Blocking-as-Creation — The Core Interaction](#7-blocking-as-creation--the-core-interaction)
8. [Effective Status Computation](#8-effective-status-computation)
9. [Acknowledgment & Resolution Flow](#9-acknowledgment--resolution-flow)
10. [Notifications & Daily Digest](#10-notifications--daily-digest)
11. [Project Enforcement Toggles](#11-project-enforcement-toggles)
12. [Event System & Audit Trail](#12-event-system--audit-trail)
13. [API Reference](#13-api-reference)
14. [Frontend Architecture](#14-frontend-architecture)
15. [Demo Scenario](#15-demo-scenario)
16. [Technical Architecture](#16-technical-architecture)
17. [Instrumentation & Metrics](#17-instrumentation--metrics)
18. [Implemented Scaling Improvements](#18-implemented-scaling-improvements)

---

## 1. Problem Statement

In large enterprise projects, teams work in parallel on interconnected deliverables. The critical coordination question — *"Who is waiting on whom, and what's actually blocked?"* — lives in Slack threads, standup conversations, and people's heads. When these dependencies go invisible:

- Teams start work that can't proceed because an upstream dependency isn't ready
- Blockers surface late, after deadlines have already slipped
- No one knows the transitive chain — that a QA task is blocked by a Backend task that is itself blocked by a Data Engineering schema change
- PMs manually chase status across teams and still miss things

**Ripple exists to make the dependency graph the single source of truth** — computed, live, and actionable.

---

## 2. Core Philosophy

| Principle | What It Means |
|---|---|
| **Dependency intelligence, not task management** | Ripple is not Jira. It doesn't track sprints, story points, or workflows. It tracks the *dependency graph between work items*. |
| **Blocking must be a deliberate signal** | You can't speculatively mark things as blocked. Active blocker edges are only created when someone says "I'm blocked right now on this specific thing" (blocking-as-creation). |
| **Proactive ≠ reactive** | Planned dependencies (`pending`) are informational. Real-time blockers (`active_blocker`) are operational. The system treats them differently. |
| **Effective status is computed, not stored** | A task might say `in_progress` but have an unresolved `active_blocker`. Ripple computes the *effective* status on every read, so the truth is always visible. |
| **Minimal context, maximum signal** | Nodes carry a 120-char title, 300-char context, and 1 URL. Ripple is not a documentation tool — it's a coordination signal layer. |
| **Opt-in enforcement** | Acknowledgment requirements and premature-start prevention are per-project toggles. Teams adopt governance at their own pace. |

---

## 3. Key Concepts

### Nodes
A **Node** is a unit of work. Nodes are organized in a strict 3-level hierarchy:

```
Project Root
├── Stream (e.g., "Campaign API")
│   ├── Task (e.g., "API Contract Definition")
│   ├── Task (e.g., "API Implementation")
│   └── Task (e.g., "Auth Service Integration")
└── Stream (e.g., "Campaign UI")
    ├── Task (e.g., "Login Page")
    └── Task (e.g., "Dashboard")
```

Each node has:
- **Title** (max 120 characters) — what the work is
- **Context** (max 300 characters) — brief elaboration, optional
- **URL** (max 2048 characters) — single link to external docs/PR/spec, optional
- **Status** — `not_started`, `in_progress`, `blocked`, or `done`
- **Owner** — the person responsible
- **Team** — the team the work belongs to
- **Version** — auto-incrementing counter for cache invalidation

### Edges (Dependencies)
An **Edge** connects two nodes in a directed dependency relationship: "Node A depends on Node B" means A cannot proceed until B delivers.

Edges have two orthogonal dimensions:

**Mode** (how the edge was created):
| Mode | Meaning | How Created |
|---|---|---|
| `pending` | Planned/expected dependency | Proactively created via "Add Dependency" |
| `active_blocker` | Real-time blocker | Created or promoted via "Mark as Blocked" |

**Status** (lifecycle stage):
| Status | Meaning |
|---|---|
| `unresolved` | Dependency is not yet satisfied |
| `fulfilled` | Blocker completed, dependency auto-resolved |
| `ack_pending` | Blocker completed, awaiting acknowledgment from dependent |
| `acknowledged` | Dependent confirmed they can proceed |

**State Machine Invariants:**
Not all mode×status combinations are legal. The engine enforces these invariants at both the application layer (`validateEdgeTransition()`) and the database layer (CHECK constraint):

| Mode | Allowed Statuses |
|---|---|
| `pending` | `unresolved`, `fulfilled` only |
| `active_blocker` | `unresolved`, `fulfilled`, `ack_pending`, `acknowledged` |

Critically, `pending` edges **never** enter `ack_pending` — they are auto-fulfilled when the blocker completes. Only `active_blocker` edges go through the acknowledgment flow. This invariant is enforced by a PostgreSQL CHECK constraint in migration 002.

### Teams
Organizational units with timezone support. Users belong to teams. Cross-team dependencies are the primary use case.

### Projects
Top-level containers that group nodes. Each project has:
- An auto-created `project_root` node
- Member management (admin/member roles)
- Per-project enforcement settings

---

## 4. Data Model

### Schema Overview

```
┌──────────┐     ┌───────────┐     ┌──────────────────┐
│  teams   │────▶│   users   │────▶│ project_members  │
└──────────┘     └───────────┘     └──────────────────┘
                       │                     │
                       ▼                     ▼
                 ┌───────────┐         ┌───────────┐
                 │   nodes   │◀────────│ projects  │
                 └───────────┘         └───────────┘
                   │       │
                   ▼       ▼
          ┌──────────────┐  ┌────────────────────┐
          │ node_closure │  │ dependency_edges    │
          │ (hierarchy)  │  │ (DAG of deps)      │
          └──────────────┘  └────────────────────┘
                                     │
                               ┌─────┴─────┐
                               ▼           ▼
                        ┌──────────┐ ┌──────────────┐
                        │impact_   │ │notifications │
                        │events    │ │              │
                        └──────────┘ └──────────────┘
```

### Nodes Table
| Column | Type | Purpose |
|---|---|---|
| `id` | UUID | Primary key |
| `title` | VARCHAR(120) | Work item name |
| `context` | VARCHAR(300) | Brief description |
| `url` | VARCHAR(2048) | Single external link |
| `node_type` | ENUM | `project_root`, `stream`, or `task` |
| `status` | ENUM | `not_started`, `in_progress`, `blocked`, `done` |
| `project_id` | UUID FK | Parent project |
| `parent_id` | UUID FK | Parent node in hierarchy |
| `owner_id` | UUID FK | Responsible user |
| `team_id` | UUID FK | Responsible team |
| `version` | BIGINT | Increments on every status change |
| `status_changed_at` | TIMESTAMPTZ | When status last changed (staleness tracking) |

### Closure Table (`node_closure`)
A materialized transitive closure of the node hierarchy. For every node, stores a row for:
- Itself (depth 0)
- Its parent (depth 1)
- Its grandparent (depth 2)

This enables O(1) ancestor/descendant queries without recursive SQL at read time.

### Dependency Edges Table
| Column | Type | Purpose |
|---|---|---|
| `id` | UUID | Primary key |
| `from_node_id` | UUID FK | The node that *depends on* something |
| `to_node_id` | UUID FK | The node that *blocks/provides* |
| `mode` | ENUM | `pending` or `active_blocker` |
| `status` | ENUM | `unresolved`, `fulfilled`, `ack_pending`, `acknowledged` |
| `resolved_at` | TIMESTAMPTZ | When the edge was resolved |
| `acked_at` | TIMESTAMPTZ | When acknowledgment was received |
| `updated_at` | TIMESTAMPTZ | Last modification timestamp (used by `changeBlocker`) |
| `archived_at` | TIMESTAMPTZ | When the edge was archived (null = active) |

Uniqueness constraint on `(from_node_id, to_node_id)` — only one edge per direction between any two nodes.

Self-referential edge prevention via `CHECK (from_node_id <> to_node_id)` — a node cannot depend on itself. This is enforced at the database level in addition to application-layer checks.

### Impact Events Table (Audit Trail)
Append-only, immutable log of every significant action:
| Column | Type | Purpose |
|---|---|---|
| `node_id` | UUID FK, nullable | Which node was affected. Nullable with `ON DELETE SET NULL` — audit rows survive node deletion |
| `node_version` | BIGINT | Version at time of event |
| `event_type` | VARCHAR | `status_changed`, `dependency_created`, `dependency_resolved`, etc. |
| `old_value` | JSONB | State before |
| `new_value` | JSONB | State after |
| `actor_id` | UUID FK, nullable | Who performed the action. `ON DELETE SET NULL` — audit rows survive user deletion |

---

## 5. The Three Coordination Views

These are the core value delivery — computed projections of the dependency graph into actionable lists.

### View 1: My Blockers
> *"What am I waiting on?"*

Shows every node you own that has an unresolved dependency, along with:
- The direct blocker (the node you're waiting on)
- The edge mode (`ACTIVE BLOCKER` vs `PLANNED`)
- The **full root-blocker chain** — a transitive trace from your direct blocker to the ultimate root cause

**Why the root-blocker chain matters:** Your Login Page might be blocked by the API Contract, but the API Contract might itself be blocked by the Campaign Schema Design. The root-blocker chain reveals that the actual bottleneck is in Data Engineering, not Backend.

The chain is computed via a recursive CTE with a **configurable depth limit** (default 20, controlled by the project's `maxDependencyDepth` setting or via `?maxDepth=` query parameter), following unresolved dependency edges backwards through the graph.

**UI:** Cards grouped by your blocked node. Each card shows the direct blocker with a mode badge, then the full chain with depth indentation and per-node status dots. Active blockers sort first.

---

### View 2: Waiting on Me
> *"Who is blocked on my work?"*

Shows every node you own that other people's work depends on, along with:
- Who is waiting (name, team, node title)
- The edge mode and status
- **Downstream impact count** — how many nodes are transitively affected if your work doesn't ship
- **Waiting since** — when the dependency was created, with computed `waitingDays`
- **Urgency badge** — color-coded duration indicator (grey < 3 days, amber 3–6 days, red 7+ days)

The downstream count is computed via a **depth-limited recursive CTE** (configurable via `?maxDepth=` query parameter, default 20) that counts all distinct nodes reachable through forward dependency edges from the waiting node. This shows the "blast radius" of a delay. Entries are sorted oldest-first within each mode group so the longest-waiting dependencies surface at the top.

**UI:** Cards grouped by your node. Each card shows the waiters under an orange-bordered section with mode badges, urgency duration badges, and downstream counts. An "ack_pending" edge gets a green "Got it" button for acknowledgment.

---

### View 3: Project Health
> *"What's the full picture?"*

A tree view of the entire project with:
- **Summary statistics** — total nodes, done, in progress, blocked, not started, discrepancies
- **Color-segmented progress bar** proportional to status distribution
- **Expandable tree** showing every node with:
  - Effective status (computed, not stored — see §8)
  - Status transition label when effective differs from stored (e.g., "In Progress → Blocked")
  - ⚠ Discrepancy badge for nodes whose declared status contradicts reality
  - Blocker count per node
  - Owner and team labels

**UI:** Project selector dropdown at top. Tree rows are indented by hierarchy depth (24px per level), expandable/collapsible, with discrepancy rows highlighted in yellow. For large projects (>100 visible rows), the tree is **virtualized via `react-window`** — only visible rows are rendered in the DOM, with expand/collapse state managed at the parent level. Below the threshold, standard DOM rendering is used for simplicity.

---

## 6. The Dependency Engine

The dependency engine is the technical core of Ripple. It manages the DAG (directed acyclic graph) of dependencies with the following guarantees:

### Cycle Prevention
Before any edge is created, Ripple runs a BFS (breadth-first search) using a PostgreSQL recursive CTE:

```sql
WITH RECURSIVE reachable AS (
  SELECT to_node_id AS node_id FROM dependency_edges
  WHERE from_node_id = $toNodeId AND status IN ('unresolved', 'ack_pending')
  UNION
  SELECT de.to_node_id FROM dependency_edges de
  JOIN reachable r ON de.from_node_id = r.node_id
  WHERE de.status IN ('unresolved', 'ack_pending')
)
SELECT 1 FROM reachable WHERE node_id = $fromNodeId LIMIT 1;
```

If the target node can reach the source node through existing unresolved edges, the operation is rejected with a 422 error. Self-loops are detected explicitly at the application layer, and additionally prevented at the database level by the `CHECK (from_node_id <> to_node_id)` constraint on the `dependency_edges` table.

### Edge Idempotency
Creating a proactive edge when one already exists between the same pair of nodes is a no-op — it returns the existing edge. This prevents duplicates from race conditions or repeated UI clicks.

### Edge Promotion
When a user marks their task "blocked by X", and a `pending` edge from their task to X already exists, the engine **promotes** it to `active_blocker` instead of creating a duplicate. The planned dependency becomes a real-time blocker.

### State Machine Validation
Every edge status transition passes through `validateEdgeTransition(mode, currentStatus, nextStatus)`, which checks the transition against a centralized `VALID_TRANSITIONS` map. Illegal transitions (e.g., a `pending` edge entering `ack_pending`) throw immediately, preventing data corruption. This is the application-layer complement to the database CHECK constraint.

### Change Blocker
Rather than requiring users to delete and recreate edges when the blocking node changes (which loses audit history), the engine supports `changeBlocker(edgeId, newBlockerNodeId)`. This:

1. Locks the existing edge and validates it's an `active_blocker`
2. Runs cycle detection against the new target
3. Updates `to_node_id` and resets status to `unresolved`
4. Logs a `blocker_changed` impact event (preserving the old→new blocker in the audit trail)
5. Notifies the new blocker's owner

### Edge Staleness Detection
Over time, `pending` edges that were never promoted can become planning archaeology — no longer reflecting reality. The `findStaleEdges()` function identifies edges that are likely stale:

- `pending` + `unresolved` where the **blocker is already done** (edge was never promoted or fulfilled)
- `pending` + `unresolved` where the **dependent is already done** (work completed without needing the dependency)
- `pending` + `unresolved` edges older than **14 days** with no activity

These are surfaced via `GET /api/edges/stale` so teams can clean up or re-evaluate planned dependencies.

---

## 7. Blocking-as-Creation — The Core Interaction

This is the single most important design decision in Ripple.

**The `blocked` status cannot be set directly.** There is no API to simply change a node's status to `blocked`. Instead, to declare something blocked, you must go through the `POST /api/edges/block` endpoint, which:

1. Takes `blockedNodeId` (your task) and `blockerNodeId` (what's blocking you)
2. Uses `SELECT ... FOR UPDATE` to lock both nodes
3. Checks for existing edges — if a `pending` edge exists, promotes it to `active_blocker`
4. If no edge exists, runs cycle detection, then creates a new `active_blocker` edge
5. Updates your node's status to `blocked` and increments its version
6. Logs impact events for both the status change and the dependency creation
7. Emits domain events for downstream handlers (notifications)

**Why this matters:**
- Every `blocked` status has a corresponding `active_blocker` edge — there are no "blocked for unknown reasons" nodes
- The dependency graph stays accurate — blocking signals are always paired with a specific upstream dependency
- It prevents speculative blocking — you can't say "I might be blocked someday" with an active blocker (use `pending` edges for that)

**In the UI**, this is the `MarkBlockedModal` component: a search-and-select dialog that forces you to identify what's blocking you before allowing the blocked status.

---

## 8. Effective Status Computation

Ripple computes the *effective* status of every node at read time — it is never stored in the database. The rules:

| Stored Status | Active Blocker Edges | Effective Status | Discrepancy? | Extra |
|---|---|---|---|---|
| `done` | Any | `done` | No — owner authority takes precedence | |
| `blocked` | Any | `blocked` | No | |
| `in_progress` | Unresolved `active_blocker` exists | `blocked` | **Yes** ⚠ | |
| `in_progress` | Only `pending` unresolved | `in_progress` | No | `hasPendingWarning: true` |
| `not_started` | Any | `not_started` | No | |

The critical row is `in_progress` + unresolved `active_blocker` → effective `blocked`. This catches the case where someone's blocker completed but a *new* blocker was created, or where the auto-unblock didn't fire due to remaining edges.

When a node is `in_progress` with only `pending` (not active) unresolved edges, the effective status remains `in_progress` but the response includes `hasPendingWarning: true` — signaling that planned dependencies exist which haven't been fulfilled yet. This lets the UI surface a softer warning without escalating to blocked status.

The `statusDiscrepancy` flag is surfaced in the Project Health view as a yellow-highlighted row with a ⚠ badge, alerting PMs to nodes that need attention.

---

## 9. Acknowledgment & Resolution Flow

When a blocker node is marked `done`, the system automatically processes all dependency edges pointing to it:

```
Node B (blocker) marked "done"
         │
         ▼
┌─────────────────────────────────────────────┐
│ Does project require acknowledgment?         │
│ (project.requireDependentAck)               │
├──────────────┬──────────────────────────────┤
│     NO       │           YES                │
│              │                              │
│ Edge → fulfilled    Edge → ack_pending      │
│ Auto-unblock if     Notification sent to    │
│ no more blockers    dependent owner         │
│              │                              │
│              │     ┌──────────────────────┐  │
│              │     │ User clicks "Got it" │  │
│              │     │ Edge → acknowledged  │  │
│              │     │ Auto-unblock check   │  │
│              │     ├──────────────────────┤  │
│              │     │ User clicks "Still   │  │
│              │     │ blocked" — Edge      │  │
│              │     │ reverts to unresolved │  │
│              │     │ + active_blocker     │  │
│              │     └──────────────────────┘  │
└──────────────┴──────────────────────────────┘
```

### Mode-Aware Resolution
The resolution logic splits by edge mode to enforce state machine invariants:
- **`active_blocker` edges** → `fulfilled` or `ack_pending` (depending on project setting)
- **`pending` edges** → always `fulfilled` (never `ack_pending` — pending edges don't go through the ack flow)

This prevents the invariant violation where a `pending` edge could enter `ack_pending`, which would be semantically meaningless.

### Auto-Unblock
When all `active_blocker` edges on a `blocked` node are resolved or acknowledged (no remaining `unresolved` or `ack_pending` active blockers), the node status is **automatically set back to `in_progress`**.

Auto-unblock now includes a full audit trail:
- Increments the node's version counter
- Logs an `auto_unblocked` impact event with old/new status in JSONB
- Emits a `node.status_changed` event so the notification system can inform the owner

This eliminates "silent automation" — every automated status transition is visible in the audit trail and triggers appropriate notifications.

### 48-Hour Auto-Acknowledge
A cron job runs daily (configurable schedule) and automatically acknowledges any `ack_pending` edges that have been waiting for more than 48 hours. This prevents acknowledgment requirements from becoming new bottlenecks — if someone doesn't click "Got it" within 2 days, the system assumes they're fine.

### Rejection ("Still Blocked")
If a dependent receives an acknowledgment request but the work still doesn't meet their needs, they can click "Still blocked". This triggers a full rejection flow:

1. Validates the edge transition (`ack_pending` → `unresolved` for `active_blocker` mode)
2. Reverts the edge status from `ack_pending` to `unresolved` with mode `active_blocker`
3. Clears the `resolved_at` timestamp
4. **Increments the blocked node's version** (so downstream caches invalidate)
5. **Sets the blocked node's status back to `blocked`**
6. **Logs a `dependency_rejected` impact event** with full before/after state in JSONB
7. **Re-notifies the blocker's owner** via a `dependency.created` event — they need to re-engage

This ensures rejection is not a silent revert but a fully audited, notified event that creates appropriate urgency.

---

## 10. Notifications & Daily Digest

### Real-Time Notifications
Notifications are created via the domain event bus when key events occur:

| Trigger | Recipient | Message |
|---|---|---|
| Dependency resolved (blocker done) | Dependent owner | "✅ [Blocker Title] is done — your task [Task Title] can proceed" |
| Acknowledgment required | Dependent owner | "✅ [Blocker Title] completed — please acknowledge for [Task Title]" |
| Active blocker created | Blocker owner | "⚠️ [Blocked Task] is blocked and waiting on your [Your Task]" |
| Rejection ("Still blocked") | Blocker owner | Re-notified via `dependency.created` — needs to re-engage |
| Auto-unblock (all blockers cleared) | Node owner | `node.status_changed` event — informed status changed to `in_progress` |

Notifications appear in the UI via a bell icon in the top bar with an unread count badge. Clicking opens a dropdown panel showing notifications with title, body, and relative timestamp. Users can mark individual or all notifications as read.

### Daily Digest
The cron-based daily digest generates a single summary notification per user, covering:

1. **Waiting on me** — count of people/nodes blocked on the user's work, with top 3 listed
2. **My blockers** — count of the user's own blocked nodes, with top 3 listed
3. **Stale nodes** — nodes the user owns that have been `in_progress` for more than a configurable threshold (default 7 days)

If a user has nothing to report (no dependencies, no stale items), no digest is generated.

The digest cron also triggers the **48-hour auto-acknowledge** sweep before generating digests.

---

## 11. Project Enforcement Toggles

Each project has four configurable settings:

### `requireDependentAck` (default: false)
When enabled, completing a blocker node does **not** automatically fulfill dependency edges. Instead, edges move to `ack_pending` status, and the dependent's owner receives a notification asking them to confirm ("Got it") or reject ("Still blocked"). This is useful for high-stakes projects where "done" needs validation from the dependent team.

### `preventPrematureStart` (default: false)
Declared in the schema for future use. When implemented, this will prevent nodes from being moved to `in_progress` if they have unresolved `active_blocker` dependencies — enforcing that teams don't start work that can't possibly proceed.

### `requireBlockerResolutionForDone` (default: false)
When enabled, prevents nodes from being marked as `done` if they have unresolved `active_blocker` edges. The API returns a 422 error with an explanatory message. This is the enforcement counterpart to the "done overrides everything" philosophy — teams who want governance can opt in.

Enforcement is checked inside `changeNodeStatus()`: before allowing a transition to `done`, the service queries the project's setting and counts unresolved active blockers on the node. If unresolved blockers exist, the service throws a `ForbiddenTransitionError` (HTTP 422). Similarly, optimistic concurrency version mismatches throw a `ConflictError` (HTTP 409). Both are custom error classes in `server/src/utils/errors.ts`.

### `maxDependencyDepth` (default: 20)
Configures the depth limit for recursive CTE queries (root-blocker chain traversal and blast-radius computation). Lower values improve query performance on projects with deep transitive chains. Exposed via the `?maxDepth=` query parameter on view endpoints, or set globally per project.

All toggles are configurable via `PATCH /api/projects/:id/settings` by project admins.

---

## 12. Event System & Audit Trail

### Domain Event Bus
An in-process typed event emitter with strongly-typed event payloads and **dead letter queue with retry persistence**. Events are fired on every significant state change:

| Event | When Fired |
|---|---|
| `node.status_changed` | Node status updated (any transition) |
| `node.context_changed` | Node title, context, or URL updated |
| `node.owner_changed` | Node reassigned to different owner |
| `dependency.created` | New edge created (proactive or blocking) |
| `dependency.resolved` | Blocker completed, edge auto-fulfilled |
| `dependency.ack_required` | Blocker completed, acknowledgment needed |
| `dependency.ack_received` | Dependent acknowledged completion |

Handlers run asynchronously via `Promise.allSettled`. All handlers are **named** (for retry identification). If a handler fails:

1. The error is logged to console
2. A `FailedEventEntry` (with a unique UUID) is added to the **in-memory dead letter queue**
3. The failed event is **persisted to the `failed_events` database table** for durability
4. A **retry sweep** runs every 60 seconds with **exponential backoff** (1min, 2min, 4min) and a **reentrancy guard** to prevent concurrent sweeps
5. After 3 failed retries, the event is **abandoned** (logged as ABANDONED, kept in DB for forensics)
6. Successful retries remove the entry from the queue (matched by UUID) and mark it `resolved` in the DB

The retry sweep is started on server boot (`eventBus.startRetrySweep()`) and stopped on graceful shutdown.

The primary operation is **never blocked** by handler failures — the dead letter queue is a background recovery mechanism.

### Impact Events (Audit Trail)
Every state change is logged to the `impact_events` table with:
- Which node was affected
- The node's version at time of event
- Event type (e.g., `status_changed`, `dependency_created`)
- Old value (JSONB)
- New value (JSONB)
- Who performed the action (`actor_id`)

This table is append-only and immutable — it provides a complete audit trail for compliance and debugging.

### Failed Events Table (Dead Letter Queue)
Persisted dead letter queue for event bus handler failures:
| Column | Type | Purpose |
|---|---|---|
| `id` | UUID | Primary key |
| `event_type` | VARCHAR(60) | Domain event type that failed |
| `payload` | JSONB | Full serialized event payload |
| `error_message` | TEXT | Error description from the handler |
| `retry_count` | INT | Number of retry attempts made |
| `max_retries` | INT | Maximum retry attempts allowed (default: 3) |
| `next_retry_at` | TIMESTAMPTZ | When the next retry is scheduled |
| `resolved_at` | TIMESTAMPTZ | Set when retried successfully or abandoned |

---

## 13. API Reference

All endpoints are prefixed with `/api` and require JWT authentication unless noted.

### Authentication
| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/register` | No | Create account. Body: `{ email, name, password, teamId?, timezone? }` |
| `POST` | `/auth/login` | No | Login. Body: `{ email, password }`. Returns `{ user, token }` |
| `GET` | `/auth/me` | Yes | Get current user from JWT |
| `GET` | `/users` | Yes | List users (paginated). Query: `?limit=N&offset=N` (default limit 100). Returns `{ users, total }` |

### Projects
All project routes require JWT auth. Routes that access a specific project enforce **authorization**: `GET /:id` requires membership (`isProjectMember`); `PATCH /:id/settings` requires ownership (`isProjectOwner`); `POST /:id/members` and `GET /:id/members` require membership. Returns 403 Forbidden if unauthorized.

| Method | Path | Description |
|---|---|---|
| `POST` | `/projects` | Create project. Uses `safeParse` validation. Auto-creates root node + owner membership |
| `GET` | `/projects` | List projects for current user |
| `GET` | `/projects/:id` | Get project details (requires membership) |
| `PATCH` | `/projects/:id/settings` | Update enforcement toggles (requires ownership) |
| `POST` | `/projects/:id/members` | Add user to project (requires membership, validates project exists) |
| `GET` | `/projects/:id/members` | List project members (requires membership) |

### Nodes
| Method | Path | Description |
|---|---|---|
| `POST` | `/nodes` | Create node. Validates hierarchy (stream→root, task→stream) |
| `GET` | `/nodes/:id` | Get single node |
| `GET` | `/projects/:projectId/nodes` | List all nodes in project |
| `GET` | `/nodes/:id/children` | Get direct children |
| `PATCH` | `/nodes/:id` | Update title, context, url, owner, team |
| `PATCH` | `/nodes/:id/status` | Change status. **Only allows: `not_started`, `in_progress`, `done`**. Optional `version` field for **optimistic concurrency** — returns 409 Conflict on version mismatch |
| `GET` | `/my/nodes` | Get all nodes owned by current user |

### Edges (Dependencies)
| Method | Path | Description |
|---|---|---|
| `POST` | `/edges` | Create proactive (planned) dependency. Body: `{ fromNodeId, toNodeId }` |
| `POST` | `/edges/block` | **Blocking-as-creation**. Body: `{ blockedNodeId, blockerNodeId }` |
| `POST` | `/edges/:id/ack` | Acknowledge completion ("Got it") |
| `POST` | `/edges/:id/reject` | Reject completion ("Still blocked") — increments version, logs impact event, re-notifies |
| `PATCH` | `/edges/:id/blocker` | **Change blocker** — reassign edge to different node. Body: `{ newBlockerNodeId }` |
| `GET` | `/edges/stale` | Get stale pending edges. Query: `?projectId=uuid` (optional, validated as UUID format) |
| `GET` | `/nodes/:id/edges/outgoing` | Edges where node depends on others |
| `GET` | `/nodes/:id/edges/incoming` | Edges where others depend on node |
| `DELETE` | `/edges/:id` | Remove dependency edge |

### Views (Computed Projections)
| Method | Path | Description |
|---|---|---|
| `GET` | `/views/my-blockers` | My Blockers with root-blocker chains. Query: `?maxDepth=N` (optional, validated as finite non-negative integer) |
| `GET` | `/views/waiting-on-me` | Waiting on Me with downstream counts. Query: `?maxDepth=N` (optional, validated as finite non-negative integer) |
| `GET` | `/views/project-health/:projectId` | Full project tree with effective status |

### Notifications
| Method | Path | Description |
|---|---|---|
| `GET` | `/notifications/unread` | Unread notifications (max 50) |
| `GET` | `/notifications` | Recent notifications (max 20) |
| `PATCH` | `/notifications/:id/read` | Mark one notification as read (returns 404 if not owned by user) |
| `POST` | `/notifications/read-all` | Mark all notifications as read |

### Teams
| Method | Path | Description |
|---|---|---|
| `POST` | `/teams` | Create team |
| `GET` | `/teams` | List all teams |
| `GET` | `/teams/:id` | Get team details |
| `PATCH` | `/teams/:id` | Update team |

### Health Check
| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Server health check |

### Metrics (Instrumentation)
| Method | Path | Description |
|---|---|---|
| `GET` | `/metrics` | Platform-wide adoption, graph health, and operational velocity metrics |

---

## 14. Frontend Architecture

### Tech Stack
- **React 19** with TypeScript
- **Vite 5** for development and builds
- **react-window** for tree virtualization (large project health views)
- **No UI framework** — inline styles for zero-dependency styling
- **No router** — single-page with view state managed via React state

### Component Structure
```
client/src/
├── App.tsx                    # Root: auth check → LoginPage or Layout
├── main.tsx                   # Entry: renders App in StrictMode
├── index.css                  # Global reset styles
├── types/index.ts             # Shared TypeScript interfaces
├── services/api.ts            # HTTP client with JWT auth
├── hooks/
│   ├── useAuth.tsx            # AuthContext provider + hook
│   └── useFetch.ts            # Generic data fetching with loading/error
├── components/
│   ├── Layout.tsx             # Sidebar nav + notification panel
│   └── MarkBlockedModal.tsx   # Blocking-as-creation dialog
└── views/
    ├── LoginPage.tsx          # Login form (pre-filled with demo creds)
    ├── MyBlockersView.tsx     # My Blockers view
    ├── WaitingOnMeView.tsx    # Waiting on Me view
    └── ProjectHealthView.tsx  # Project Health tree view
```

### Auth Flow
1. On load, `useAuth` checks `localStorage` for existing JWT token
2. If token exists, calls `GET /auth/me` to validate and load user
3. If no token or invalid, shows `LoginPage`
4. On login, token stored in `localStorage`, user set in React context
5. All API calls auto-attach `Authorization: Bearer <token>` header

### Navigation
Sidebar with three core views under "COORDINATION VIEWS":
- 🔴 **My Blockers** — "What am I waiting on?"
- 🟡 **Waiting on Me** — "Who needs my work?"
- 🟢 **Project Health** — "Full project view"

Active view is highlighted. View switching is instant (client-side state).

### Accessibility & UX
- Login form uses semantic `<label>` elements with `htmlFor`/`id` pairing, `autoComplete` hints, and `aria-label`/`aria-describedby` attributes
- Links have visible underline styling and `:focus-visible` outlines (`2px solid #3498db`) for keyboard navigation
- Status color lookups include fallback values for defensive rendering
- `useFetch` hook guards against race conditions (stale requests) and unmount-after-fetch memory leaks via `requestIdRef` tracking
- API client handles 204 No Content and empty response bodies gracefully

### Notification Panel
- Bell icon in top bar with unread count badge
- Click opens dropdown with notification list
- Each notification shows title, body, and relative timestamp
- "Mark all read" button at top

---

## 15. Demo Scenario

The seed data creates a realistic cross-team project: **"Walmart Campaign Revamp Q3"**

### Teams & Users
| User | Email | Team | Password |
|---|---|---|---|
| Alice Chen | alice@example.com | Frontend | password123 |
| Bob Kumar | bob@example.com | Backend | password123 |
| Charlie Patel | charlie@example.com | Data Engineering | password123 |
| Diana Ross | diana@example.com | QA | password123 |

### Work Breakdown
```
Walmart Campaign Revamp Q3
├── Campaign UI (Alice, Frontend)
│   ├── Login Page [BLOCKED]
│   ├── Campaign Dashboard [not started]
│   └── Campaign Creation Form [in progress]
├── Campaign API (Bob, Backend)
│   ├── API Contract Definition [in progress]
│   ├── API Implementation [not started]
│   └── Auth Service Integration [done ✓]
├── Data Pipeline (Charlie, Data Engineering)
│   ├── Campaign Schema Design [in progress]
│   ├── ETL Pipeline [not started]
│   └── Data Validation Rules [not started]
└── Testing (Diana, QA)
    ├── Integration Tests [not started]
    └── E2E Tests [not started]
```

### Dependency Graph
```
Login Page ──[ACTIVE BLOCKER]──▶ API Contract (Alice blocked by Bob)
Campaign Dashboard ──[planned]──▶ API Contract
API Implementation ──[planned]──▶ Schema Design (Bob depends on Charlie)
Integration Tests ──[planned]──▶ API Implementation (Diana depends on Bob)
E2E Tests ──[planned]──▶ Campaign Dashboard
ETL Pipeline ──[planned]──▶ Schema Design (Charlie internal)
```

### Cross-Team Dependency Chain
The most interesting chain: **Integration Tests → API Implementation → Schema Design** (QA → Backend → Data Eng). If you log in as Diana and check "My Blockers", you'll see this full transitive chain — the root cause of any delay is Charlie's Schema Design, even though Diana's direct dependency is on Bob.

---

## 16. Technical Architecture

### Server
- **Runtime:** Node.js with TypeScript
- **Framework:** Fastify v5
- **Database:** PostgreSQL with `pg` driver
- **Auth:** `@fastify/jwt` (JWT tokens)
- **Validation:** Zod schemas on all endpoints
- **Password hashing:** bcryptjs (10 rounds)
- **Scheduling:** `cron` package for daily digest
- **Architecture:** Modular — each feature domain (`auth`, `nodes`, `edges`, `projects`, `views`, `notifications`) is a self-contained module with service + routes

### Key Technical Decisions
| Decision | Rationale |
|---|---|
| **Closure table** for hierarchy | O(1) ancestor/descendant queries without recursive SQL at read time |
| **Recursive CTE** for cycle detection | Runs in PostgreSQL, not in application code — atomic with edge creation |
| **Recursive CTE** for root-blocker chain | Configurable depth-limited transitive traversal (default 20, per-project `maxDependencyDepth` or `?maxDepth=` query param) |
| **Recursive CTE** for downstream count | Depth-limited blast radius computation stays in the database |
| **Version counter** on nodes | Enables optimistic concurrency control — `changeNodeStatus()` accepts optional `expectedVersion`, returns 409 on mismatch |
| **`SELECT ... FOR UPDATE`** on edges | Prevents race conditions during blocking-as-creation |
| **In-process event bus with dead letter queue** | Named handlers, exponential backoff retry (3 attempts), failed events persisted to `failed_events` table for durability |
| **Effective status computed on read** | Single source of truth — never stale, no sync bugs |
| **Append-only impact events** | Immutable audit trail with full before/after state |
| **Edge state machine validation** | `validateEdgeTransition()` + DB CHECK constraint prevent illegal mode×status combinations |
| **Partial indexes on active edges** | `WHERE status IN ('unresolved', 'ack_pending')` — CTE queries only scan live edges, not historical |
| **Constant-time credential verification** | `bcrypt.compare()` runs against a dummy hash even for non-existent users, preventing timing-based user enumeration |
| **JWT secret fail-fast in production** | Server throws on startup if `JWT_SECRET` env var is missing in production — only falls back to a default in dev/test |
| **Custom error classes** | `ConflictError` (409) and `ForbiddenTransitionError` (422) in `server/src/utils/errors.ts` for typed error handling in routes |
| **Sliding-window pool error handling** | Database pool errors use a 5-errors-in-60s threshold before triggering process exit, preventing single transient errors from crashing the server |
| **Graceful shutdown hardening** | Server shutdown uses `Promise.allSettled` with a 5-second hard timeout (`setTimeout` + `unref()`) to prevent hanging on exit |
| **Cross-project hierarchy validation** | `createNode()` validates that the parent node belongs to the same project, preventing cross-project hierarchy corruption |

### Database Indexes (Performance)
Migrations 002 and 003 add targeted indexes for the most performance-critical queries:

| Index | Columns | Filter | Used By |
|---|---|---|---|
| `idx_edges_from_active` | `from_node_id` | `status IN ('unresolved', 'ack_pending')` | Cycle detection CTE, auto-unblock check |
| `idx_edges_to_active` | `to_node_id` | `status IN ('unresolved', 'ack_pending')` | Resolution queries, blocker chain CTE |
| `idx_edges_from_mode_active` | `from_node_id, mode` | `status IN ('unresolved', 'ack_pending')` | "Any remaining active blockers?" check |
| `idx_impact_events_node` | `node_id, created_at DESC` | — | Audit trail queries by node |
| `idx_edges_pending_mode_fulfilled_status` | `resolved_at` | `mode='pending' AND status='fulfilled' AND archived_at IS NULL` | Archive cron (fulfilled edge cleanup) |
| `idx_impact_events_created_range` | `created_at, node_id` | — | Partition-ready covering index for audit queries |
| `idx_failed_events_pending` | `next_retry_at` | `resolved_at IS NULL AND retry_count < max_retries` | Event bus retry sweep |

These partial indexes keep the index small as the `dependency_edges` table accumulates `fulfilled`/`acknowledged` history rows over time.

### Monorepo Structure
```
ripple/
├── package.json          # Root scripts (dev, build, db:migrate, db:seed)
├── server/
│   ├── package.json      # Server dependencies
│   ├── tsconfig.json     # TypeScript config (NodeNext modules)
│   └── src/              # Server source code
└── client/
    ├── package.json      # Client dependencies
    ├── tsconfig.json     # TypeScript config (bundler modules)
    ├── vite.config.ts    # Vite config with API proxy
    └── src/              # Client source code
```

### Development
```bash
npm run dev              # Starts both server (:3001) and client (:5173)
npm run db:migrate       # Run PostgreSQL migrations
npm run db:seed          # Load demo data
```

The Vite dev server proxies `/api` requests to the Fastify server at `localhost:3001`.

---

## 17. Instrumentation & Metrics

Before Phase 2 work begins, Ripple needs data on whether the product is delivering value. The `GET /api/metrics` endpoint returns a single JSON payload with three categories of signals:

### Adoption Signals
| Metric | What It Tells You |
|---|---|
| `totalNodes` / `totalEdges` | Raw scale of usage |
| `pctNodesWithDependency` | **Key indicator.** If < 40% of tasks have at least one dependency, the product may not be delivering value. Teams might be creating nodes but not connecting them — which means the graph is empty and Ripple is just a task list. |
| `weeklyActiveUsers` | Are people coming back? |
| `avgDailyActiveUsersPerProject` | Per-project engagement density |

### Graph Health
| Metric | What It Tells You |
|---|---|
| `pctStalePendingEdges` | Hygiene indicator. If stale pending edges accumulate (> 30%), teams are creating planned dependencies but never acting on them. The graph becomes planning archaeology. |
| `pctDiscrepancyNodes` | How many nodes say `in_progress` but have unresolved active blockers? High % = people ignoring the dependency signals. |
| `avgDependencyDepth` | Average blocker chain length, computed via a recursive CTE that traverses transitive `active_blocker` chains. If this creeps above 3–4, the project has deep transitive chains that may surprise teams. |

### Operational Velocity
| Metric | What It Tells You |
|---|---|
| `avgBlockedDurationHours` | How long do nodes stay blocked? Long durations = slow coordination. |
| `avgAckTimeHours` | How quickly do dependents acknowledge completions? If consistently > 24h, the ack flow may be adding friction without value. |
| `activeUnresolvedBlockers` | Current operational load — how many active blockers exist right now. |
| `currentlyBlockedNodes` | How many nodes are stuck. |

### Interpreting the Data
After 2 weeks of usage, check these thresholds:

| Signal | Healthy | Warning |
|---|---|---|
| `pctNodesWithDependency` | > 40% | < 40% — product may not be needed, or UX friction is preventing edge creation |
| `pctStalePendingEdges` | < 20% | > 30% — teams aren't maintaining their dependency graph |
| `pctDiscrepancyNodes` | < 10% | > 20% — people are ignoring blocker signals |
| `avgBlockedDurationHours` | < 72h | > 168h (1 week) — blockers are not being resolved |
| `avgAckTimeHours` | < 24h | > 48h — ack flow may be unnecessary, consider disabling |

If the warning signals fire, the issue is likely **UX friction, not engineering** — focus on reducing the cost of creating and resolving edges.

---

## 18. Implemented Scaling Improvements

All Phase 2 scaling improvements have been implemented. This section documents the current state of each.

### 18.1 Configurable Depth-Limited Blast Radius ✅

**Implementation:** Recursive CTEs for root-blocker chains and downstream counts now accept a configurable `maxDepth` parameter (default 20). This is controllable via:
- Per-project `maxDependencyDepth` setting (stored in `projects` table)
- `?maxDepth=N` query parameter on `/views/my-blockers` and `/views/waiting-on-me`

Both `traceRootBlockerChain()` and `countTransitiveDownstream()` pass the depth limit into the CTE's `WHERE` clause, preventing unbounded recursion.

### 18.2 Optimistic Concurrency Control ✅

**Implementation:** `changeNodeStatus()` now accepts an optional `expectedVersion` parameter. If provided:
- The service compares the node's current `version` against `expectedVersion`
- On mismatch, throws a 409 Conflict error with an explanatory message
- The client receives `{ error: "Version conflict: expected X, found Y. The node was modified by another request. Please refresh and retry." }`

The status change route (`PATCH /nodes/:id/status`) accepts `{ status, version? }` in the request body. This enables lock-free optimistic concurrency — clients include their last-known version and are told to retry on conflict.

### 18.3 Fulfilled Edge Auto-Archive ✅

**Implementation:** `archiveFulfilledEdges(thresholdDays)` sets `archived_at = now()` on `pending` edges that are:
- Status = `fulfilled`
- `resolved_at` older than `thresholdDays` (default 30)
- Not already archived

A daily cron job runs at 02:00 UTC, archiving fulfilled pending edges that have been sitting for over 30 days. This keeps the active graph clean while preserving audit history. The `archived_at` column (added in migration 003) enables soft-archival without data deletion.

### 18.4 `requireBlockerResolutionForDone` Toggle ✅

**Implementation:** New per-project toggle (default: false). When enabled:
- Before `changeNodeStatus()` allows a transition to `done`, it queries the project's `require_blocker_resolution_for_done` setting
- If true, counts unresolved `active_blocker` edges on the node
- If any exist, returns 422 with: *"Cannot mark node as done: project requires all active blockers to be resolved first."*

This is the enforcement counterpart to the "done overrides everything" philosophy. High-governance teams can opt in; the default preserves owner authority.

### 18.5 Audit Log Partitioning Prep ✅

**Implementation:** Migration 003 adds:
- Covering index `idx_impact_events_created_range` on `(created_at, node_id)` for efficient range scans
- Documentation for the full partitioning migration path (rename → create partitioned table → copy data)
- Monthly partition creation examples

PostgreSQL cannot `ALTER` an existing table to be partitioned, so the migration provides the manual steps for production. The covering index ensures query performance in the interim.

### 18.6 Event Bus Dead Letter Queue ✅

**Implementation:** The `EventBus` class now includes:
- **Named handlers** — all `eventBus.on()` calls include a handler name (e.g., `'resolveEdgesOnDone'`, `'notifyAckRequired'`)
- **In-memory dead letter queue** — failed handler executions are captured with error details
- **Database persistence** — failed events written to `failed_events` table with event type, full payload, error message, and retry metadata
- **Retry sweep** — runs every 60 seconds, retrying failed events with **exponential backoff** (1min → 2min → 4min)
- **Max 3 retries** — after 3 failures, the event is logged as ABANDONED and removed from the in-memory queue (kept in DB)
- **Success cleanup** — successful retries mark `resolved_at` in the database and remove the entry from memory

**Future:** When horizontal scaling requires cross-instance delivery, swap the in-memory queue for Redis Streams or NATS JetStream while preserving the same typed event interface.

### 18.7 Tree Virtualization ✅

**Implementation:** `ProjectHealthView` now uses `react-window` (`FixedSizeList`) for large trees:
- **Threshold:** Virtualization activates when >100 visible rows (after expand/collapse)
- **Below threshold:** Standard DOM rendering for simplicity
- **Expand/collapse state:** Managed at the parent level via `Set<nodeId>` (not per-component `useState`), compatible with virtualized rendering
- **Flat row model:** Tree is flattened to `FlatRow[]` respecting expand/collapse state; `react-window` renders only visible rows
- **Auto-expand:** All nodes auto-expand on initial data load
- **Container height:** Measured via `ResizeObserver` for responsive virtualized list sizing
- **Row indicator:** Shows "Showing N rows (virtualized)" below the tree when virtualization is active
