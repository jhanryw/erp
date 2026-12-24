-- Acesso de anon / authenticated (duas empresas) / service_role após 202612241200.
-- BEGIN/ROLLBACK. NUNCA em produção. Exige auth.uid() lendo request.jwt.claim.sub.
BEGIN;
CREATE FUNCTION pg_temp.eq(actual anyelement, expected anyelement, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'FALHOU [%]: esperado %, obtido %', label, expected, actual; END IF;
  RAISE NOTICE 'ok  %', label;
END $$;
CREATE FUNCTION pg_temp.denied(sql text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE sql;
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  %', label; RETURN;
  END;
  RAISE EXCEPTION 'FALHOU [%]: deveria ter sido negado', label;
END $$;
CREATE TEMP TABLE ctx (k text PRIMARY KEY, v text);
GRANT SELECT ON ctx TO anon, authenticated, service_role;

DO $$
DECLARE c int; u uuid; cat int; prod int; pv int; k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['a','b'] LOOP
    INSERT INTO companies (name, slug) VALUES ('Sec ' || k, 'sec-' || k || '-' || txid_current()) RETURNING id INTO c;
    u := gen_random_uuid();
    INSERT INTO auth.users (id, email) VALUES (u, 'sec-' || k || '-' || txid_current() || '@example.test');
    INSERT INTO users (id, name, role, company_id) VALUES (u, 'Sec ' || k, 'admin', c);
    INSERT INTO categories (name, slug, company_id) VALUES ('Sec ' || k, 'sec-cat-' || k || txid_current(), c) RETURNING id INTO cat;
    INSERT INTO products (name, sku, category_id, base_cost, base_price, company_id, tipo, modelo, ano)
      VALUES ('Sec ' || k, 'SEC-' || k || txid_current(), cat, 1, 2, c, 'calcinha', k, '2026') RETURNING id INTO prod;
    INSERT INTO product_variations (product_id, sku_variation) VALUES (prod, 'SEC-V-' || k || txid_current()) RETURNING id INTO pv;
    INSERT INTO stock (product_variation_id, quantity, avg_cost, company_id) VALUES (pv, 5, 1, c)
      ON CONFLICT (product_variation_id) DO UPDATE SET company_id = EXCLUDED.company_id;
    INSERT INTO stock_lots (product_variation_id, entry_type, quantity_original, quantity_remaining, unit_cost, created_by)
      VALUES (pv, 'purchase', 5, 5, 1, u);
    INSERT INTO ctx VALUES (k || '_company', c::text), (k || '_user', u::text), (k || '_pv', pv::text);
  END LOOP;
END $$;

SET LOCAL ROLE anon;
SELECT pg_temp.denied('SELECT * FROM companies', 'anon não lê companies');
SELECT pg_temp.denied('SELECT * FROM customer_addresses', 'anon não lê endereços');
SELECT pg_temp.denied('SELECT * FROM sale_shipping', 'anon não lê entregas');
SELECT pg_temp.denied('SELECT * FROM stock', 'anon não lê estoque');
SELECT pg_temp.denied('SELECT * FROM stock_lots', 'anon não lê lotes');
SELECT pg_temp.denied('DELETE FROM companies', 'anon não apaga empresa');
SELECT pg_temp.denied('SELECT public.release_stale_pedido_locks()', 'anon não executa liberação de locks');
SELECT pg_temp.denied(format('SELECT public.rpc_transfer_stock(%s, 1, 2, 1, ''x'', %L::uuid)', (SELECT v FROM ctx WHERE k='a_pv'), (SELECT v FROM ctx WHERE k='a_user')), 'anon não transfere estoque');
SELECT pg_temp.denied('SELECT public.rpc_claim_outbox_events(1, ''x'')', 'anon não consome fila');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', (SELECT v FROM ctx WHERE k='a_user'), true),
       set_config('request.jwt.claims', json_build_object('sub', (SELECT v FROM ctx WHERE k='a_user'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.eq((SELECT count(*) FROM stock WHERE product_variation_id = (SELECT v::int FROM ctx WHERE k='a_pv')), 1::bigint, 'usuário A vê o próprio estoque');
SELECT pg_temp.eq((SELECT count(*) FROM stock WHERE company_id = (SELECT v::int FROM ctx WHERE k='b_company')), 0::bigint, 'usuário A não vê estoque da B');
SELECT pg_temp.eq((SELECT count(*) FROM stock_lots WHERE product_variation_id = (SELECT v::int FROM ctx WHERE k='a_pv')), 1::bigint, 'usuário A vê os próprios lotes');
SELECT pg_temp.eq((SELECT count(*) FROM stock_lots WHERE product_variation_id = (SELECT v::int FROM ctx WHERE k='b_pv')), 0::bigint, 'usuário A não vê lotes da B');
SELECT pg_temp.denied('UPDATE stock SET quantity = 999', 'authenticated não altera estoque');
SELECT pg_temp.denied('UPDATE stock_lots SET quantity_remaining = 999', 'authenticated não altera lotes');
SELECT pg_temp.denied('DELETE FROM stock_lots', 'authenticated não apaga lotes');
SELECT pg_temp.denied('SELECT * FROM companies', 'authenticated não lê companies direto');
SELECT pg_temp.denied('SELECT * FROM customer_addresses', 'authenticated não lê endereços direto');
SELECT pg_temp.denied('UPDATE sale_shipping SET id = id', 'authenticated não altera entregas');
SELECT pg_temp.denied(format('SELECT public.rpc_stock_adjust(%s, 3, ''a'', ''x'', %L::uuid, NULL::int)', (SELECT v FROM ctx WHERE k='b_pv'), (SELECT v FROM ctx WHERE k='b_user')), 'authenticated não ajusta estoque de outra empresa');
SELECT pg_temp.denied('SELECT public.rpc_cancel_sale(1, gen_random_uuid())', 'authenticated não cancela venda por RPC');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT pg_temp.eq((SELECT count(*) FROM companies WHERE slug LIKE 'sec-%'), 2::bigint, 'servidor lê empresas');
SELECT pg_temp.eq((SELECT count(*) FROM stock WHERE company_id IN (SELECT v::int FROM ctx WHERE k IN ('a_company','b_company'))), 2::bigint, 'servidor lê estoque de todas');
SELECT public.release_stale_pedido_locks();
SELECT count(*) FROM public.rpc_claim_outbox_events(1, 'sec-test');
RESET ROLE;

DO $$ BEGIN RAISE NOTICE 'security_critical_exposures: TODOS OS CENÁRIOS PASSARAM'; END $$;
ROLLBACK;
