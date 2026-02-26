/**
 * Seed script — creates a realistic demo scenario:
 * 
 * Project: "Walmart Campaign Revamp Q3"
 * Teams: Frontend, Backend, Data Engineering, QA
 * 
 * Stream structure:
 *   Campaign UI (Frontend) → tasks
 *   Campaign API (Backend) → tasks
 *   Data Pipeline (Data Eng) → tasks
 *   Testing (QA) → tasks
 * 
 * Dependencies:
 *   Frontend Login Page → Backend API Contract
 *   Frontend Dashboard → Backend API Contract
 *   Backend API Implementation → Data Pipeline Schema
 *   QA Integration Tests → Backend API Implementation
 *   QA Integration Tests → Frontend Dashboard
 */

import { pool, query } from './pool.js';
import bcrypt from 'bcryptjs';

async function seed() {
  console.log('Seeding database...\n');

  // ─── Clean existing data ─────────────────────────────────────
  await query('DELETE FROM notifications');
  await query('DELETE FROM impact_events');
  await query('DELETE FROM dependency_edges');
  await query('DELETE FROM node_closure');
  await query('DELETE FROM nodes');
  await query('DELETE FROM project_members');
  await query('DELETE FROM projects');
  await query('DELETE FROM users');
  await query('DELETE FROM teams');

  // ─── Teams ────────────────────────────────────────────────────
  const hash = await bcrypt.hash('password123', 10);

  const { rows: [feTeam] } = await query(
    `INSERT INTO teams (name, timezone) VALUES ('Frontend', 'America/Chicago') RETURNING id`
  );
  const { rows: [beTeam] } = await query(
    `INSERT INTO teams (name, timezone) VALUES ('Backend', 'America/Chicago') RETURNING id`
  );
  const { rows: [deTeam] } = await query(
    `INSERT INTO teams (name, timezone) VALUES ('Data Engineering', 'Asia/Kolkata') RETURNING id`
  );
  const { rows: [qaTeam] } = await query(
    `INSERT INTO teams (name, timezone) VALUES ('QA', 'Europe/London') RETURNING id`
  );

  // ─── Users ────────────────────────────────────────────────────
  const { rows: [alice] } = await query(
    `INSERT INTO users (email, name, password, team_id, timezone) 
     VALUES ('alice@example.com', 'Alice Chen', $1, $2, 'America/Chicago') RETURNING id`,
    [hash, feTeam.id]
  );
  const { rows: [bob] } = await query(
    `INSERT INTO users (email, name, password, team_id, timezone) 
     VALUES ('bob@example.com', 'Bob Kumar', $1, $2, 'America/Chicago') RETURNING id`,
    [hash, beTeam.id]
  );
  const { rows: [charlie] } = await query(
    `INSERT INTO users (email, name, password, team_id, timezone) 
     VALUES ('charlie@example.com', 'Charlie Patel', $1, $2, 'Asia/Kolkata') RETURNING id`,
    [hash, deTeam.id]
  );
  const { rows: [diana] } = await query(
    `INSERT INTO users (email, name, password, team_id, timezone) 
     VALUES ('diana@example.com', 'Diana Ross', $1, $2, 'Europe/London') RETURNING id`,
    [hash, qaTeam.id]
  );

  console.log('Users: alice, bob, charlie, diana (password: password123)');

  // ─── Project ──────────────────────────────────────────────────
  const { rows: [project] } = await query(
    `INSERT INTO projects (name, context, owner_id, require_dependent_ack, prevent_premature_start)
     VALUES ('Walmart Campaign Revamp Q3', 'Full redesign of campaign management UI + backend', $1, false, false) RETURNING id`,
    [alice.id]
  );

  await query(
    `INSERT INTO project_members (project_id, user_id, role) VALUES
     ($1, $2, 'admin'), ($1, $3, 'member'), ($1, $4, 'member'), ($1, $5, 'member')`,
    [project.id, alice.id, bob.id, charlie.id, diana.id]
  );

  // ─── Root Node ────────────────────────────────────────────────
  const { rows: [rootNode] } = await query(
    `INSERT INTO nodes (title, node_type, project_id, owner_id, team_id)
     VALUES ('Walmart Campaign Revamp Q3', 'project_root', $1, $2, NULL) RETURNING id`,
    [project.id, alice.id]
  );
  // Self-closure entry
  await query(
    `INSERT INTO node_closure (ancestor_id, descendant_id, depth) VALUES ($1, $1, 0)`,
    [rootNode.id]
  );

  // ─── Streams ──────────────────────────────────────────────────
  async function createStream(title: string, ownerId: string, teamId: string, context?: string) {
    const { rows: [node] } = await query(
      `INSERT INTO nodes (title, context, node_type, project_id, parent_id, owner_id, team_id)
       VALUES ($1, $2, 'stream', $3, $4, $5, $6) RETURNING id`,
      [title, context || null, project.id, rootNode.id, ownerId, teamId]
    );
    // Closure: self + parent chain
    await query(`INSERT INTO node_closure (ancestor_id, descendant_id, depth) VALUES ($1, $1, 0)`, [node.id]);
    await query(
      `INSERT INTO node_closure (ancestor_id, descendant_id, depth)
       SELECT ancestor_id, $1, depth + 1 FROM node_closure WHERE descendant_id = $2`,
      [node.id, rootNode.id]
    );
    return node;
  }

  const feStream = await createStream('Campaign UI', alice.id, feTeam.id, 'All frontend components for campaign management');
  const beStream = await createStream('Campaign API', bob.id, beTeam.id, 'REST API for campaign CRUD + analytics');
  const deStream = await createStream('Data Pipeline', charlie.id, deTeam.id, 'ETL for campaign performance metrics');
  const qaStream = await createStream('Testing', diana.id, qaTeam.id, 'Integration + E2E test suites');

  // ─── Tasks ────────────────────────────────────────────────────
  async function createTask(title: string, parentId: string, ownerId: string, teamId: string, status: string = 'not_started', context?: string, url?: string) {
    const { rows: [node] } = await query(
      `INSERT INTO nodes (title, context, url, node_type, project_id, parent_id, owner_id, team_id, status)
       VALUES ($1, $2, $3, 'task', $4, $5, $6, $7, $8) RETURNING id`,
      [title, context || null, url || null, project.id, parentId, ownerId, teamId, status]
    );
    await query(`INSERT INTO node_closure (ancestor_id, descendant_id, depth) VALUES ($1, $1, 0)`, [node.id]);
    await query(
      `INSERT INTO node_closure (ancestor_id, descendant_id, depth)
       SELECT ancestor_id, $1, depth + 1 FROM node_closure WHERE descendant_id = $2`,
      [node.id, parentId]
    );
    return node;
  }

  // Frontend tasks
  const loginPage = await createTask('Login Page', feStream.id, alice.id, feTeam.id, 'blocked', 'Campaign login with SSO');
  const dashboard = await createTask('Campaign Dashboard', feStream.id, alice.id, feTeam.id, 'not_started', 'Main dashboard view');
  const campaignForm = await createTask('Campaign Creation Form', feStream.id, alice.id, feTeam.id, 'in_progress', 'Form for creating new campaigns');

  // Backend tasks
  const apiContract = await createTask('API Contract / Spec', beStream.id, bob.id, beTeam.id, 'in_progress', 'OpenAPI spec for all endpoints', 'https://docs.google.com/document/d/api-spec');
  const apiImpl = await createTask('API Implementation', beStream.id, bob.id, beTeam.id, 'not_started', 'Express controllers + service layer');
  const authService = await createTask('Auth Service', beStream.id, bob.id, beTeam.id, 'done', 'JWT auth middleware');

  // Data Engineering tasks
  const schema = await createTask('Campaign Schema Design', deStream.id, charlie.id, deTeam.id, 'in_progress', 'PostgreSQL schema for campaign data');
  const etlPipeline = await createTask('ETL Pipeline', deStream.id, charlie.id, deTeam.id, 'not_started', 'Airflow DAG for metrics');
  const dataValidation = await createTask('Data Validation Rules', deStream.id, charlie.id, deTeam.id, 'not_started');

  // QA tasks
  const integrationTests = await createTask('Integration Tests', qaStream.id, diana.id, qaTeam.id, 'not_started', 'API integration test suite');
  const e2eTests = await createTask('E2E Tests', qaStream.id, diana.id, qaTeam.id, 'not_started', 'Cypress E2E for campaign flows');

  // ─── Dependencies ─────────────────────────────────────────────
  // Login Page is BLOCKED by API Contract (active blocker — real friction)
  await query(
    `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
     VALUES ($1, $2, 'active_blocker', 'unresolved')`,
    [loginPage.id, apiContract.id]
  );

  // Dashboard depends on API Contract (proactive — planned, not yet blocking)
  await query(
    `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
     VALUES ($1, $2, 'pending', 'unresolved')`,
    [dashboard.id, apiContract.id]
  );

  // API Implementation depends on Schema Design (proactive)
  await query(
    `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
     VALUES ($1, $2, 'pending', 'unresolved')`,
    [apiImpl.id, schema.id]
  );

  // Integration Tests depend on API Implementation (proactive)
  await query(
    `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
     VALUES ($1, $2, 'pending', 'unresolved')`,
    [integrationTests.id, apiImpl.id]
  );

  // E2E Tests depend on Dashboard (proactive)
  await query(
    `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
     VALUES ($1, $2, 'pending', 'unresolved')`,
    [e2eTests.id, dashboard.id]
  );

  // ETL Pipeline depends on Schema Design (proactive)
  await query(
    `INSERT INTO dependency_edges (from_node_id, to_node_id, mode, status)
     VALUES ($1, $2, 'pending', 'unresolved')`,
    [etlPipeline.id, schema.id]
  );

  console.log('\nSeeded:');
  console.log('  1 project: Walmart Campaign Revamp Q3');
  console.log('  4 teams: Frontend, Backend, Data Engineering, QA');
  console.log('  4 users: alice, bob, charlie, diana');
  console.log('  4 streams, 11 tasks');
  console.log('  6 dependency edges (1 active blocker, 5 planned)');
  console.log('\nDependency chain example:');
  console.log('  Integration Tests → API Implementation → Schema Design (cross-team chain)');
  console.log('  Login Page ← BLOCKED BY → API Contract (active friction)');
  console.log('\nDone.\n');

  await pool.end();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
