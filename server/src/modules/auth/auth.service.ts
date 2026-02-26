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

// Precomputed valid bcrypt hash for constant-time comparison when user not found.
// Generated at module load with the same cost factor (10 rounds) used for real passwords.
const DUMMY_HASH = bcrypt.hashSync('__ripple_dummy_password__', 10);

export async function verifyCredentials(
  email: string,
  password: string
): Promise<SafeUser | null> {
  const { rows } = await query<UserRow>(
    'SELECT * FROM users WHERE email = $1',
    [email]
  );
  const user = rows[0] || null;
  const passwordToCompare = user ? user.password : DUMMY_HASH;
  const valid = await bcrypt.compare(password, passwordToCompare);
  if (!user || !valid) return null;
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

export async function listUsers(limit: number = 50, offset: number = 0): Promise<{ users: SafeUser[]; total: number }> {
  const cappedLimit = Math.min(Math.max(1, limit), 100);
  const safeOffset = Math.max(0, offset);
  const [{ rows }, countResult] = await Promise.all([
    query<UserRow>(
      'SELECT * FROM users ORDER BY name LIMIT $1 OFFSET $2',
      [cappedLimit, safeOffset]
    ),
    query<{ count: string }>('SELECT count(*) FROM users'),
  ]);
  return {
    users: rows.map(toSafeUser),
    total: parseInt(countResult.rows[0].count, 10),
  };
}
