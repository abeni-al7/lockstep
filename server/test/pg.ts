import { execFileSync } from 'node:child_process'
import postgres from 'postgres'

/** A throwaway Postgres in Docker, set up like the hosted sandbox. Set
 * LOCKSTEP_TEST_ADMIN_URL to use an existing server instead. */
const NAME = 'lockstep-test-pg'
const PORT = 55432
const IMAGE = process.env.LOCKSTEP_TEST_IMAGE ?? 'postgres:17-alpine'

export async function startPostgres(): Promise<{ sandboxUrl: string; stop: () => void }> {
  let admin = process.env.LOCKSTEP_TEST_ADMIN_URL
  let stop = () => {}
  if (!admin) {
    try {
      execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' })
    } catch {}
    execFileSync('docker', ['run', '-d', '--rm', '--name', NAME, '-p', `127.0.0.1:${PORT}:5432`, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_DB=lockstep', IMAGE], { stdio: 'ignore' })
    admin = `postgres://postgres:test@127.0.0.1:${PORT}/lockstep`
    stop = () => execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' })
  }
  const sql = postgres(admin, { max: 1, onnotice: () => {} })
  for (let i = 0; ; i++) {
    try {
      await sql`select 1`
      break
    } catch (e) {
      if (i > 60) throw e
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  await sql.unsafe(`drop role if exists lockstep_sandbox`).catch(() => {})
  await sql.unsafe(`create role lockstep_sandbox login password 'sandbox' nosuperuser nocreatedb nocreaterole noinherit connection limit 6`)
  await sql.unsafe(`grant connect, create on database lockstep to lockstep_sandbox`)
  await sql.unsafe(`revoke all on schema public from public`)
  await sql.unsafe(`alter role lockstep_sandbox set statement_timeout = '5s'`)
  await sql.unsafe(`alter role lockstep_sandbox set search_path = ''`)
  await sql.end()
  const u = new URL(admin)
  u.username = 'lockstep_sandbox'
  u.password = 'sandbox'
  return { sandboxUrl: u.toString(), stop }
}
