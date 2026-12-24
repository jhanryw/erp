-- =============================================================================
-- family_kits.test.sql — famílias, kit de cor única/fixo/sortido (202612231000)
-- Cenário piloto Invisible Low. Tudo em BEGIN/ROLLBACK.
--   PGOPTIONS='-c app.stock_rpc=1' psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/tests/family_kits.test.sql
-- NUNCA em produção. Sucesso = "NOTICE: family_kits: TODOS OS CENÁRIOS PASSARAM".
-- =============================================================================
BEGIN;

CREATE FUNCTION pg_temp.eq(actual anyelement, expected anyelement, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'FALHOU [%]: esperado %, obtido %', label, expected, actual; END IF;
  RAISE NOTICE 'ok  %', label;
END $$;
CREATE FUNCTION pg_temp.expect_error(sql text, fragment text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE sql;
  EXCEPTION WHEN OTHERS THEN
    IF position(lower(fragment) IN lower(SQLERRM)) = 0 THEN RAISE EXCEPTION 'FALHOU [%]: erro inesperado: %', label, SQLERRM; END IF;
    RAISE NOTICE 'ok  %', label; RETURN;
  END;
  RAISE EXCEPTION 'FALHOU [%]: deveria ter sido bloqueado', label;
END $$;

CREATE TEMP TABLE ctx (k text PRIMARY KEY, v text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.c(p text) RETURNS text LANGUAGE sql AS $$ SELECT v FROM ctx WHERE k = p $$;
CREATE FUNCTION pg_temp.i(p text) RETURNS int LANGUAGE sql AS $$ SELECT v::int FROM ctx WHERE k = p $$;
CREATE FUNCTION pg_temp.total(p_pvid int) RETURNS int LANGUAGE sql AS $$
  SELECT COALESCE(SUM(quantity), 0)::int FROM stock_balances WHERE product_variation_id = p_pvid $$;
CREATE FUNCTION pg_temp.phys() RETURNS int LANGUAGE sql AS $$
  SELECT COALESCE(SUM(sb.quantity), 0)::int FROM stock_balances sb JOIN stock_locations l ON l.id = sb.stock_location_id
  WHERE l.company_id = pg_temp.i('company') $$;
CREATE FUNCTION pg_temp.avail(p_pvid int) RETURNS int LANGUAGE sql AS $$
  SELECT public.fn_variation_sellable_quantity(pg_temp.i('company'), p_pvid, 'online_priority') $$;
CREATE FUNCTION pg_temp.set_stock(p_pvid int, p_qty int) RETURNS void LANGUAGE sql AS $$
  INSERT INTO stock_balances (product_variation_id, stock_location_id, quantity) VALUES (p_pvid, pg_temp.i('loc'), p_qty)
  ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE SET quantity = EXCLUDED.quantity $$;
CREATE FUNCTION pg_temp.sell(p_pvid int, p_qty int) RETURNS int LANGUAGE plpgsql AS $$
BEGIN
  RETURN (public.rpc_create_sale(
    p_customer_id => pg_temp.i('customer'), p_seller_id => pg_temp.c('user')::uuid, p_payment_method => 'pix'::payment_method,
    p_sale_origin => NULL, p_discount_amount => 0, p_cashback_used => 0, p_shipping_charged => 0, p_notes => 'teste',
    p_items => jsonb_build_array(jsonb_build_object('product_variation_id', p_pvid, 'quantity', p_qty, 'unit_price', 99, 'unit_cost', 0)),
    p_system_user_id => pg_temp.c('user')::uuid, p_stock_mode => 'online_priority')->>'id')::int;
END $$;
-- "Preta:3,Nude:2" — composição efetiva de um kit vendido.
CREATE FUNCTION pg_temp.unit(p_sale int, p_unit int) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(color || ':' || q, ',' ORDER BY q DESC, color) FROM (
    SELECT v.value AS color, SUM(s.quantity) AS q FROM sale_item_components s
    JOIN product_variation_attributes a ON a.product_variation_id = s.component_product_variation_id
    JOIN variation_types t ON t.id = a.variation_type_id AND t.slug = 'cor'
    JOIN variation_values v ON v.id = a.variation_value_id
    WHERE s.sale_id = p_sale AND s.kit_unit_index = p_unit GROUP BY v.value) x $$;

-- ─── Fixtures: família Invisible Low (5 cores × P/M) ────────────────────────
DO $$
DECLARE
  c int; u uuid := gen_random_uuid(); loc int; cat int; cust int; fam bigint; t_cor int; t_tam int;
  s_p int; s_m int; col int; prod int; pv int; r record; other int;
BEGIN
  INSERT INTO companies (name, slug) VALUES ('TESTE FAMILIA', 'teste-familia-' || u) RETURNING id INTO c;
  INSERT INTO auth.users (id) VALUES (u);
  INSERT INTO users (id, name, role, company_id) VALUES (u, 'Teste', 'admin', c);
  INSERT INTO stock_locations (company_id, name, slug, is_main_store, priority) VALUES (c, 'Loja', 'loja', true, 1) RETURNING id INTO loc;
  INSERT INTO categories (name, slug, company_id) VALUES ('Calcinhas', 'fam-' || c, c) RETURNING id INTO cat;
  INSERT INTO customers (name, company_id) VALUES ('Cliente', c) RETURNING id INTO cust;
  INSERT INTO product_color_groups (company_id, name) VALUES (c, 'Invisible Low') RETURNING id INTO fam;
  SELECT id INTO t_cor FROM variation_types WHERE slug = 'cor';
  IF t_cor IS NULL THEN INSERT INTO variation_types (name, slug) VALUES ('Cor', 'cor') RETURNING id INTO t_cor; END IF;
  SELECT id INTO t_tam FROM variation_types WHERE slug = 'tamanho';
  IF t_tam IS NULL THEN INSERT INTO variation_types (name, slug) VALUES ('Tamanho', 'tamanho') RETURNING id INTO t_tam; END IF;
  INSERT INTO variation_values (variation_type_id, value, slug) VALUES (t_tam, 'P-' || c, 'p-' || c) RETURNING id INTO s_p;
  INSERT INTO variation_values (variation_type_id, value, slug) VALUES (t_tam, 'M-' || c, 'm-' || c) RETURNING id INTO s_m;
  INSERT INTO ctx VALUES ('company', c), ('user', u), ('loc', loc), ('cat', cat), ('customer', cust), ('family', fam), ('size_p', s_p), ('size_m', s_m);

  FOR r IN SELECT * FROM (VALUES ('preta', 'Preta', 100), ('nude', 'Nude', 60), ('branca', 'Branca', 40), ('rose', 'Rose', 20), ('marrom', 'Marrom', 10)) v(k, label, qty) LOOP
    INSERT INTO variation_values (variation_type_id, value, slug) VALUES (t_cor, r.label, r.k || '-' || c) RETURNING id INTO col;
    INSERT INTO products (name, sku, category_id, base_cost, base_price, company_id, tipo, modelo, ano, color_group_id)
    VALUES ('Invisible Low ' || r.label, 'IL-' || r.k || c, cat, CASE WHEN r.k = 'preta' THEN 5 ELSE 6 END, 20, c, 'calcinha', r.k, '2026', fam) RETURNING id INTO prod;
    INSERT INTO ctx VALUES ('color_' || r.k, col), ('prod_' || r.k, prod);
    INSERT INTO product_variations (product_id, sku_variation) VALUES (prod, 'IL-' || r.k || '-M-' || c) RETURNING id INTO pv;
    INSERT INTO product_variation_attributes (product_variation_id, variation_type_id, variation_value_id) VALUES (pv, t_cor, col), (pv, t_tam, s_m);
    INSERT INTO ctx VALUES (r.k || '_m', pv);
    PERFORM pg_temp.set_stock(pv, r.qty);
    INSERT INTO product_variations (product_id, sku_variation) VALUES (prod, 'IL-' || r.k || '-P-' || c) RETURNING id INTO pv;
    INSERT INTO product_variation_attributes (product_variation_id, variation_type_id, variation_value_id) VALUES (pv, t_cor, col), (pv, t_tam, s_p);
    INSERT INTO ctx VALUES (r.k || '_p', pv);
    PERFORM pg_temp.set_stock(pv, 7);
  END LOOP;

  INSERT INTO ctx VALUES ('phys0', pg_temp.phys()), ('moves0', (SELECT count(*) FROM stock_movements));
END $$;

-- ─── Criação (matriz) ───────────────────────────────────────────────────────
CREATE FUNCTION pg_temp.family_kit(p_key text, p_type text, p_pieces int, p_components_m jsonb, p_extra jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE r jsonb; vm jsonb; vp jsonb;
BEGIN
  vm := jsonb_build_object('sku_variation', p_key || '-M-' || pg_temp.c('company'), 'size_value_id', pg_temp.i('size_m'));
  IF p_type <> 'mixed' THEN vm := vm || jsonb_build_object('components', p_components_m); END IF;
  r := public.rpc_create_family_kit(
    pg_temp.c('user')::uuid,
    jsonb_build_object('family_id', pg_temp.i('family'), 'composition_type', p_type, 'pieces', p_pieces, 'signature', p_key) || p_extra,
    jsonb_build_object('name', 'Kit ' || p_key, 'sku', p_key || '-' || pg_temp.c('company'), 'base_price', 49.9, 'category_id', pg_temp.i('cat')),
    jsonb_build_array(vm));
  INSERT INTO ctx VALUES (p_key || '_prod', r->>'product_id') ON CONFLICT (k) DO NOTHING;
  INSERT INTO ctx SELECT p_key, id::text FROM product_variations WHERE sku_variation = p_key || '-M-' || pg_temp.c('company') ON CONFLICT (k) DO NOTHING;
  RETURN r;
END $$;
CREATE FUNCTION pg_temp.comp(VARIADIC p text[]) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(jsonb_build_object('component_product_variation_id', pg_temp.i(split_part(x, ':', 1)), 'quantity', split_part(x, ':', 2)::int))
  FROM unnest(p) x $$;

DO $$
DECLARE n int; mn int; mx int; r jsonb;
BEGIN
  FOREACH n IN ARRAY ARRAY[2,3,4,5,6,7,10] LOOP
    PERFORM pg_temp.family_kit('U' || n, 'single_color', n, pg_temp.comp('preta_m:' || n));
    mn := CASE WHEN n >= 7 THEN 3 ELSE 2 END;
    mx := CASE n WHEN 2 THEN 1 WHEN 3 THEN 2 WHEN 4 THEN 3 WHEN 5 THEN 3 WHEN 6 THEN 4 WHEN 7 THEN 4 ELSE 6 END;
    PERFORM pg_temp.family_kit('S' || n, 'mixed', n, NULL, jsonb_build_object('min_colors', mn, 'max_per_color', mx));
  END LOOP;
  PERFORM pg_temp.family_kit('NEUTRAS5', 'fixed', 5, pg_temp.comp('preta_m:2', 'nude_m:2', 'branca_m:1'));

  r := pg_temp.family_kit('U5', 'single_color', 5, pg_temp.comp('preta_m:5'));
  PERFORM pg_temp.eq(r->>'created', 'false', 'matriz repetida não recria o kit');
  PERFORM pg_temp.eq((r->>'variations_added')::int, 0, 'matriz repetida não recria variação');
  PERFORM pg_temp.eq((SELECT count(*)::int FROM kit_specs WHERE company_id = pg_temp.i('company')), 15, '15 kits (7 cor única + 7 sortidos + 1 fixo)');
END $$;

DO $$
BEGIN
  PERFORM pg_temp.eq(pg_temp.phys(), pg_temp.i('phys0'), 'criar kits não altera estoque físico');
  PERFORM pg_temp.eq((SELECT count(*)::int FROM stock_movements), pg_temp.i('moves0'), 'criar kits não gera movimentação');
  PERFORM pg_temp.eq((SELECT string_agg(sku_variation || '=' || pg_temp.total(id), ',' ORDER BY id) FROM product_variations WHERE id = pg_temp.i('preta_m')),
    'IL-preta-M-' || pg_temp.c('company') || '=100', 'SKU e saldo físico preservados');
END $$;

-- ─── Disponibilidade ────────────────────────────────────────────────────────
DO $$
BEGIN
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('U2')), 50, 'cor única 2 = 50');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('U3')), 33, 'cor única 3 = 33');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('U5')), 20, 'cor única 5 = 20');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('U10')), 10, 'cor única 10 = 10');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('NEUTRAS5')), 30, 'fixo limitado pelo gargalo (nude 60/2)');
  -- 230 peças, máx 3 por cor, 5 por kit: Σmin(s,3K) ≥ 5K → K=43 (130 ≤ …)
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('S5')),
    (SELECT max(k)::int FROM generate_series(0, 46) k WHERE
       least(100,3*k)+least(60,3*k)+least(40,3*k)+least(20,3*k)+least(10,3*k) >= 5*k), 'sortido: capacidade exata respeita máx. por cor');
  PERFORM pg_temp.expect_error(format(
    'INSERT INTO stock_balances(product_variation_id, stock_location_id, quantity) VALUES (%s, %s, 1)', pg_temp.i('S5'), pg_temp.i('loc')),
    'estoque próprio', 'sortido nunca tem saldo');
