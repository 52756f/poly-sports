// poly-sports — the one PostgreSQL connection (DATABASE_URL from poly-sports/.env, sslmode=require).
import postgres from 'postgres';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL not set (load poly-sports/.env first)');

export const sql = postgres(process.env.DATABASE_URL, {
  max: 3,
  connect_timeout: 15,
  idle_timeout: 30,
  onnotice: () => {},
});

export const closeDb = () => sql.end({ timeout: 5 });
