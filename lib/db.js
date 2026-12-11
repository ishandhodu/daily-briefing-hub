import pg from 'pg';

// One small pool per server instance. Neon (added through Vercel's Marketplace) sets DATABASE_URL.
let pool = null;

export function databaseUrl(env = process.env) {
  return env.DATABASE_URL || env.POSTGRES_URL || '';
}

export function getPool(env = process.env) {
  if (!pool) {
    const url = databaseUrl(env);
    if (!url) throw new Error('DATABASE_URL is not set');
    pool = new pg.Pool({ connectionString: url, max: Number(env.DB_POOL_MAX) || 3 });
  }
  return pool;
}

// VEX's own tables. Better Auth creates and owns "user", "session", "account" and "verification".
export const APP_SCHEMA = `
create table if not exists vex_state (
  user_id text primary key references "user"(id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create table if not exists vex_briefing (
  user_id text not null references "user"(id) on delete cascade,
  day text not null,
  input_hash text not null,
  payload jsonb not null,
  model_calls integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);
create table if not exists vex_usage (
  user_id text not null references "user"(id) on delete cascade,
  day text not null,
  model_calls integer not null default 0,
  primary key (user_id, day)
);
create table if not exists vex_connection (
  user_id text not null references "user"(id) on delete cascade,
  provider text not null,
  token text not null,
  label text,
  created_at timestamptz not null default now(),
  primary key (user_id, provider)
);
`;