END $$;

-- ─── Sortido: prioridade por maior estoque e composição registrada ──────────
DO $$
DECLARE s int; r jsonb;
BEGIN
  r := public.rpc_simulate_mix_kit(pg_temp.i('company'), pg_temp.i('S5'), 1);
  PERFORM pg_temp.eq(r->>'possible', 'true', 'simulação possível');
  PERFORM pg_temp.eq(pg_temp.phys(), pg_temp.i('phys0'), 'simulação não movimenta');

  s := pg_temp.sell(pg_temp.i('S5'), 1);
  PERFORM pg_temp.eq(pg_temp.unit(s, 1), 'Preta:3,Nude:2', 'sortido 5 = 3 pretas + 2 nude');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta_m')), 97, 'preta 97');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('nude_m')), 58, 'nude 58');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('branca_m')), 40, 'branca intacta');
  PERFORM pg_temp.eq((SELECT unit_cost FROM sale_items WHERE sale_id = s), 27.00::numeric, 'custo do item = 3×5 + 2×6');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('S5')), 0, 'kit segue sem saldo após a venda');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta_p')), 7, 'outro tamanho nunca é tocado');
  INSERT INTO ctx VALUES ('sale_s5', s);
END $$;

-- Vários kits numa venda, cada um com a sua composição, conforme o estoque muda.
DO $$
DECLARE s int;
BEGIN
  PERFORM pg_temp.set_stock(pg_temp.i('preta_m'), 5);
  PERFORM pg_temp.set_stock(pg_temp.i('nude_m'), 4);
  PERFORM pg_temp.set_stock(pg_temp.i('branca_m'), 3);
  PERFORM pg_temp.set_stock(pg_temp.i('rose_m'), 0);
  PERFORM pg_temp.set_stock(pg_temp.i('marrom_m'), 0);
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('S3')), 4, '12 peças, máx 2 por cor → 4 kits de 3');
  s := pg_temp.sell(pg_temp.i('S3'), 2);
  PERFORM pg_temp.eq(pg_temp.unit(s, 1), 'Preta:2,Nude:1', 'kit 1');
  PERFORM pg_temp.eq((SELECT count(DISTINCT kit_unit_index)::int FROM sale_item_components WHERE sale_id = s), 2, 'dois kits registrados');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta_m')) + pg_temp.total(pg_temp.i('nude_m')) + pg_temp.total(pg_temp.i('branca_m')), 6, '6 peças consumidas');
  INSERT INTO ctx VALUES ('sale_s3', s);

  -- Troca parcial de kits com composições diferentes é recusada; o cancelamento usa o snapshot.
  IF (SELECT pg_temp.unit(s, 1) <> pg_temp.unit(s, 2)) THEN
    PERFORM pg_temp.expect_error(format(
      'SELECT public._restore_kit_components(%s, %s, (SELECT id FROM sale_items WHERE sale_id = %s), ''main_store'', 1, %s, ''exchange'', %L::uuid)',
      pg_temp.i('company'), s, s, pg_temp.i('loc'), pg_temp.c('user')), 'composições diferentes', 'troca parcial ambígua bloqueada');
  END IF;
  PERFORM public.rpc_cancel_sale(s, pg_temp.c('user')::uuid);
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta_m')), 5, 'cancelamento devolve preta');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('nude_m')), 4, 'cancelamento devolve nude');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('branca_m')), 3, 'cancelamento devolve branca');
END $$;

