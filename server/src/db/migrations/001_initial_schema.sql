-- Ripple Phase 1 Schema
-- Dependency Intelligence & Coordination Platform
-- ================================================
-- Design principles:
--   1. Nodes are the atomic work unit (lightweight: title + context + url)
--   2. Hierarchy is a strict tree (parent_id), materialized via closure table
--   3. Dependencies are a DAG (no cycles in 'blocks' edges)
--   4. Effective status is computed on read, not stored
--   5. Version counter on every node for future cache invalidation
--   6. Impact events are append-only (immutable audit log)
--   7. All timestamps in UTC

-- ============================================================
-- Extensions
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";  -- for gen_random_uuid()

-- ============================================================
-- TEAMS
-- ============================================================
CREATE TABLE teams (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(120) NOT NULL,
  timezone    VARCHAR(60) NOT NULL DEFAULT 'UTC',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================
-- USERS
-- ============================================================
CREATE TABLE users (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       VARCHAR(255) NOT NULL UNIQUE,
  name        VARCHAR(120) NOT NULL,
  password    VARCHAR(255) NOT NULL,  -- bcrypt hash
  team_id     UUID REFERENCES teams(id) ON DELETE SET NULL,
  timezone    VARCHAR(60) NOT NULL DEFAULT 'UTC',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_team ON users(team_id);

-- ============================================================
-- PROJECTS
-- ============================================================
CREATE TABLE projects (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        VARCHAR(120) NOT NULL,
  context     VARCHAR(300),
  owner_id    UUID NOT NULL REFERENCES users(id),
  
  -- Enforcement toggles (opt-in strictness dial)
  require_dependent_ack   BOOLEAN NOT NULL DEFAULT false,
  prevent_premature_start BOOLEAN NOT NULL DEFAULT false,
  -- require_blocker_selection is always on (core product behavior, not a toggle)

  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_projects_owner ON projects(owner_id);

-- ============================================================
-- PROJECT MEMBERS (join table)
-- ============================================================
CREATE TABLE project_members (
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        VARCHAR(20) NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);

-- ============================================================
-- WORK NODES
-- ============================================================
-- Node types: project_root, stream, task
-- Hierarchy: project_root → stream → task (max 3 levels)
-- Status: not_started, in_progress, blocked, done
--
-- NOTE: 'blocked' status can only be set via the blocking-as-creation flow
-- which simultaneously creates a dependency edge.
-- ============================================================
CREATE TABLE nodes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       VARCHAR(120) NOT NULL,
  context     VARCHAR(300),       -- sticky-note context, not a document
  url         VARCHAR(2048),      -- single optional external reference
  
  node_type   VARCHAR(20) NOT NULL CHECK (node_type IN ('project_root', 'stream', 'task')),
  status      VARCHAR(20) NOT NULL DEFAULT 'not_started'
                CHECK (status IN ('not_started', 'in_progress', 'blocked', 'done')),
  
  -- Hierarchy (strict tree)
  project_id  UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id   UUID REFERENCES nodes(id) ON DELETE CASCADE,
  
  -- Ownership
  owner_id    UUID NOT NULL REFERENCES users(id),
  team_id     UUID REFERENCES teams(id),
  
  -- Version counter for cache invalidation
  version     BIGINT NOT NULL DEFAULT 1,
  
  -- Staleness tracking
  status_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_nodes_project ON nodes(project_id);
CREATE INDEX idx_nodes_parent ON nodes(parent_id);
CREATE INDEX idx_nodes_owner ON nodes(owner_id);
CREATE INDEX idx_nodes_team ON nodes(team_id);
CREATE INDEX idx_nodes_status ON nodes(status);
CREATE INDEX idx_nodes_status_changed ON nodes(status_changed_at);

-- ============================================================
-- NODE CLOSURE TABLE (materialized hierarchy for fast traversal)
-- ============================================================
-- Maintained on insert/update/delete of nodes.
-- ancestor_id = descendant_id with depth=0 for self-reference.
-- ============================================================
CREATE TABLE node_closure (
  ancestor_id   UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  descendant_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  depth         INT NOT NULL DEFAULT 0,
  PRIMARY KEY (ancestor_id, descendant_id)
);

CREATE INDEX idx_closure_descendant ON node_closure(descendant_id);
CREATE INDEX idx_closure_depth ON node_closure(depth);

-- ============================================================
-- DEPENDENCY EDGES
-- ============================================================
-- from_node_id DEPENDS ON to_node_id
-- i.e., to_node_id blocks from_node_id
-- 
-- mode:
--   'pending'        — proactive/planned dependency (created during planning)
--   'active_blocker' — real friction (created via blocking-as-creation flow)
--
-- status:
--   'unresolved' — dependency not yet fulfilled
--   'fulfilled'  — to_node completed (auto-set when to_node → done)
--   'ack_pending'— to_node done, awaiting dependent acknowledgment (enforcement mode)
--   'acknowledged'— dependent confirmed receipt
--
-- One edge per (from_node_id, to_node_id) pair.
-- Reactive creation on existing pending edge promotes it to active_blocker.
-- ============================================================
CREATE TABLE dependency_edges (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_node_id  UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  to_node_id    UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  
  mode          VARCHAR(20) NOT NULL DEFAULT 'pending'
                  CHECK (mode IN ('pending', 'active_blocker')),
  status        VARCHAR(20) NOT NULL DEFAULT 'unresolved'
                  CHECK (status IN ('unresolved', 'fulfilled', 'ack_pending', 'acknowledged')),
  
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at   TIMESTAMPTZ,
  acked_at      TIMESTAMPTZ,
  
  -- Prevent duplicate edges between same pair
  UNIQUE (from_node_id, to_node_id),
  
  -- Prevent self-referential edges
  CONSTRAINT chk_dependency_no_self CHECK (from_node_id <> to_node_id)
);

-- Bidirectional indexes (both directions are core queries)
CREATE INDEX idx_edges_from ON dependency_edges(from_node_id);
CREATE INDEX idx_edges_to ON dependency_edges(to_node_id);
CREATE INDEX idx_edges_status ON dependency_edges(status);
CREATE INDEX idx_edges_mode ON dependency_edges(mode);

-- ============================================================
-- IMPACT EVENTS (append-only audit log)
-- ============================================================
CREATE TABLE impact_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  node_id       UUID REFERENCES nodes(id) ON DELETE SET NULL,
  node_version  BIGINT,  -- nullable: cleared when node_id is set NULL on node deletion
  event_type    VARCHAR(40) NOT NULL,
  -- e.g.: 'status_changed', 'dependency_created', 'dependency_resolved',
  --       'owner_changed', 'context_changed', 'ack_pending', 'ack_received'
  old_value     JSONB,
  new_value     JSONB,
  actor_id      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Clear node_version when node_id becomes NULL (e.g. after node deletion)
CREATE OR REPLACE FUNCTION clear_node_version_on_null()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.node_id IS NULL AND OLD.node_id IS NOT NULL THEN
    NEW.node_version := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_clear_node_version
  BEFORE UPDATE ON impact_events
  FOR EACH ROW
  EXECUTE FUNCTION clear_node_version_on_null();

CREATE INDEX idx_events_node ON impact_events(node_id);
CREATE INDEX idx_events_type ON impact_events(event_type);
CREATE INDEX idx_events_created ON impact_events(created_at);
CREATE INDEX idx_events_actor ON impact_events(actor_id);

-- ============================================================
-- NOTIFICATIONS (in-app, batched for digest)
-- ============================================================
CREATE TABLE notifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          VARCHAR(40) NOT NULL,
  -- e.g.: 'dependency_resolved', 'blocked_by_you', 'ack_required',
  --       'staleness_warning', 'digest'
  title         VARCHAR(200) NOT NULL,
  body          VARCHAR(500),
  reference_node_id UUID REFERENCES nodes(id) ON DELETE SET NULL,
  reference_edge_id UUID REFERENCES dependency_edges(id) ON DELETE SET NULL,
  read          BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_notifications_user ON notifications(user_id);
CREATE INDEX idx_notifications_read ON notifications(user_id, read);
CREATE INDEX idx_notifications_created ON notifications(created_at);
