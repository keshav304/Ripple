import { query } from '../../db/index.js';
import bcrypt from 'bcryptjs';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password: string;
  team_id: string | null;
  timezone: string;
  created_at: Date;
  updated_at: Date;
}

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  teamId: string | null;
  timezone: string;
}

function toSafeUser(row: UserRow): SafeUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    teamId: row.team_id,
    timezone: row.timezone,
  };
}

export async function createUser(
  email: string,
  name: string,
  password: string,
  teamId?: string,
  timezone?: string
): Promise<SafeUser> {
  const hash = await bcrypt.hash(password, 10);
  const { rows } = await query<UserRow>(
    `INSERT INTO users (email, name, password, team_id, timezone)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [email, name, hash, teamId || null, timezone || 'UTC']
  );
  return toSafeUser(rows[0]);
}

export async function verifyCredentials(
  email: string,
  password: string
): Promise<SafeUser | null> {
  const { rows } = await query<UserRow>(
    'SELECT * FROM users WHERE email = $1',
    [email]
  );
  if (rows.length === 0) return null;

  const user = rows[0];
  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return null;

  return toSafeUser(user);
}

export async function getUserById(id: string): Promise<SafeUser | null> {
  const { rows } = await query<UserRow>(
    'SELECT * FROM users WHERE id = $1',
    [id]
  );
  if (rows.length === 0) return null;
  return toSafeUser(rows[0]);
}

export async function getUsersByTeam(teamId: string): Promise<SafeUser[]> {
  const { rows } = await query<UserRow>(
    'SELECT * FROM users WHERE team_id = $1 ORDER BY name',
    [teamId]
  );
  return rows.map(toSafeUser);
}

export async function listUsers(): Promise<SafeUser[]> {
  const { rows } = await query<UserRow>(
    'SELECT * FROM users ORDER BY name'
  );
  return rows.map(toSafeUser);
}