-- Cancelar usa o histórico, não o estoque atual; devolução total também.
DO $$
DECLARE s int;
BEGIN
  PERFORM pg_temp.set_stock(pg_temp.i('marrom_m'), 500);
  PERFORM public.rpc_cancel_sale(pg_temp.i('sale_s5'), pg_temp.c('user')::uuid);
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta_m')), 8, 'devolve as 3 pretas originais');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('marrom_m')), 500, 'não usa o estoque atual para reverter');
  s := pg_temp.sell(pg_temp.i('S5'), 2);
  PERFORM public.rpc_return_sale(s, pg_temp.c('user')::uuid);
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('marrom_m')), 500, 'devolução total recompõe a cor líder');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta_m')), 8, 'devolução total recompõe preta');
END $$;

-- Sem composição válida → indisponível e venda recusada inteira (nada baixado).
DO $$
DECLARE before int;
BEGIN
  PERFORM pg_temp.set_stock(pg_temp.i('preta_m'), 50);
  PERFORM pg_temp.set_stock(pg_temp.i('nude_m'), 0);
  PERFORM pg_temp.set_stock(pg_temp.i('branca_m'), 0);
  PERFORM pg_temp.set_stock(pg_temp.i('marrom_m'), 0);
  before := pg_temp.phys();
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('S5')), 0, 'só uma cor → sortido indisponível');
  PERFORM pg_temp.expect_error(format('SELECT pg_temp.sell(%s, 1)', pg_temp.i('S5')), 'insuficiente', 'venda sem composição válida recusada');
  PERFORM pg_temp.eq(pg_temp.phys(), before, 'nada baixado');
  PERFORM pg_temp.expect_error(format('SELECT pg_temp.sell(%s, 6)', pg_temp.i('U10')), 'insuficiente', 'cor única sem saldo recusada');
