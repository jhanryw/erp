/**
 * Testes SQL REAIS (Postgres local descartável) do cancelamento parcial de
 * itens de venda — migrations 202611231000 e 202611231100.
 *
 * Sobe um cluster temporário (initdb/pg_ctl/psql do PATH), cria um schema
 * mínimo com as constraints/triggers relevantes de PRODUÇÃO (saldo >= 0,
 * trigger de proteção de stock_balances) e aplica as migrations REAIS do
 * repositório. Sem Postgres local, a suíte é pulada. Nunca toca produção.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const has = (bin: string) => {
  try { execFileSync('which', [bin], { stdio: 'ignore' }); return true } catch { return false }
}
const HAS_PG = has('initdb') && has('pg_ctl') && has('psql')

const ENV = { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' }
const PORT = String(56000 + Math.floor(Math.random() * 900))
let dir = ''

const ARGS = (extra: string[]) => ['-h', '/tmp', '-p', PORT, '-d', 'postgres', '-X', '-q', '-v', 'ON_ERROR_STOP=1', ...extra]

function psql(sql: string): string {
  return execFileSync('psql', ARGS(['-At', '-c', sql]), { env: ENV, encoding: 'utf8' }).trim()
}
function psqlFile(file: string) {
  execFileSync('psql', ARGS(['-f', file]), { env: ENV, stdio: 'pipe' })
}
/** Retorna a mensagem de erro (stderr) ou null se o SQL passou. */
function psqlErr(sql: string): string | null {
  try {
    execFileSync('psql', ARGS(['-At', '-c', sql]), { env: ENV, encoding: 'utf8', stdio: 'pipe' })
    return null
  } catch (e: any) {
    return String(e.stderr ?? e.message)
  }
}
function psqlAsync(sql: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const p = spawn('psql', ARGS(['-At', '-c', sql]), { env: ENV })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    p.stderr.on('data', (d) => (out += d))
    p.on('close', (c) => resolve({ ok: c === 0, out: out.trim() }))
  })
}
const num = (sql: string) => Number(psql(sql))

const U1 = '00000000-0000-0000-0000-000000000001' // empresa 1
const U2 = '00000000-0000-0000-0000-000000000002' // empresa 2

let seq = 0
const key = () => `idem-key-${Date.now()}-${++seq}`

interface SeedItem { sku: string; qty: number; price: number; disc?: number; cost?: number; loc?: number; stock?: number; kind?: string }
interface SeedSale { items: SeedItem[]; discount?: number; shipping?: number; cashback?: number; status?: string; channel?: string | null }
interface Seeded { saleId: number; itemIds: number[]; pvIds: number[] }

/** Cria variações/estoque/venda/baixa isolados para cada teste. */
function seed(s: SeedSale): Seeded {
  const pvIds: number[] = []
  const lines: { price: number; qty: number; disc: number; cost: number; loc: number; pv: number }[] = []
  for (const it of s.items) {
    const pid = Number(psql(`INSERT INTO products(name, product_kind, company_id) VALUES ('${it.sku} produto','${it.kind ?? 'standard'}',1) RETURNING id`).split('\n')[0])
    const pv = Number(psql(`INSERT INTO product_variations(product_id, sku_variation) VALUES (${pid}, '${it.sku}-${++seq}') RETURNING id`).split('\n')[0])
    pvIds.push(pv)
    lines.push({ price: it.price, qty: it.qty, disc: it.disc ?? 0, cost: it.cost ?? 40, loc: it.loc ?? 1, pv })
    // saldo APÓS a baixa
    psql(`SET app.stock_rpc='1'; INSERT INTO stock_balances(product_variation_id, stock_location_id, quantity) VALUES (${pv}, ${it.loc ?? 1}, ${it.stock ?? 3})`)
  }
  const subtotal = lines.reduce((a, l) => a + (l.price * l.qty - l.disc), 0)
  const discount = s.discount ?? 0
  const shipping = s.shipping ?? 0
  const cashback = s.cashback ?? 0
  const total = Math.round((subtotal - discount + shipping - cashback) * 100) / 100
  const saleId = Number(psql(`INSERT INTO sales(sale_number, customer_id, status, subtotal, discount_amount, surcharge_amount, cashback_used, shipping_charged, total, sale_date, company_id, sales_channel)
    VALUES ('SNT-T-${++seq}', 7, '${s.status ?? 'paid'}', ${subtotal}, ${discount}, 0, ${cashback}, ${shipping}, ${total}, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 1, ${s.channel ? `'${s.channel}'` : 'NULL'}) RETURNING id`).split('\n')[0])
  const itemIds: number[] = []
  for (const l of lines) {
    const total_price = l.price * l.qty - l.disc
    itemIds.push(Number(psql(`INSERT INTO sale_items(sale_id, product_variation_id, quantity, unit_price, unit_cost, discount_amount, surcharge_amount, total_price)
      VALUES (${saleId}, ${l.pv}, ${l.qty}, ${l.price}, ${l.cost}, ${l.disc}, 0, ${total_price}) RETURNING id`).split('\n')[0]))
    psql(`INSERT INTO stock_movements(product_variation_id, product_id, company_id, type, quantity, previous_stock, new_stock, unit_cost, reference_id, source_location_id, movement_type, reference_type)
      SELECT ${l.pv}, product_id, 1, 'sale', -${l.qty}, ${l.qty + 3}, 3, ${l.cost}, '${saleId}', ${l.loc}, 'sale', 'sale' FROM product_variations WHERE id = ${l.pv}`)
  }
  psql(`INSERT INTO sale_payments(sale_id, net_amount) VALUES (${saleId}, ${total})`)
  return { saleId, itemIds, pvIds }
}

const items = (arr: { id: number; q: number; d?: string }[]) =>
  `$j$${JSON.stringify(arr.map((a) => ({ sale_item_id: a.id, quantity: a.q, disposition: a.d ?? 'restock_now' })))}$j$::jsonb`

