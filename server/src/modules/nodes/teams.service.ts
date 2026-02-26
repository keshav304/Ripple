import { query } from '../../db/index.js';

export interface TeamRow {
  id: string;
  name: string;
  timezone: string;
  created_at: Date;
  updated_at: Date;
}

export interface Team {
  id: string;
  name: string;
  timezone: string;
  createdAt: Date;
}

function toTeam(row: TeamRow): Team {
  return { id: row.id, name: row.name, timezone: row.timezone, createdAt: row.created_at };
}

export async function createTeam(name: string, timezone: string = 'UTC'): Promise<Team> {
  const { rows } = await query<TeamRow>(
    'INSERT INTO teams (name, timezone) VALUES ($1, $2) RETURNING *',
    [name, timezone]
  );
  return toTeam(rows[0]);
}

export async function getTeam(id: string): Promise<Team | null> {
  const { rows } = await query<TeamRow>('SELECT * FROM teams WHERE id = $1', [id]);
  return rows.length ? toTeam(rows[0]) : null;
}

export async function listTeams(): Promise<Team[]> {
  const { rows } = await query<TeamRow>('SELECT * FROM teams ORDER BY name');
  return rows.map(toTeam);
}

export async function updateTeam(id: string, data: Partial<Pick<Team, 'name' | 'timezone'>>): Promise<Team | null> {
  const fields: string[] = [];
  const values: any[] = [];
  let idx = 1;

  if (data.name !== undefined) { fields.push(`name = $${idx++}`); values.push(data.name); }
  if (data.timezone !== undefined) { fields.push(`timezone = $${idx++}`); values.push(data.timezone); }
  if (fields.length === 0) return getTeam(id);

  fields.push(`updated_at = now()`);
  values.push(id);

  const { rows } = await query<TeamRow>(
    `UPDATE teams SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
    values
  );
  return rows.length ? toTeam(rows[0]) : null;
}