END $$;

-- Cor excluída e estoque de segurança.
DO $$
BEGIN
  PERFORM pg_temp.set_stock(pg_temp.i('nude_m'), 10);
  PERFORM pg_temp.set_stock(pg_temp.i('marrom_m'), 1000);
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S5_prod'), 2, 3, 0, ARRAY[pg_temp.i('color_marrom')], 'S5-sem-marrom');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('S5')), 5, 'cor excluída não conta: preta 50 + nude 10 → 5');
  PERFORM pg_temp.eq(pg_temp.unit(pg_temp.sell(pg_temp.i('S5'), 1), 1), 'Preta:3,Nude:2', 'cor excluída nunca entra');
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S5_prod'), 2, 3, 5, ARRAY[pg_temp.i('color_marrom')], 'S5-sem-marrom');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('S5')), 1, 'segurança 5 por cor: nude 8-5=3');
END $$;

-- Família: kit não entra; componente de fora é recusado; isolamento.
SELECT pg_temp.expect_error(format('UPDATE products SET color_group_id = %s WHERE id = %s', pg_temp.i('family'), pg_temp.i('U2_prod')),
  'não pode ser membro', 'kit não vira membro de família');
SELECT pg_temp.expect_error(format('INSERT INTO product_kit_components(company_id, kit_product_variation_id, component_product_variation_id, quantity) VALUES (%s, %s, %s, 1)',
  pg_temp.i('company'), pg_temp.i('S2'), pg_temp.i('preta_m')), 'não aceita composição fixa', 'sortido não aceita componente fixo');
