import { query, transaction } from '../../db/index.js';
import { createNode } from '../nodes/nodes.service.js';

export interface ProjectRow {
  id: string;
  name: string;
  context: string | null;
  owner_id: string;
  require_dependent_ack: boolean;
  prevent_premature_start: boolean;
  require_blocker_resolution_for_done: boolean;
  max_dependency_depth: number;
  created_at: Date;
  updated_at: Date;
}

export interface Project {
  id: string;
  name: string;
  context: string | null;
  ownerId: string;
  requireDependentAck: boolean;
  preventPrematureStart: boolean;
  requireBlockerResolutionForDone: boolean;
  maxDependencyDepth: number;
  createdAt: Date;
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    context: row.context,
    ownerId: row.owner_id,
    requireDependentAck: row.require_dependent_ack,
    preventPrematureStart: row.prevent_premature_start,
    requireBlockerResolutionForDone: row.require_blocker_resolution_for_done,
    maxDependencyDepth: row.max_dependency_depth,
    createdAt: row.created_at,
  };
}

export interface CreateProjectInput {
  name: string;
  context?: string;
  ownerId: string;
  requireDependentAck?: boolean;
  preventPrematureStart?: boolean;
  requireBlockerResolutionForDone?: boolean;
  maxDependencyDepth?: number;
}

export async function createProject(input: CreateProjectInput): Promise<{ project: Project; rootNodeId: string }> {
  return transaction(async (client) => {
    // Create project
    const { rows } = await client.query<ProjectRow>(
      `INSERT INTO projects (name, context, owner_id, require_dependent_ack, prevent_premature_start, require_blocker_resolution_for_done, max_dependency_depth)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        input.name,
        input.context || null,
        input.ownerId,
        input.requireDependentAck || false,
        input.preventPrematureStart || false,
        input.requireBlockerResolutionForDone || false,
        input.maxDependencyDepth ?? 20,
      ]
    );
    const project = rows[0];

    // Add owner as admin member
    await client.query(
      'INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3)',
      [project.id, input.ownerId, 'admin']
    );

    // Create root node for the project (using same transaction client)
    const rootNode = await createNode({
      title: input.name,
      context: input.context,
      nodeType: 'project_root',
      projectId: project.id,
      ownerId: input.ownerId,
    }, client);

    return { project: toProject(project), rootNodeId: rootNode.id };
  });
}

export async function getProject(id: string): Promise<Project | null> {
  const { rows } = await query<ProjectRow>('SELECT * FROM projects WHERE id = $1', [id]);
  return rows.length ? toProject(rows[0]) : null;
}

export async function listProjects(userId: string): Promise<Project[]> {
  const { rows } = await query<ProjectRow>(
    `SELECT p.* FROM projects p
     JOIN project_members pm ON pm.project_id = p.id
     WHERE pm.user_id = $1
     ORDER BY p.created_at DESC`,
    [userId]
  );
  return rows.map(toProject);
}

export async function updateProjectSettings(
  id: string,
  settings: {
    requireDependentAck?: boolean;
    preventPrematureStart?: boolean;
    requireBlockerResolutionForDone?: boolean;
    maxDependencyDepth?: number;
  }
): Promise<Project | null> {
  const fields: string[] = [];
  const values: any[] = [];
  let idx = 1;

  if (settings.requireDependentAck !== undefined) {
    fields.push(`require_dependent_ack = $${idx++}`);
    values.push(settings.requireDependentAck);
  }
  if (settings.preventPrematureStart !== undefined) {
    fields.push(`prevent_premature_start = $${idx++}`);
    values.push(settings.preventPrematureStart);
  }
  if (settings.requireBlockerResolutionForDone !== undefined) {
    fields.push(`require_blocker_resolution_for_done = $${idx++}`);
    values.push(settings.requireBlockerResolutionForDone);
  }
  if (settings.maxDependencyDepth !== undefined) {
    fields.push(`max_dependency_depth = $${idx++}`);
    values.push(settings.maxDependencyDepth);
  }
  if (fields.length === 0) return getProject(id);

  fields.push('updated_at = now()');
  values.push(id);

  const { rows } = await query<ProjectRow>(
    `UPDATE projects SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
    values
  );
  return rows.length ? toProject(rows[0]) : null;
}

export async function addProjectMember(projectId: string, userId: string, role: string = 'member'): Promise<void> {
  await query(
    `INSERT INTO project_members (project_id, user_id, role)
     VALUES ($1, $2, $3)
     ON CONFLICT (project_id, user_id) DO UPDATE SET role = $3`,
    [projectId, userId, role]
  );
}

export async function getProjectMembers(projectId: string): Promise<{ userId: string; role: string }[]> {
  const { rows } = await query<{ user_id: string; role: string }>(
    'SELECT user_id, role FROM project_members WHERE project_id = $1',
    [projectId]
  );
  return rows.map(r => ({ userId: r.user_id, role: r.role }));
}

export async function isProjectMember(projectId: string, userId: string): Promise<boolean> {
  const { rows } = await query<{ exists: boolean }>(
    'SELECT EXISTS(SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2) AS exists',
    [projectId, userId]
  );
  return rows[0].exists;
}

export async function isProjectOwner(projectId: string, userId: string): Promise<boolean> {
  const { rows } = await query<{ exists: boolean }>(
    'SELECT EXISTS(SELECT 1 FROM projects WHERE id = $1 AND owner_id = $2) AS exists',
    [projectId, userId]
  );
  return rows[0].exists;
}
