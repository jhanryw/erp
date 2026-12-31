/**
 * Testes SQL REAIS (Postgres local descartável) da migration 202612301000.
 * Sem Postgres no PATH, a suíte é pulada. Nunca toca produção.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const has = (bin: string) => {
  try { execFileSync('which', [bin], { stdio: 'ignore' }); return true } catch { return false }
}
const HAS_PG = has('initdb') && has('pg_ctl') && has('psql')
const ENV = { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' }
const PORT = String(57000 + Math.floor(Math.random() * 900))
const MIGRATION = join(process.cwd(), 'supabase/migrations/202612301000_meta_capi_events.sql')
let dir = ''

const ARGS = (extra: string[]) => ['-h', '/tmp', '-p', PORT, '-U', 'postgres', '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...extra]
const psql = (sql: string) => execFileSync('psql', ARGS(['-At', '-c', sql]), { env: ENV, encoding: 'utf8', stdio: 'pipe' }).trim()
const migrate = () => execFileSync('psql', ARGS(['-f', MIGRATION]), { env: ENV, stdio: 'pipe' })
const psqlAsync = (sql: string) => new Promise<string>((resolve) => {
  const p = spawn('psql', ARGS(['-At', '-c', sql]), { env: ENV })
  let out = ''
  p.stdout.on('data', (d) => (out += d))
  p.on('close', () => resolve(out.trim()))
})
const insert = (sale: number, status = 'pending', source = 'history') =>
  psql(`INSERT INTO meta_capi_events(company_id, sale_id, event_id, source, status, event_time) VALUES (1, ${sale}, 'erp:1:sale:${sale}', '${source}', '${status}', now())`)

describe.skipIf(!HAS_PG)('meta_capi_events (Postgres real)', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'metacapi-'))
    execFileSync('initdb', ['-D', join(dir, 'data'), '-U', 'postgres', '-A', 'trust'], { env: ENV, stdio: 'ignore' })
    execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-o', `-p ${PORT} -k /tmp`, '-l', join(dir, 'log'), '-w', 'start'], { env: ENV, stdio: 'ignore' })
    psql(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
      CREATE TABLE companies(id int primary key); CREATE TABLE sales(id int primary key);
      CREATE FUNCTION company_integrations_touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN NEW.updated_at := now(); RETURN NEW; END';
      INSERT INTO companies VALUES (1); INSERT INTO sales SELECT generate_series(1, 100);`)
    migrate()
  }, 60_000)

  afterAll(() => {
    if (!dir) return
    execFileSync('pg_ctl', ['-D', join(dir, 'data'), '-m', 'immediate', 'stop'], { env: ENV, stdio: 'ignore' })
    rmSync(dir, { recursive: true, force: true })
  })

  it('pode ser reaplicada', () => expect(() => migrate()).not.toThrow())

  it('uma venda só tem uma linha', () => {
    insert(1, 'sent')
    expect(() => insert(1)).toThrow(/uq_meta_capi_events/)
  })

  it('anon e authenticated não leem nem reivindicam', () => {
    for (const role of ['anon', 'authenticated']) {
      expect(() => psql(`SET ROLE ${role}; SELECT * FROM meta_capi_events`)).toThrow(/permission denied/)
      expect(() => psql(`SET ROLE ${role}; SELECT * FROM rpc_meta_capi_claim(1, ARRAY['history'], 10, 'w')`)).toThrow(/permission denied/)
    }
  })

  it('claims concorrentes não pegam a mesma linha', async () => {
    for (let i = 2; i <= 41; i++) insert(i)
    const claim = (w: string) => psqlAsync(`SET ROLE service_role; SELECT sale_id FROM rpc_meta_capi_claim(1, ARRAY['history'], 30, '${w}')`)
    const results = await Promise.all([claim('a'), claim('b'), claim('c')])
    const ids = results.flatMap((r) => r.split('\n').filter(Boolean))
    expect(ids).toHaveLength(40)
    expect(new Set(ids).size).toBe(40)
  })

  it('processamento preso (reinício) volta para a fila; o recente não', () => {
    psql(`UPDATE meta_capi_events SET locked_at = now() - interval '11 minutes' WHERE sale_id = 2`)
    expect(psql(`SELECT sale_id || ':' || attempts FROM rpc_meta_capi_claim(1, ARRAY['history'], 50, 'novo')`)).toBe('2:2')
  })

  it('respeita origem, agendamento e status', () => {
    insert(50, 'pending', 'auto'); insert(51, 'skipped'); insert(52)
    psql(`UPDATE meta_capi_events SET available_at = now() + interval '1 hour' WHERE sale_id = 52`)
    expect(psql(`SELECT count(*) FROM rpc_meta_capi_claim(1, ARRAY['history'], 50, 'w')`)).toBe('0')
    expect(psql(`SELECT sale_id FROM rpc_meta_capi_claim(1, ARRAY['auto','history'], 50, 'w')`)).toBe('50')
  })
})