SELECT pg_temp.expect_error(format('DELETE FROM product_color_groups WHERE id = %s', pg_temp.i('family')), 'violates', 'família com kits não é apagada');

-- ─── Fila: mudança física alcança os dependentes ────────────────────────────
DO $$
BEGIN
  DELETE FROM stock_availability_changes;
  PERFORM pg_temp.set_stock(pg_temp.i('preta_m'), 49);
  PERFORM pg_temp.eq((SELECT bool_and(EXISTS (SELECT 1 FROM stock_availability_changes q WHERE q.product_variation_id = pg_temp.i(k)))
    FROM unnest(ARRAY['preta_m', 'U2', 'U5', 'NEUTRAS5', 'S2', 'S10']) k), true, 'unitário, cor única, fixo e sortidos enfileirados');
  DELETE FROM stock_availability_changes;
  UPDATE products SET color_group_id = NULL WHERE id = pg_temp.i('prod_nude');
  PERFORM pg_temp.eq(EXISTS (SELECT 1 FROM stock_availability_changes WHERE product_variation_id = pg_temp.i('S2')), true, 'sair da família recalcula o sortido');
  UPDATE products SET color_group_id = pg_temp.i('family') WHERE id = pg_temp.i('prod_nude');
END $$;

-- ─── Mesmo kit em dois canais (vínculo genérico) ────────────────────────────
DO $$
DECLARE ml bigint; sh bigint;
BEGIN
  INSERT INTO company_integrations (company_id, provider, external_account_id, status) VALUES (pg_temp.i('company'), 'mercadolivre', 'ml-' || pg_temp.c('company'), 'active') RETURNING id INTO ml;
  INSERT INTO company_integrations (company_id, provider, external_account_id, status) VALUES (pg_temp.i('company'), 'shopee', 'sh-' || pg_temp.c('company'), 'active') RETURNING id INTO sh;
  INSERT INTO channel_listings (company_id, integration_id, provider, product_id, product_variation_id, seller_sku, external_listing_id, local_status, max_quantity)
  VALUES (pg_temp.i('company'), ml, 'mercadolivre', pg_temp.i('S5_prod'), pg_temp.i('S5'), 'x', 'MLB-1', 'active', 3),
         (pg_temp.i('company'), sh, 'shopee', pg_temp.i('S5_prod'), pg_temp.i('S5'), 'x', 'SH-1', 'active', NULL);
  PERFORM pg_temp.eq((SELECT count(*)::int FROM channel_listings WHERE product_variation_id = pg_temp.i('S5')), 2, 'um kit, dois canais');
  PERFORM pg_temp.eq((SELECT count(*)::int FROM products p JOIN kit_specs k ON k.product_id = p.id WHERE k.signature = 'S5-sem-marrom'), 1, 'sem duplicar o kit');