const preview = (saleId: number, arr: { id: number; q: number; d?: string }[], user = U1) =>
  JSON.parse(psql(`SELECT public.rpc_preview_partial_cancel(${saleId}, '${user}', ${items(arr)})`))

const exec = (saleId: number, arr: { id: number; q: number; d?: string }[], k = key(), user = U1, reason = 'Cliente desistiu das camisolas') =>
  `SELECT public.rpc_partial_cancel_sale(${saleId}, '${user}', ${items(arr)}, '${reason}', '${k}')`
const run = (saleId: number, arr: { id: number; q: number; d?: string }[], k = key(), user = U1) =>
  JSON.parse(psql(exec(saleId, arr, k, user)))

const bal = (pv: number, loc: number) => num(`SELECT COALESCE((SELECT quantity FROM stock_balances WHERE product_variation_id=${pv} AND stock_location_id=${loc}),0)`)
const totalsOf = (r: any) => r.totals

describe.skipIf(!HAS_PG)('cancelamento parcial de itens (Postgres real)', () => {
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'pg-partial-'))
    execFileSync('initdb', ['-D', join(dir, 'd'), '-A', 'trust'], { env: ENV, stdio: 'ignore' })
    execFileSync('pg_ctl', ['-D', join(dir, 'd'), '-o', `-p ${PORT} -k /tmp`, '-l', join(dir, 'log'), '-w', 'start'], { env: ENV, stdio: 'ignore' })

    psql(`
      DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
      CREATE TABLE companies (id int PRIMARY KEY);
      INSERT INTO companies VALUES (1), (2);
      CREATE TABLE users (id uuid PRIMARY KEY, company_id int, role text);
      INSERT INTO users VALUES ('${U1}', 1, 'gerente'), ('${U2}', 2, 'gerente');
      CREATE TABLE products (id serial PRIMARY KEY, name text, product_kind text DEFAULT 'standard', company_id int);
      CREATE TABLE product_variations (id serial PRIMARY KEY, product_id int REFERENCES products(id), sku_variation text UNIQUE);
      CREATE TABLE stock_locations (id serial PRIMARY KEY, company_id int, name text, is_main_store boolean DEFAULT false);
      INSERT INTO stock_locations(company_id, name, is_main_store) VALUES (1,'Estoque Loja',true), (1,'Estoque Online',false), (2,'Loja 2',true);
      CREATE FUNCTION fn_main_store_id(p int) RETURNS int LANGUAGE sql STABLE AS $f$ SELECT id FROM stock_locations WHERE company_id = p AND is_main_store LIMIT 1 $f$;
      CREATE TABLE stock_balances (
        product_variation_id int NOT NULL REFERENCES product_variations(id),
        stock_location_id int NOT NULL REFERENCES stock_locations(id),
        quantity int NOT NULL DEFAULT 0, avg_cost numeric(10,4) NOT NULL DEFAULT 0,
        last_updated timestamptz DEFAULT now(),
        PRIMARY KEY (product_variation_id, stock_location_id),
        CONSTRAINT sb_qty_non_negative CHECK (quantity >= 0));
      CREATE FUNCTION prevent_direct_stock_balances_write() RETURNS trigger LANGUAGE plpgsql AS $f$
        BEGIN IF COALESCE(current_setting('app.stock_rpc', true), '') != '1' THEN RAISE EXCEPTION 'escrita direta em stock_balances bloqueada'; END IF; RETURN NEW; END $f$;
      CREATE TRIGGER trg_prevent_direct BEFORE INSERT OR UPDATE ON stock_balances FOR EACH ROW EXECUTE FUNCTION prevent_direct_stock_balances_write();
      CREATE TABLE stock_movements (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), product_variation_id int, product_id int, company_id int NOT NULL,
        type text CHECK (type IN ('entry','sale','return','adjust','initial')), quantity int, previous_stock int, new_stock int,
        unit_cost numeric(10,4), reference_id text, created_at timestamptz DEFAULT now(),
        source_location_id int, destination_location_id int, movement_type text, reference_type text, notes text, created_by uuid);
      CREATE TABLE sales (
        id serial PRIMARY KEY, sale_number text UNIQUE, customer_id int, status text NOT NULL DEFAULT 'paid',
        subtotal numeric(10,2) NOT NULL DEFAULT 0, discount_amount numeric(10,2) NOT NULL DEFAULT 0,
        surcharge_amount numeric(10,2) NOT NULL DEFAULT 0, cashback_used numeric(10,2) NOT NULL DEFAULT 0,
        shipping_charged numeric(10,2) NOT NULL DEFAULT 0, total numeric(10,2) NOT NULL DEFAULT 0,
        sale_date date NOT NULL DEFAULT current_date, company_id int NOT NULL, sales_channel text,
        cancelled_at timestamptz, returned_at timestamptz, updated_at timestamptz DEFAULT now());
      CREATE TABLE sale_items (
        id serial PRIMARY KEY, sale_id int NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        product_variation_id int NOT NULL REFERENCES product_variations(id), quantity int NOT NULL,
        unit_price numeric(10,2) NOT NULL, unit_cost numeric(10,4) NOT NULL, discount_amount numeric(10,2) NOT NULL DEFAULT 0,
        surcharge_amount numeric(10,2) NOT NULL DEFAULT 0, total_price numeric(10,2) NOT NULL);
      CREATE TABLE sale_item_components (id serial PRIMARY KEY, sale_item_id int);
      CREATE TABLE sale_payments (id serial PRIMARY KEY, sale_id int, net_amount numeric(10,2));
      CREATE TABLE exchanges (id serial PRIMARY KEY, original_sale_id int, status text DEFAULT 'completed');
      CREATE TABLE fiscal_documents (id serial PRIMARY KEY, sale_id int, document_type text, number text, series text, status text, environment text);
      CREATE TABLE shipments (id serial PRIMARY KEY, order_id int, status text);
      CREATE TABLE cashback_transactions (
        id serial PRIMARY KEY, customer_id int, company_id int, sale_id int, type text, amount numeric(10,2), status text,
        release_date date, expiry_date date, reverse_reason text, exchange_id int);
      CREATE TABLE audit_logs (id bigserial PRIMARY KEY, ts timestamptz DEFAULT now(), user_id uuid, user_role text, action text NOT NULL,
        resource text NOT NULL, resource_id text, before_data jsonb, after_data jsonb, detail text, authorized_by uuid, reason text);
      CREATE TABLE finance_entries (id serial PRIMARY KEY, type text, category text, description text, amount numeric(12,2),
        reference_date date, company_id int, sale_id int);
    `)

    psqlFile(join(process.cwd(), 'supabase/migrations/202611231000_sale_partial_cancellation.sql'))
  })

  afterAll(() => {
    try { execFileSync('pg_ctl', ['-D', join(dir, 'd'), '-m', 'immediate', 'stop'], { env: ENV, stdio: 'ignore' }) } catch { /* noop */ }
    rmSync(dir, { recursive: true, force: true })
  })

  // ─── rateio puro ──────────────────────────────────────────────────────────
  describe('fn_alloc_proportional', () => {
    it('soma SEMPRE exatamente o total (maior resto), mesmo com centavos quebrados', () => {
      const r = JSON.parse(psql(`SELECT json_agg(amount ORDER BY item_id) FROM fn_alloc_proportional(10.00, ARRAY[1,2,3]::bigint[], ARRAY[1,1,1]::numeric[])`))
      expect(r.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(10, 10)
      expect(r).toEqual([3.34, 3.33, 3.33])
    })
    it('pesos zero → partes iguais; total zero → zeros', () => {
      expect(JSON.parse(psql(`SELECT json_agg(amount ORDER BY item_id) FROM fn_alloc_proportional(1.00, ARRAY[1,2]::bigint[], ARRAY[0,0]::numeric[])`))).toEqual([0.5, 0.5])
      expect(JSON.parse(psql(`SELECT json_agg(amount ORDER BY item_id) FROM fn_alloc_proportional(0, ARRAY[1,2]::bigint[], ARRAY[5,7]::numeric[])`))).toEqual([0, 0])
    })
    it('proporcional ao peso e nunca perde centavo (100 itens aleatórios)', () => {
      const s = JSON.parse(psql(`SELECT json_build_object('sum', SUM(amount), 'n', COUNT(*)) FROM fn_alloc_proportional(123.45,
        (SELECT array_agg(g::bigint) FROM generate_series(1,100) g), (SELECT array_agg((g*37 % 91 + 1)::numeric) FROM generate_series(1,100) g))`))
      expect(s.n).toBe(100)
      expect(s.sum).toBeCloseTo(123.45, 10)
    })
  })

  // ─── cenário base (desconto de item + desconto global + frete) ───────────
  const base = () => seed({
    items: [
      { sku: 'CAM-P', qty: 2, price: 100, disc: 10, loc: 1, stock: 3 },
      { sku: 'CAM-M', qty: 1, price: 120, loc: 2, stock: 4 },
      { sku: 'ROBE', qty: 1, price: 80, loc: 1, stock: 5 },
    ],
    discount: 39, shipping: 15,
  })

  describe('preview', () => {
    it('calcula impacto exato: cancelado, mantido e líquido; NÃO escreve nada', () => {
      const s = base()
      const before = psql(`SELECT (SELECT count(*) FROM sale_adjustments) || '/' || (SELECT count(*) FROM stock_movements) || '/' || (SELECT sum(quantity) FROM stock_balances)`)
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1 }, { id: s.itemIds[1], q: 1 }])
      const t = totalsOf(p)
      expect(p.can_execute).toBe(true)
      expect(t.units_cancelled).toBe(2)
      expect(t.cancelled_gross).toBeCloseTo(215, 2)         // 95 + 120
      expect(t.cancelled_discount).toBeCloseTo(21.5, 2)     // 9,50 + 12,00 (rateio do desconto global)
      expect(t.cancelled_effective).toBeCloseTo(193.5, 2)   // 85,50 + 108,00
      expect(t.refund_due).toBeCloseTo(193.5, 2)
      expect(t.kept_products_effective).toBeCloseTo(157.5, 2) // 85,50 (1 camisola P) + 72,00 (robe)
      expect(t.original_total).toBeCloseTo(366, 2)
      expect(t.new_net_total).toBeCloseTo(172.5, 2)           // 157,50 + frete 15
      // origem real: CAM-M saiu do local 2 (online), não do Estoque Loja
      const lineM = p.lines.find((l: any) => l.sale_item_id === s.itemIds[1])
      expect(lineM.restock_plan).toEqual([expect.objectContaining({ location_id: 2, quantity: 1, origin: true })])
      expect(psql(`SELECT (SELECT count(*) FROM sale_adjustments) || '/' || (SELECT count(*) FROM stock_movements) || '/' || (SELECT sum(quantity) FROM stock_balances)`)).toBe(before)
    })

    it('mantém os itens não selecionados com quantidade/valor intactos', () => {
      const s = base()
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      const robe = p.lines.find((l: any) => l.sale_item_id === s.itemIds[2])
      expect(robe.quantity_cancel).toBe(0)
      expect(robe.quantity_remaining_after).toBe(1)
      expect(robe.kept_effective).toBeCloseTo(72, 2)
    })

    it('bloqueia cancelar tudo, quantidade acima e item de outra venda', () => {
      const s = base(); const o = base()
      expect(preview(s.saleId, s.itemIds.map((id, i) => ({ id, q: [2, 1, 1][i] }))).blockers.map((b: any) => b.code)).toContain('cancels_everything')
      expect(preview(s.saleId, [{ id: s.itemIds[0], q: 3 }]).blockers.map((b: any) => b.code)).toContain('quantity_exceeds')
      expect(preview(s.saleId, [{ id: o.itemIds[0], q: 1 }]).blockers.map((b: any) => b.code)).toContain('item_not_in_sale')
    })

    it('exige destino de estoque válido e recusa seleção vazia/duplicada', () => {
      const s = base()
      expect(preview(s.saleId, [{ id: s.itemIds[0], q: 1, d: 'xyz' }]).blockers.map((b: any) => b.code)).toContain('invalid_disposition')
      expect(preview(s.saleId, []).blockers.map((b: any) => b.code)).toContain('no_items')
      expect(preview(s.saleId, [{ id: s.itemIds[0], q: 1 }, { id: s.itemIds[0], q: 1 }]).blockers.map((b: any) => b.code)).toContain('duplicate_item')
    })

    it('outra empresa: acesso negado', () => {
      const s = base()
      expect(psqlErr(`SELECT public.rpc_preview_partial_cancel(${s.saleId}, '${U2}', ${items([{ id: s.itemIds[0], q: 1 }])})`)).toMatch(/Acesso negado/)
    })
  })

  describe('execução', () => {
    it('cancela só as camisolas: venda/itens/pagamentos intactos, estoque na ORIGEM, reembolso pendente, auditoria', () => {
      const s = base()
      const snapshot = () => psql(`SELECT (SELECT string_agg(concat_ws('|',id,status,subtotal,discount_amount,total), ';' ORDER BY id) FROM sales WHERE id=${s.saleId})
        || '#' || (SELECT string_agg(concat_ws('|',id,quantity,unit_price,total_price), ';' ORDER BY id) FROM sale_items WHERE sale_id=${s.saleId})
        || '#' || (SELECT string_agg(concat_ws('|',id,net_amount), ';' ORDER BY id) FROM sale_payments WHERE sale_id=${s.saleId})`)
      const before = snapshot()

      const r = run(s.saleId, [{ id: s.itemIds[0], q: 1 }, { id: s.itemIds[1], q: 1 }])
      expect(r.replayed).toBe(false)
      expect(snapshot()).toBe(before) // original NUNCA mutado

      expect(bal(s.pvIds[0], 1)).toBe(4) // 3 + 1 (local de origem 1)
      expect(bal(s.pvIds[1], 2)).toBe(5) // 4 + 1 no Estoque ONLINE (origem), não na loja
      expect(bal(s.pvIds[1], 1)).toBe(0)
      expect(bal(s.pvIds[2], 1)).toBe(5) // robe intocado

      expect(psql(`SELECT count(*) FROM stock_movements WHERE reference_type='sale_adjustment' AND movement_type='cancel_partial' AND type='return'`)).toBe('2')
      expect(psql(`SELECT count(*) FROM sale_adjustment_items WHERE adjustment_id=${r.adjustment_id} AND stock_status='restocked' AND cmv_reversed_at IS NOT NULL`)).toBe('2')

      const refund = JSON.parse(psql(`SELECT to_json(r) FROM sale_refunds r WHERE sale_id=${s.saleId}`))
      expect(refund.status).toBe('pending')
      expect(Number(refund.amount)).toBeCloseTo(193.5, 2)
      expect(refund.method).toBeNull()

      const audit = JSON.parse(psql(`SELECT to_json(a) FROM audit_logs a WHERE action='partial_cancel' AND resource_id='${s.saleId}'`))
      expect(audit.reason).toMatch(/camisolas/)
      expect(audit.user_role).toBe('gerente')
    })

    it('exige motivo e chave de idempotência', () => {
      const s = base()
      expect(psqlErr(`SELECT public.rpc_partial_cancel_sale(${s.saleId}, '${U1}', ${items([{ id: s.itemIds[0], q: 1 }])}, '  ', '${key()}')`)).toMatch(/Motivo/)
      expect(psqlErr(`SELECT public.rpc_partial_cancel_sale(${s.saleId}, '${U1}', ${items([{ id: s.itemIds[0], q: 1 }])}, 'ok motivo', 'x')`)).toMatch(/idempot/i)
    })

    it('REPETIÇÃO com a mesma chave devolve o resultado original sem duplicar estoque/reembolso', () => {
      const s = base(); const k = key()
      const r1 = run(s.saleId, [{ id: s.itemIds[0], q: 1 }], k)
      const r2 = run(s.saleId, [{ id: s.itemIds[0], q: 1 }], k)
      expect(r2.replayed).toBe(true)
      expect(r2.adjustment_id).toBe(r1.adjustment_id)
      expect(bal(s.pvIds[0], 1)).toBe(4)
      expect(psql(`SELECT count(*) FROM sale_adjustments WHERE sale_id=${s.saleId}`)).toBe('1')
      expect(psql(`SELECT count(*) FROM sale_refunds WHERE sale_id=${s.saleId}`)).toBe('1')
      expect(psql(`SELECT count(*) FROM audit_logs WHERE action='partial_cancel' AND resource_id='${s.saleId}'`)).toBe('1')
    })

    it('mesma chave com pedido DIFERENTE é rejeitada', () => {
      const s = base(); const k = key()
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }], k)
      expect(psqlErr(exec(s.saleId, [{ id: s.itemIds[1], q: 1 }], k))).toMatch(/idempotência já usada/)
    })

    it('limite ACUMULADO por item: não cancela mais do que foi vendido; valores somam exato', () => {
      const s = base()
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(psqlErr(exec(s.saleId, [{ id: s.itemIds[0], q: 2 }]))).toMatch(/excede o disponível/)
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }]) // a segunda e última unidade
      expect(psqlErr(exec(s.saleId, [{ id: s.itemIds[0], q: 1 }]))).toMatch(/excede o disponível/)
      // soma dos dois ajustes == valor efetivo cheio do item (190 - 19 = 171)
      expect(num(`SELECT sum(effective_amount) FROM sale_adjustment_items WHERE sale_item_id=${s.itemIds[0]}`)).toBeCloseTo(171, 2)
      expect(num(`SELECT sum(line_net) FROM sale_adjustment_items WHERE sale_item_id=${s.itemIds[0]}`)).toBeCloseTo(190, 2)
    })

    it('CONCORRÊNCIA: duas chamadas simultâneas com a mesma chave → 1 ajuste, estoque somado 1x', async () => {
      const s = base(); const k = key()
      const sql = exec(s.saleId, [{ id: s.itemIds[0], q: 1 }], k)
      const [a, b] = await Promise.all([psqlAsync(sql), psqlAsync(sql)])
      expect(a.ok && b.ok).toBe(true)
      expect(psql(`SELECT count(*) FROM sale_adjustments WHERE sale_id=${s.saleId}`)).toBe('1')
      expect(bal(s.pvIds[0], 1)).toBe(4)
    })

    it('CONCORRÊNCIA: duas chaves diferentes disputando as mesmas unidades → só uma passa', async () => {
      const s = base()
      const [a, b] = await Promise.all([
        psqlAsync(exec(s.saleId, [{ id: s.itemIds[0], q: 2 }], key())),
        psqlAsync(exec(s.saleId, [{ id: s.itemIds[0], q: 2 }], key())),
      ])
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
      expect(bal(s.pvIds[0], 1)).toBe(5)
      expect(psql(`SELECT count(*) FROM sale_adjustments WHERE sale_id=${s.saleId}`)).toBe('1')
    })

    it('falha no meio → rollback total (nada de ajuste, estoque ou reembolso parcial)', () => {
      const s = base()
      // saldo do 2º item some do local → ainda assim o retorno soma; força falha apagando o local principal
      // e removendo o ledger do item 2 (sem origem → cai no Estoque Loja da empresa 1).
      psql(`DELETE FROM stock_movements WHERE reference_id='${s.saleId}' AND product_variation_id=${s.pvIds[1]}`)
      psql(`UPDATE stock_locations SET is_main_store=false WHERE id=1`)
      const err = psqlErr(exec(s.saleId, [{ id: s.itemIds[0], q: 1 }, { id: s.itemIds[1], q: 1 }]))
      psql(`UPDATE stock_locations SET is_main_store=true WHERE id=1`)
      expect(err).toMatch(/principal|sem local/i)
      expect(psql(`SELECT count(*) FROM sale_adjustments WHERE sale_id=${s.saleId}`)).toBe('0')
      expect(bal(s.pvIds[0], 1)).toBe(3)
      expect(psql(`SELECT count(*) FROM sale_refunds WHERE sale_id=${s.saleId}`)).toBe('0')
    })
  })

  describe('destino do estoque', () => {
    it('await_receipt NÃO toca o saldo; só volta após confirmar boa condição (e só 1x)', () => {
      const s = base()
      const r = run(s.saleId, [{ id: s.itemIds[0], q: 1, d: 'await_receipt' }])
      expect(bal(s.pvIds[0], 1)).toBe(3)
      const itemId = Number(psql(`SELECT id FROM sale_adjustment_items WHERE adjustment_id=${r.adjustment_id}`))
      expect(psql(`SELECT stock_status || '/' || COALESCE(cmv_reversed_at::text,'-') FROM sale_adjustment_items WHERE id=${itemId}`)).toBe('awaiting_receipt/-')

      const g = JSON.parse(psql(`SELECT public.rpc_resolve_sale_adjustment_item(${itemId}, '${U1}', 'good', 'caixa lacrada')`))
      expect(g.stock_status).toBe('restocked')
      expect(bal(s.pvIds[0], 1)).toBe(4)
      const again = JSON.parse(psql(`SELECT public.rpc_resolve_sale_adjustment_item(${itemId}, '${U1}', 'good')`))
      expect(again.replayed).toBe(true)
      expect(bal(s.pvIds[0], 1)).toBe(4) // sem duplicar
      expect(psqlErr(`SELECT public.rpc_resolve_sale_adjustment_item(${itemId}, '${U1}', 'damaged')`)).toMatch(/já resolvido/)
    })

    it('recebimento danificado → descarte: saldo e CMV não são revertidos', () => {
      const s = base()
      const r = run(s.saleId, [{ id: s.itemIds[0], q: 1, d: 'await_receipt' }])
      const itemId = Number(psql(`SELECT id FROM sale_adjustment_items WHERE adjustment_id=${r.adjustment_id}`))
      psql(`SELECT public.rpc_resolve_sale_adjustment_item(${itemId}, '${U1}', 'damaged', 'manchada')`)
      expect(bal(s.pvIds[0], 1)).toBe(3)
      expect(psql(`SELECT stock_status || '/' || COALESCE(cmv_reversed_at::text,'-') FROM sale_adjustment_items WHERE id=${itemId}`)).toBe('discarded/-')
    })

    it('discard nunca devolve ao saldo; resolver item de outra empresa é negado', () => {
      const s = base()
      const r = run(s.saleId, [{ id: s.itemIds[0], q: 1, d: 'discard' }])
      expect(bal(s.pvIds[0], 1)).toBe(3)
      const itemId = Number(psql(`SELECT id FROM sale_adjustment_items WHERE adjustment_id=${r.adjustment_id}`))
      expect(psqlErr(`SELECT public.rpc_resolve_sale_adjustment_item(${itemId}, '${U2}', 'good')`)).toMatch(/Acesso negado/)
    })

    it('restock_now é bloqueado quando a mercadoria já saiu (envio entregue/retirado)', () => {
      const s = base()
      psql(`INSERT INTO shipments(order_id, status) VALUES (${s.saleId}, 'entregue')`)
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1, d: 'restock_now' }])
      expect(p.blockers.map((b: any) => b.code)).toContain('restock_goods_left')
      expect(preview(s.saleId, [{ id: s.itemIds[0], q: 1, d: 'await_receipt' }]).can_execute).toBe(true)
    })

    it('sem ledger de origem → Estoque Loja com aviso explícito', () => {
      const s = base()
      psql(`DELETE FROM stock_movements WHERE reference_id='${s.saleId}' AND product_variation_id=${s.pvIds[1]}`)
      const p = preview(s.saleId, [{ id: s.itemIds[1], q: 1 }])
      expect(p.warnings.map((w: any) => w.code)).toContain('origin_unknown')
      run(s.saleId, [{ id: s.itemIds[1], q: 1 }])
      expect(bal(s.pvIds[1], 1)).toBe(1)
    })
  })

  describe('bloqueios fiscais e de integridade', () => {
    it('NF-e AUTORIZADA em produção bloqueia: preview informa e execução não escreve nada', () => {
      const s = base()
      psql(`INSERT INTO fiscal_documents(sale_id, document_type, number, series, status, environment) VALUES (${s.saleId}, 'nfe', '539', '1', 'authorized', 'producao')`)
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(p.can_execute).toBe(false)
      expect(p.blockers[0].code).toBe('fiscal_document_active')
      expect(p.blockers[0].message).toMatch(/NF-e.*539/)
      expect(psqlErr(exec(s.saleId, [{ id: s.itemIds[0], q: 1 }]))).toMatch(/procedimento fiscal/)
      expect(psql(`SELECT count(*) FROM sale_adjustments WHERE sale_id=${s.saleId}`)).toBe('0')
      expect(bal(s.pvIds[0], 1)).toBe(3)
    })

    it.each(['pending', 'cancellation_failed'])('documento em produção com status %s também bloqueia', (st) => {
      const s = base()
      psql(`INSERT INTO fiscal_documents(sale_id, document_type, status, environment) VALUES (${s.saleId}, 'nfe', '${st}', 'producao')`)
      expect(preview(s.saleId, [{ id: s.itemIds[0], q: 1 }]).can_execute).toBe(false)
    })

    it('documento só em HOMOLOGAÇÃO não bloqueia (apenas avisa)', () => {
      const s = base()
      psql(`INSERT INTO fiscal_documents(sale_id, document_type, status, environment) VALUES (${s.saleId}, 'nfe', 'authorized', 'homologacao')`)
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(p.can_execute).toBe(true)
      expect(p.warnings.map((w: any) => w.code)).toContain('fiscal_homologacao')
    })

    it('troca já registrada, kit, canal externo e venda cancelada bloqueiam', () => {
      const ex = base(); psql(`INSERT INTO exchanges(original_sale_id) VALUES (${ex.saleId})`)
      expect(preview(ex.saleId, [{ id: ex.itemIds[0], q: 1 }]).blockers.map((b: any) => b.code)).toContain('has_exchange')

      const kit = seed({ items: [{ sku: 'KIT', qty: 1, price: 100, kind: 'kit' }, { sku: 'X', qty: 1, price: 50 }] })
      expect(preview(kit.saleId, [{ id: kit.itemIds[0], q: 1 }]).blockers.map((b: any) => b.code)).toContain('kit_not_supported')

      const ml = seed({ items: [{ sku: 'A', qty: 2, price: 10 }], channel: 'mercadolivre' })
      expect(preview(ml.saleId, [{ id: ml.itemIds[0], q: 1 }]).blockers.map((b: any) => b.code)).toContain('external_channel')

      const c = seed({ items: [{ sku: 'B', qty: 2, price: 10 }], status: 'cancelled' })
      expect(preview(c.saleId, [{ id: c.itemIds[0], q: 1 }]).blockers.map((b: any) => b.code)).toContain('sale_terminal')
    })

    it('depois de um ajuste, cancelar/devolver/trocar a venda INTEIRA é barrado (evita estoque em dobro)', () => {
      const s = base()
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(psqlErr(`UPDATE sales SET status='cancelled' WHERE id=${s.saleId}`)).toMatch(/cancelamento parcial/)
      expect(psqlErr(`UPDATE sales SET status='returned' WHERE id=${s.saleId}`)).toMatch(/cancelamento parcial/)
      expect(psqlErr(`INSERT INTO exchanges(original_sale_id) VALUES (${s.saleId})`)).toMatch(/cancelamento parcial/)
      // outras atualizações da venda continuam livres
      expect(psqlErr(`UPDATE sales SET updated_at=now() WHERE id=${s.saleId}`)).toBeNull()
    })

    it('histórico é imutável: não apaga nem edita ajuste, item, movimento ou reembolso', () => {
      const s = base()
      const r = run(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(psqlErr(`DELETE FROM sale_adjustments WHERE id=${r.adjustment_id}`)).toMatch(/imutáve/)
      expect(psqlErr(`UPDATE sale_adjustments SET reason='outro motivo' WHERE id=${r.adjustment_id}`)).toMatch(/imutáve/)
      expect(psqlErr(`UPDATE sale_adjustment_items SET quantity=5 WHERE adjustment_id=${r.adjustment_id}`)).toMatch(/só o desfecho/)
      expect(psqlErr(`DELETE FROM sale_adjustment_items WHERE adjustment_id=${r.adjustment_id}`)).toMatch(/imutáve/)
      expect(psqlErr(`DELETE FROM sale_adjustment_stock_moves`)).toMatch(/imutáve/)
      expect(psqlErr(`UPDATE sale_refunds SET amount=1 WHERE sale_id=${s.saleId}`)).toMatch(/imutáve/)
      expect(psqlErr(`DELETE FROM sale_refunds WHERE sale_id=${s.saleId}`)).toMatch(/imutáve/)
    })
  })

  describe('financeiro', () => {
    it('cashback usado: restitui a parcela proporcional e reembolsa só o dinheiro', () => {
      const s = seed({ items: [{ sku: 'C', qty: 2, price: 100 }, { sku: 'D', qty: 1, price: 50 }], cashback: 50 })
      // subtotal 250, cashback 50 → total 200
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      const t = totalsOf(p)
      expect(t.cancelled_effective).toBeCloseTo(100, 2)
      expect(t.cashback_restored).toBeCloseTo(20, 2)   // 50 * 100/250
      expect(t.refund_due).toBeCloseTo(80, 2)          // dinheiro pago = 100 - 20
      expect(t.new_net_total).toBeCloseTo(120, 2)      // 200 - 100 + 20
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(num(`SELECT amount FROM cashback_transactions WHERE sale_id=${s.saleId} AND reverse_reason LIKE '%cancelamento parcial%'`)).toBeCloseTo(20, 2)
    })

    it('venda pendente: sem reembolso; sem pagamentos detalhados: aviso', () => {
      const s = seed({ items: [{ sku: 'E', qty: 2, price: 10 }], status: 'pending' })
      const p = preview(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      expect(totalsOf(p).refund_due).toBe(0)
      const n = seed({ items: [{ sku: 'F', qty: 2, price: 10 }] })
      psql(`DELETE FROM sale_payments WHERE sale_id=${n.saleId}`)
      expect(preview(n.saleId, [{ id: n.itemIds[0], q: 1 }]).warnings.map((w: any) => w.code)).toContain('no_payment_rows')
    })

    it('reembolso nasce PENDENTE, é efetivado explicitamente e não muda depois', () => {
      const s = base()
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      const id = Number(psql(`SELECT id FROM sale_refunds WHERE sale_id=${s.saleId}`))
      expect(psqlErr(`SELECT public.rpc_settle_sale_refund(${id}, '${U1}', 'bitcoin')`)).toMatch(/inválida/)
      const r = JSON.parse(psql(`SELECT public.rpc_settle_sale_refund(${id}, '${U1}', 'pix', 'PIX 14h')`))
      expect(r.status).toBe('refunded')
      expect(JSON.parse(psql(`SELECT public.rpc_settle_sale_refund(${id}, '${U1}', 'pix')`)).replayed).toBe(true)
      expect(psqlErr(`SELECT public.rpc_settle_sale_refund(${id}, '${U1}', 'cash')`)).toMatch(/já efetivado/)
      expect(psqlErr(`SELECT public.rpc_settle_sale_refund(${id}, '${U2}', 'pix')`)).toMatch(/Acesso negado/)
      expect(psql(`SELECT count(*) FROM sale_payments WHERE sale_id=${s.saleId}`)).toBe('1') // pagamento original intacto
    })

    it('reembolso em crédito de loja gera cashback disponível (1x)', () => {
      const s = base()
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }])
      const id = Number(psql(`SELECT id FROM sale_refunds WHERE sale_id=${s.saleId}`))
      psql(`SELECT public.rpc_settle_sale_refund(${id}, '${U1}', 'store_credit')`)
      psql(`SELECT public.rpc_settle_sale_refund(${id}, '${U1}', 'store_credit')`)
      expect(psql(`SELECT count(*) FROM cashback_transactions WHERE sale_id=${s.saleId} AND reverse_reason LIKE 'Reembolso em crédito%'`)).toBe('1')
    })

    it('vw_sale_net_values: valor líquido atual e situação do reembolso', () => {
      const s = base()
      run(s.saleId, [{ id: s.itemIds[0], q: 1 }, { id: s.itemIds[1], q: 1 }])
      const v = JSON.parse(psql(`SELECT to_json(v) FROM vw_sale_net_values v WHERE sale_id=${s.saleId}`))
      expect(Number(v.original_total)).toBeCloseTo(366, 2)
      expect(Number(v.net_total)).toBeCloseTo(172.5, 2)
      expect(Number(v.refund_pending)).toBeCloseTo(193.5, 2)
      expect(Number(v.refunded ?? 0)).toBe(0)
    })
  })

  // ─── Caso real: SNT-20261116-0015 (dados do diagnóstico de produção) ─────
  describe('caso real SNT-20261116-0015 (venda 1269)', () => {
    const real = () => {
      const s = seed({
        items: [
          { sku: 'CROPPED', qty: 1, price: 87.99, cost: 39.9, stock: 0 },
          { sku: 'NUANCE-DUO', qty: 1, price: 74.39, cost: 36.9, stock: 1 },
          { sku: 'CINTA-BR', qty: 1, price: 19.99, cost: 7.5, stock: 3 },
          { sku: 'CINTA-PT', qty: 1, price: 19.99, cost: 7.5, stock: 7 },
          { sku: 'CINTA-VM', qty: 1, price: 19.99, cost: 7.5, stock: 4 },
          { sku: 'CAM-SECRET-BP', qty: 1, price: 37.99, cost: 22, stock: 4 },
          { sku: 'CAM-SECRET-PINK', qty: 1, price: 37.99, cost: 22, stock: 1 },
          { sku: 'CAM-SECRET-RB', qty: 1, price: 37.99, cost: 25, stock: 0 },
          { sku: 'NUANCE-TOP', qty: 1, price: 87.99, cost: 34.9, stock: 0 },
        ],
      })
      psql(`INSERT INTO shipments(order_id, status) VALUES (${s.saleId}, 'aguardando_retirada')`)
      psql(`INSERT INTO cashback_transactions(customer_id, company_id, sale_id, type, amount, status) VALUES (7,1,${s.saleId},'earn',21.22,'available'),(7,1,${s.saleId},'earn',21.22,'available')`)
      return s
    }
    const camisolas = (s: Seeded) => [5, 6, 7].map((i) => ({ id: s.itemIds[i], q: 1 }))

    it('prévia: retira só as 3 camisolas e mantém exatamente os outros 6 produtos', () => {
      const s = real()
      const p = preview(s.saleId, camisolas(s))
      const t = totalsOf(p)
      expect(p.blockers).toEqual([])
      expect(p.can_execute).toBe(true)
      expect(t.original_total).toBeCloseTo(424.31, 2)
      expect(t.units_cancelled).toBe(3)
      expect(t.units_restock_now).toBe(3)
      expect(t.cancelled_effective).toBeCloseTo(113.97, 2)       // 3 × 37,99
      expect(t.kept_products_effective).toBeCloseTo(310.34, 2)   // 424,31 − 113,97
      expect(t.new_net_total).toBeCloseTo(310.34, 2)
      expect(t.refund_due).toBeCloseTo(113.97, 2)
      expect(t.cashback_restored).toBe(0)
      expect(t.cmv_cancelled).toBeCloseTo(69, 2)                  // 22 + 22 + 25
      // todos voltam ao Estoque Loja (origem real da baixa)
      for (const l of p.lines.filter((x: any) => x.quantity_cancel > 0)) {
        expect(l.restock_plan).toEqual([expect.objectContaining({ location_id: 1, quantity: 1, origin: true })])
      }
      // os 6 demais seguem intactos (nada cancelado)
      const kept = p.lines.filter((x: any) => x.quantity_cancel === 0)
      expect(kept).toHaveLength(6)
      expect(kept.every((x: any) => x.quantity_remaining_after === 1)).toBe(true)
      expect(kept.reduce((a: number, x: any) => a + x.kept_effective, 0)).toBeCloseTo(310.34, 2)
      // avisos: retirada em aberto, cashback ganho em duplicidade, reembolso pendente
      const codes = p.warnings.map((w: any) => w.code)
      expect(codes).toEqual(expect.arrayContaining(['shipment_open', 'cashback_earned_review', 'refund_pending']))
      expect(p.warnings.find((w: any) => w.code === 'cashback_earned_review').message).toMatch(/42\.44/)
    })

    it('execução: saldo +1 nas 3 variações (Estoque Loja), reembolso pendente de 113,97, venda intacta', () => {
      const s = real()
      const before = psql(`SELECT total || '|' || status FROM sales WHERE id=${s.saleId}`)
      run(s.saleId, camisolas(s))
      expect([5, 6, 7].map((i) => bal(s.pvIds[i], 1))).toEqual([5, 2, 1])
      expect([0, 1, 2, 3, 4, 8].map((i) => bal(s.pvIds[i], 1))).toEqual([0, 1, 3, 7, 4, 0]) // demais intocados
      expect(psql(`SELECT total || '|' || status FROM sales WHERE id=${s.saleId}`)).toBe(before)
      expect(psql(`SELECT count(*) FROM sale_items WHERE sale_id=${s.saleId}`)).toBe('9')
      expect(num(`SELECT amount FROM sale_refunds WHERE sale_id=${s.saleId} AND status='pending'`)).toBeCloseTo(113.97, 2)
      expect(num(`SELECT net_total FROM vw_sale_net_values WHERE sale_id=${s.saleId}`)).toBeCloseTo(310.34, 2)
      // cashback duplicado NÃO é mexido automaticamente
      expect(psql(`SELECT count(*) FROM cashback_transactions WHERE sale_id=${s.saleId} AND status='available'`)).toBe('2')
    })

    it('só uma camisola, ou aguardando recebimento: valores e saldo corretos', () => {
      const s = real()
      expect(totalsOf(preview(s.saleId, [{ id: s.itemIds[6], q: 1 }])).cancelled_effective).toBeCloseTo(37.99, 2)
      run(s.saleId, [{ id: s.itemIds[5], q: 1, d: 'await_receipt' }])
      expect(bal(s.pvIds[5], 1)).toBe(4) // não voltou: aguardando recebimento
    })
  })

  describe('DRE (202611231100)', () => {
    const dre = () => {
      const raw = psql(`SELECT COALESCE((SELECT to_json(d) FROM vw_dre_mensal d WHERE company_id=1 AND mes = date_trunc('month', (now() AT TIME ZONE 'America/Sao_Paulo'))::date), '{}'::json)`)
      const o = JSON.parse(raw)
      return { bruta: Number(o.receita_bruta ?? 0), desc: Number(o.descontos ?? 0), liq: Number(o.receita_liquida ?? 0), cmv: Number(o.cmv ?? 0) }
    }

    it('reverte receita/CMV no mês do ajuste sem reescrever a venda original', () => {
      psqlFile(join(process.cwd(), 'supabase/migrations/202611231100_vw_dre_mensal_sale_adjustments.sql'))
      const d0 = dre()
      const s = base()
      const d1 = dre()
      expect(d1.bruta - d0.bruta).toBeCloseTo(390, 2)
      expect(d1.desc - d0.desc).toBeCloseTo(39, 2)
      expect(d1.cmv - d0.cmv).toBeCloseTo(160, 2) // 2*40 + 40 + 40

      run(s.saleId, [{ id: s.itemIds[0], q: 1 }, { id: s.itemIds[1], q: 1 }])
      const d2 = dre()
      expect(d2.bruta - d0.bruta).toBeCloseTo(175, 2)     // 390 - 215
      expect(d2.desc - d0.desc).toBeCloseTo(17.5, 2)      // 39 - 21,5
      expect(d2.liq - d0.liq).toBeCloseTo(157.5, 2)       // = valor efetivo dos produtos mantidos
      expect(d2.cmv - d0.cmv).toBeCloseTo(80, 2)          // 160 - 2*40 (voltaram ao saldo)
    })

    it('CMV de item aguardando recebimento só é revertido na confirmação', () => {
      const s = base()
      const c0 = dre().cmv // já inclui o CMV desta venda
      const r = run(s.saleId, [{ id: s.itemIds[2], q: 1, d: 'await_receipt' }])
      expect(dre().cmv).toBeCloseTo(c0, 2) // receita revertida, CMV ainda NÃO
      const itemId = Number(psql(`SELECT id FROM sale_adjustment_items WHERE adjustment_id=${r.adjustment_id}`))
      psql(`SELECT public.rpc_resolve_sale_adjustment_item(${itemId}, '${U1}', 'good')`)
      expect(dre().cmv).toBeCloseTo(c0 - 40, 2)
    })

    it('item descartado nunca reverte CMV (a perda fica registrada)', () => {
      const s = base()
      const c0 = dre().cmv
      run(s.saleId, [{ id: s.itemIds[2], q: 1, d: 'discard' }])
      expect(dre().cmv).toBeCloseTo(c0, 2)
    })
  })
})