END $$;

-- ─── Pedido de canal: mesmo fluxo central, sem duplicar ─────────────────────
DO $$
DECLARE ml bigint; o jsonb; r jsonb; co bigint; before int; pays jsonb;
BEGIN
  PERFORM pg_temp.set_stock(pg_temp.i('preta_m'), 40);
  PERFORM pg_temp.set_stock(pg_temp.i('nude_m'), 30);
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S5_prod'), 2, 3, 0, '{}', 'S5-sem-marrom');
  SELECT id INTO ml FROM company_integrations WHERE company_id = pg_temp.i('company') AND provider = 'mercadolivre';
  o := public.rpc_upsert_channel_order(pg_temp.i('company'), ml, 'mercadolivre',
    jsonb_build_object('external_order_id', 'ORD-1', 'gross_amount', 99, 'marketplace_fees', 0, 'currency', 'BRL'),
    jsonb_build_array(jsonb_build_object('external_item_id', 'MLB-1', 'quantity', 1, 'unit_price', 99,
      'product_variation_id', pg_temp.i('S5'), 'mapping_status', 'mapped',
      'channel_listing_id', (SELECT id FROM channel_listings WHERE external_listing_id = 'MLB-1' AND company_id = pg_temp.i('company')))));
  co := (o->>'channel_order_id')::bigint;
  pays := jsonb_build_array(jsonb_build_object('method', 'pix', 'net_amount', 99));
  before := pg_temp.phys();
  r := public.rpc_import_channel_order(pg_temp.i('company'), co, pg_temp.c('user')::uuid, pays);
  PERFORM pg_temp.eq(r->>'result', 'imported', 'pedido de kit sortido importado pelo fluxo central');
  PERFORM pg_temp.eq(before - pg_temp.phys(), 5, 'baixa só os 5 componentes físicos');
  r := public.rpc_import_channel_order(pg_temp.i('company'), co, pg_temp.c('user')::uuid, pays);
  PERFORM pg_temp.eq(r->>'result', 'already_imported', 'notificação repetida não duplica venda');
  PERFORM pg_temp.eq(before - pg_temp.phys(), 5, 'sem segunda baixa');
END $$;

DO $$ BEGIN RAISE NOTICE 'family_kits: TODOS OS CENÁRIOS PASSARAM'; END $$;
ROLLBACK;
