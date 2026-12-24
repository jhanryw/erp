-- =============================================================================
-- family_kits_stock.test.sql — estoque CENTRAL e compartilhado (202612231000)
-- Exemplo das 10 calcinhas, vários sortidos no mesmo pedido, operações que não
-- movimentam estoque, fan-out para anúncios e cancelamento. BEGIN/ROLLBACK.
--   PGOPTIONS='-c app.stock_rpc=1' psql -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/tests/family_kits_stock.test.sql
-- NUNCA em produção. Sucesso = "NOTICE: family_kits_stock: TODOS OS CENÁRIOS PASSARAM".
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

-- [[variação, qtd], …] → venda de vários itens pelo fluxo central.
CREATE FUNCTION pg_temp.order_(VARIADIC p text[]) RETURNS int LANGUAGE plpgsql AS $$
BEGIN
  RETURN (public.rpc_create_sale(
    p_customer_id => pg_temp.i('customer'), p_seller_id => pg_temp.c('user')::uuid, p_payment_method => 'pix'::payment_method,
    p_sale_origin => NULL, p_discount_amount => 0, p_cashback_used => 0, p_shipping_charged => 0, p_notes => 'teste',
    p_items => (SELECT jsonb_agg(jsonb_build_object('product_variation_id', pg_temp.i(split_part(x, ':', 1)),
                  'quantity', split_part(x, ':', 2)::int, 'unit_price', 99, 'unit_cost', 0) ORDER BY o)
                FROM unnest(p) WITH ORDINALITY u(x, o)),
    p_system_user_id => pg_temp.c('user')::uuid, p_stock_mode => 'online_priority')->>'id')::int;
END $$;
-- "Preta:2,Nude:1 | Preta:3,…" — todos os kits sortidos de uma venda, na ordem dos itens.
CREATE FUNCTION pg_temp.units(p_sale int) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(comp, ' | ' ORDER BY item, unit) FROM (
    SELECT item, unit, string_agg(color || ':' || q, ',' ORDER BY q DESC, color) AS comp FROM (
      SELECT s.sale_item_id AS item, s.kit_unit_index AS unit, v.value AS color, SUM(s.quantity) AS q
      FROM sale_item_components s
      JOIN product_variation_attributes a ON a.product_variation_id = s.component_product_variation_id
      JOIN variation_types t ON t.id = a.variation_type_id AND t.slug = 'cor'
      JOIN variation_values v ON v.id = a.variation_value_id
      WHERE s.sale_id = p_sale AND s.kit_unit_index > 0 GROUP BY 1, 2, 3) x
    GROUP BY item, unit) y $$;
-- Um kit fora das próprias regras (peças, mín. de cores, máx. por cor)?
CREATE FUNCTION pg_temp.broken_units(p_sale int) RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM (
    SELECT ks.pieces, ks.min_colors, ks.max_per_color, SUM(x.q) AS total, COUNT(*) AS colors, MAX(x.q) AS biggest
    FROM (SELECT sale_item_id, kit_unit_index, kit_product_variation_id, component_product_variation_id, SUM(quantity) AS q
          FROM sale_item_components WHERE sale_id = p_sale AND kit_unit_index > 0 GROUP BY 1, 2, 3, 4) x
    JOIN product_variations kv ON kv.id = x.kit_product_variation_id
    JOIN kit_specs ks ON ks.product_id = kv.product_id
    GROUP BY x.sale_item_id, x.kit_unit_index, ks.pieces, ks.min_colors, ks.max_per_color
  ) k WHERE total <> pieces OR colors < min_colors OR biggest > max_per_color $$;
CREATE FUNCTION pg_temp.abc(a int, b int, c int) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.set_stock(pg_temp.i('preta'), a), pg_temp.set_stock(pg_temp.i('nude'), b), pg_temp.set_stock(pg_temp.i('branca'), c) $$;
CREATE FUNCTION pg_temp.bal() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.total(pg_temp.i('preta')) || ',' || pg_temp.total(pg_temp.i('nude')) || ',' || pg_temp.total(pg_temp.i('branca')) $$;

-- Cria kit de família (tamanho M) e guarda variação/produto em ctx.
CREATE FUNCTION pg_temp.kit(p_key text, p_type text, p_pieces int, p_extra jsonb DEFAULT '{}'::jsonb, p_color text DEFAULT 'preta')
RETURNS void LANGUAGE plpgsql AS $$
DECLARE r jsonb; v jsonb;
BEGIN
  v := jsonb_build_object('sku_variation', p_key || '-M-' || pg_temp.c('company'), 'size_value_id', pg_temp.i('size'));
  IF p_type <> 'mixed' THEN
    v := v || jsonb_build_object('components', jsonb_build_array(jsonb_build_object('component_product_variation_id', pg_temp.i(p_color), 'quantity', p_pieces)));
  END IF;
  r := public.rpc_create_family_kit(pg_temp.c('user')::uuid,
    jsonb_build_object('family_id', pg_temp.i('family'), 'composition_type', p_type, 'pieces', p_pieces, 'signature', p_key || pg_temp.c('company')) || p_extra,
    jsonb_build_object('name', 'Kit ' || p_key, 'sku', p_key || '-' || pg_temp.c('company'), 'base_price', 49.9, 'category_id', pg_temp.i('cat')),
    jsonb_build_array(v));
  INSERT INTO ctx VALUES (p_key || '_prod', r->>'product_id');
  INSERT INTO ctx SELECT p_key, id::text FROM product_variations WHERE sku_variation = p_key || '-M-' || pg_temp.c('company');
END $$;
CREATE FUNCTION pg_temp.listing(p_key text, p_integration text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO channel_listings (company_id, integration_id, provider, product_id, product_variation_id, seller_sku, external_listing_id, local_status)
  SELECT pg_temp.i('company'), i.id, i.provider, pv.product_id, pv.id, p_key, p_integration || '-' || p_key, 'active'
  FROM company_integrations i, product_variations pv
  WHERE i.company_id = pg_temp.i('company') AND i.provider = p_integration AND pv.id = pg_temp.i(p_key) $$;
-- Processa a fila e devolve os anúncios que precisam reenviar quantidade.
CREATE FUNCTION pg_temp.fanout() RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text;
BEGIN
  PERFORM public.rpc_process_stock_availability_changes(1000, 'teste');
  SELECT COALESCE(string_agg(DISTINCT seller_sku, ',' ORDER BY seller_sku), '') INTO r
  FROM channel_listings WHERE company_id = pg_temp.i('company') AND stock_sync_pending;
  UPDATE channel_listings SET stock_sync_pending = false WHERE company_id = pg_temp.i('company');
  RETURN r;
END $$;

-- ─── Fixtures: 10 pretas M (+ nude e branca zeradas) ────────────────────────
DO $$
DECLARE c int; u uuid := gen_random_uuid(); loc int; cat int; cust int; fam bigint; tc int; tt int; size int; col int; prod int; pv int; r record;
BEGIN
  INSERT INTO companies (name, slug) VALUES ('TESTE ESTOQUE', 'teste-estoque-' || u) RETURNING id INTO c;
  INSERT INTO auth.users (id) VALUES (u);
  INSERT INTO users (id, name, role, company_id) VALUES (u, 'Teste', 'admin', c);
  INSERT INTO stock_locations (company_id, name, slug, is_main_store, priority) VALUES (c, 'Loja', 'loja', true, 1) RETURNING id INTO loc;
  INSERT INTO categories (name, slug, company_id) VALUES ('Calcinhas', 'est-' || c, c) RETURNING id INTO cat;
  INSERT INTO customers (name, company_id) VALUES ('Cliente', c) RETURNING id INTO cust;
  SELECT id INTO tc FROM variation_types WHERE slug = 'cor';
  IF tc IS NULL THEN INSERT INTO variation_types (name, slug) VALUES ('Cor', 'cor') RETURNING id INTO tc; END IF;
  SELECT id INTO tt FROM variation_types WHERE slug = 'tamanho';
  IF tt IS NULL THEN INSERT INTO variation_types (name, slug) VALUES ('Tamanho', 'tamanho') RETURNING id INTO tt; END IF;
  INSERT INTO variation_values (variation_type_id, value, slug) VALUES (tt, 'M-' || c, 'm-' || c) RETURNING id INTO size;
  INSERT INTO ctx VALUES ('company', c), ('user', u), ('loc', loc), ('cat', cat), ('customer', cust), ('size', size);

  -- produtos primeiro, SEM família: criar a família e associar não move estoque.
  FOR r IN SELECT * FROM (VALUES ('preta', 'Preta', 10), ('nude', 'Nude', 0), ('branca', 'Branca', 0)) v(k, label, qty) LOOP
    INSERT INTO variation_values (variation_type_id, value, slug) VALUES (tc, r.label, r.k || '-' || c) RETURNING id INTO col;
    INSERT INTO products (name, sku, category_id, base_cost, base_price, company_id, tipo, modelo, ano)
      VALUES ('Low ' || r.label, 'LW-' || r.k || c, cat, 5, 20, c, 'calcinha', r.k, '2026') RETURNING id INTO prod;
    INSERT INTO product_variations (product_id, sku_variation) VALUES (prod, 'LW-' || r.k || '-M-' || c) RETURNING id INTO pv;
    INSERT INTO product_variation_attributes (product_variation_id, variation_type_id, variation_value_id) VALUES (pv, tc, col), (pv, tt, size);
    INSERT INTO ctx VALUES (r.k, pv), (r.k || '_prod', prod), (r.k || '_color', col);
    PERFORM pg_temp.set_stock(pv, r.qty);
  END LOOP;
  INSERT INTO ctx VALUES ('phys0', pg_temp.phys()), ('moves0', (SELECT count(*) FROM stock_movements));

  INSERT INTO product_color_groups (company_id, name) VALUES (c, 'Low') RETURNING id INTO fam;
  INSERT INTO ctx VALUES ('family', fam);
  UPDATE products SET color_group_id = fam WHERE company_id = c;
  INSERT INTO company_integrations (company_id, provider, external_account_id, status)
    SELECT c, p, p || c, 'active' FROM unnest(ARRAY['mercadolivre', 'shopee']) p;
END $$;

CREATE FUNCTION pg_temp.untouched(label text) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.eq(pg_temp.phys() || '/' || (SELECT count(*) FROM stock_movements), pg_temp.c('phys0') || '/' || pg_temp.c('moves0'), 'sem movimentação: ' || label) $$;

-- ─── Nenhuma operação de catálogo/anúncio movimenta estoque ─────────────────
DO $$
DECLARE n int;
BEGIN
  PERFORM pg_temp.untouched('criar família e associar produtos');
  -- anúncio unitário já existente ANTES da matriz
  PERFORM pg_temp.listing('preta', 'mercadolivre');
  PERFORM pg_temp.fanout();
  FOREACH n IN ARRAY ARRAY[2,3,4,5,6,7,10] LOOP PERFORM pg_temp.kit('U' || n, 'single_color', n); END LOOP;
  PERFORM pg_temp.untouched('matriz de kits fixos');
  PERFORM pg_temp.kit('S3', 'mixed', 3, '{"min_colors":2,"max_per_color":2}');
  PERFORM pg_temp.kit('S5', 'mixed', 5, '{"min_colors":2,"max_per_color":3}');
  PERFORM pg_temp.kit('S10', 'mixed', 10, '{"min_colors":3,"max_per_color":6}');
  PERFORM pg_temp.untouched('criar kits sortidos');
  PERFORM pg_temp.eq(pg_temp.fanout(), '', 'matriz não marca anúncio existente para reenvio');
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S3_prod'), 2, 2, 0, '{}', 'S3' || pg_temp.c('company'));
  PERFORM pg_temp.untouched('editar regras');
  PERFORM public.rpc_simulate_mix_kit(pg_temp.i('company'), pg_temp.i('S3'), 3);
  PERFORM pg_temp.untouched('simular composição');
  PERFORM pg_temp.listing('U3', 'mercadolivre');
  PERFORM pg_temp.listing('U5', 'mercadolivre');
  PERFORM pg_temp.listing('U10', 'mercadolivre');
  PERFORM pg_temp.listing('S3', 'mercadolivre');
  PERFORM pg_temp.listing('U3', 'shopee');
  PERFORM pg_temp.untouched('vincular kits a anúncios de dois marketplaces');
  UPDATE channel_listings SET max_quantity = 1, stock_sync_pending = true WHERE company_id = pg_temp.i('company') AND seller_sku = 'U3';
  PERFORM pg_temp.untouched('alterar limite anunciado');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('preta')), 10, 'kits cadastrados não reduzem a unidade');
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('U3')), 3, 'limite do anúncio não altera a disponibilidade virtual');
  PERFORM pg_temp.fanout();
END $$;

-- ─── Exemplo das 10 calcinhas pretas M ──────────────────────────────────────
CREATE FUNCTION pg_temp.matrix() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(pg_temp.avail(pg_temp.i(k))::text, ',' ORDER BY o)
  FROM unnest(ARRAY['preta','U2','U3','U4','U5','U6','U7','U10']) WITH ORDINALITY u(k, o) $$;
DO $$
DECLARE s1 int; s2 int;
BEGIN
  PERFORM pg_temp.eq(pg_temp.matrix(), '10,5,3,2,2,1,1,1', '10 peças: unitário e kits 2..10');
  -- dois kits de 3 vendidos (pedido de marketplace usa o mesmo fluxo central)
  s1 := pg_temp.order_('U3:2');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta')), 4, 'estoque físico 4');
  PERFORM pg_temp.eq(pg_temp.fanout(), 'U10,U3,U5,preta', 'venda de kit recalcula unitário e demais kits, em todos os canais');
  -- uma calcinha na loja física
  s2 := pg_temp.order_('preta:1');
  PERFORM pg_temp.eq(pg_temp.total(pg_temp.i('preta')), 3, 'estoque físico 3');
  PERFORM pg_temp.eq(pg_temp.matrix(), '3,1,1,0,0,0,0,0', '3 peças: unitário 3, kit 2 = 1, kit 3 = 1, maiores indisponíveis');
  PERFORM pg_temp.eq(pg_temp.fanout(), 'preta', 'só reenvia quem mudou de quantidade');
  -- reposição
  PERFORM pg_temp.set_stock(pg_temp.i('preta'), 10);
  PERFORM pg_temp.eq(pg_temp.matrix(), '10,5,3,2,2,1,1,1', 'reposição recompõe todas as ofertas');
  PERFORM pg_temp.eq(pg_temp.fanout(), 'U10,U3,U5,preta', 'reposição reenvia os anúncios');
  PERFORM pg_temp.eq((SELECT count(*)::int FROM stock_balances sb JOIN product_variations v ON v.id = sb.product_variation_id
    JOIN products p ON p.id = v.product_id WHERE p.company_id = pg_temp.i('company') AND p.product_kind = 'kit'), 0, 'nenhum kit tem estoque próprio');
END $$;

-- ─── Venda do unitário/kit alcança o sortido; sem dupla baixa ───────────────
DO $$
DECLARE s int; before int;
BEGIN
  PERFORM pg_temp.abc(10, 4, 4);
  PERFORM pg_temp.fanout();
  before := pg_temp.phys();
  s := pg_temp.order_('preta:6');
  PERFORM pg_temp.eq(before - pg_temp.phys(), 6, 'unitário baixa uma vez');
  PERFORM pg_temp.eq(position('S3' IN pg_temp.fanout()) > 0, true, 'venda do unitário alcança o sortido anunciado');
  before := pg_temp.phys();
  s := pg_temp.order_('S3:1', 'U2:1', 'preta:1');
  PERFORM pg_temp.eq(before - pg_temp.phys(), 6, 'sortido + kit + unidade: exatamente 6 peças');
  PERFORM pg_temp.eq((SELECT count(*)::int FROM stock_movements m WHERE m.reference_id = s::text AND m.movement_type = 'sale'),
    (SELECT count(*)::int FROM sale_item_components WHERE sale_id = s) + 1, 'um movimento por consumo registrado');
  PERFORM pg_temp.eq((SELECT -SUM(quantity)::int FROM stock_movements WHERE reference_id = s::text), 6, 'ledger = 6 peças');
END $$;

-- ─── Vários sortidos no mesmo pedido ────────────────────────────────────────
DO $$
DECLARE s int; before int; cost numeric; fin numeric;
BEGIN
  -- guloso item a item recusaria: o 1º levaria as 2 pretas e o 2º ficaria sem 2 cores
  PERFORM pg_temp.kit('A2', 'mixed', 2, '{"min_colors":1,"max_per_color":2}');
  PERFORM pg_temp.kit('B2', 'mixed', 2, '{"min_colors":2,"max_per_color":1}');
  PERFORM pg_temp.abc(2, 2, 0);
  s := pg_temp.order_('A2:1', 'B2:1');
  PERFORM pg_temp.eq(pg_temp.units(s), 'Nude:1,Preta:1 | Nude:1,Preta:1', 'composição global: os dois kits saem');
  PERFORM pg_temp.eq(pg_temp.bal(), '0,0,0', 'consome exatamente o estoque');

  -- 3 + 5 + 2×10 com estoque EXATO, nas duas ordens
  PERFORM pg_temp.abc(12, 10, 6);
  s := pg_temp.order_('S3:1', 'S5:1', 'S10:2');
  PERFORM pg_temp.eq(pg_temp.bal(), '0,0,0', '3+5+10+10 = 28 peças exatas');
  PERFORM pg_temp.eq(pg_temp.broken_units(s), 0, 'cada kit respeita as próprias regras');
  PERFORM public.rpc_cancel_sale(s, pg_temp.c('user')::uuid);
  PERFORM pg_temp.eq(pg_temp.bal(), '12,10,6', 'cancelamento devolve exatamente o consumido');
  s := pg_temp.order_('S10:2', 'S5:1', 'S3:1');
  PERFORM pg_temp.eq(pg_temp.bal(), '0,0,0', 'ordem inversa também atende');
  PERFORM pg_temp.eq(pg_temp.broken_units(s), 0, 'regras na ordem inversa');

  -- uma peça a menos: recusa inteira, nada baixado nem registrado
  PERFORM pg_temp.abc(12, 10, 5);
  before := (SELECT count(*) FROM sales WHERE company_id = pg_temp.i('company'));
  PERFORM pg_temp.expect_error($q$SELECT pg_temp.order_('S3:1', 'S5:1', 'S10:2')$q$, 'insuficiente', 'sem composição global → pedido recusado');
  PERFORM pg_temp.eq(pg_temp.bal(), '12,10,5', 'atômico: nada baixado');
  PERFORM pg_temp.eq((SELECT count(*)::int FROM sales WHERE company_id = pg_temp.i('company')), before::int, 'atômico: venda não criada');

  -- CMV e financeiro do pedido multi-sortido, e sua reversão
  PERFORM pg_temp.abc(30, 20, 10);
  s := pg_temp.order_('S3:1', 'S10:1', 'preta:2');
  SELECT SUM(quantity * unit_cost) INTO cost FROM sale_items WHERE sale_id = s;
  PERFORM pg_temp.eq(cost, (SELECT SUM(quantity * unit_cost) FROM sale_item_components WHERE sale_id = s), 'CMV dos kits = componentes (unidade avulsa leva o custo enviado, zero no teste)');
  SELECT SUM(amount) INTO fin FROM finance_entries WHERE sale_id = s AND type = 'income';
  PERFORM pg_temp.eq(fin, (SELECT total FROM sales WHERE id = s), 'receita = total da venda');
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S10_prod'), 1, 10, 0, '{}', 'S10' || pg_temp.c('company'));
  cost := (SELECT COALESCE(SUM(quantity), 0) FROM sale_item_components WHERE sale_id = s AND component_product_variation_id = pg_temp.i('branca'));
  PERFORM pg_temp.set_stock(pg_temp.i('branca'), 900);
  PERFORM public.rpc_cancel_sale(s, pg_temp.c('user')::uuid);
  PERFORM pg_temp.eq(pg_temp.bal(), '30,20,' || (900 + cost::int), 'cancelar usa o snapshot, não as regras/estoque atuais');
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S10_prod'), 3, 6, 0, '{}', 'S10' || pg_temp.c('company'));
END $$;

-- ─── Cancelamento parcial de sortido: bloqueado, nada muda ──────────────────
DO $$
DECLARE s int; r jsonb; before text;
BEGIN
  IF to_regprocedure('public.rpc_preview_partial_cancel(int,uuid,jsonb)') IS NULL THEN
    RAISE NOTICE 'pulado: cancelamento parcial (202611231000) não aplicado neste banco'; RETURN;
  END IF;
  PERFORM pg_temp.abc(20, 20, 20);
  s := pg_temp.order_('S3:2');
  before := pg_temp.bal();
  r := public.rpc_preview_partial_cancel(s, pg_temp.c('user')::uuid,
    (SELECT jsonb_agg(jsonb_build_object('sale_item_id', id, 'quantity', 1, 'disposition', 'restock_now')) FROM sale_items WHERE sale_id = s));
  PERFORM pg_temp.eq(position('kit_not_supported' IN r::text) > 0, true, 'parcial de kit devolve bloqueio com motivo');
  PERFORM pg_temp.eq(pg_temp.bal(), before, 'prévia bloqueada não movimenta');
END $$;

-- ─── Prioridade por maior saldo ─────────────────────────────────────────────
DO $$
DECLARE s int;
BEGIN
  PERFORM pg_temp.abc(100, 3, 2);
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S5:1')), 'Preta:3,Nude:2', 'desequilibrado: líder até o máximo');
  PERFORM pg_temp.abc(5, 5, 5);
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S3:1')), 'Preta:2,Nude:1', 'empate: ordem estável, sem dividir igualmente');
  PERFORM pg_temp.abc(9, 8, 1);
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S3:1')), 'Preta:2,Nude:1', 'vendas sucessivas 1');
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S3:1')), 'Preta:2,Nude:1', 'vendas sucessivas 2: empatou em 7');
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S3:1')), 'Nude:2,Preta:1', 'vendas sucessivas 3: nude passou a líder');
  PERFORM pg_temp.abc(9, 8, 1);
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S3:3')), 'Preta:2,Nude:1 | Preta:2,Nude:1 | Nude:2,Preta:1', 'três no pedido = três vendas seguidas');
  PERFORM pg_temp.abc(100, 1, 0);
  PERFORM pg_temp.eq(pg_temp.avail(pg_temp.i('S5')), 0, 'diversidade mínima + máximo por cor: indisponível');
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S5_prod'), 2, 3, 0, ARRAY[pg_temp.i('preta_color')], 'S5' || pg_temp.c('company'));
  PERFORM pg_temp.abc(100, 10, 10);
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S5:1')), 'Nude:3,Branca:2', 'cor excluída nunca entra');
  PERFORM public.rpc_update_mix_kit_rules(pg_temp.c('user')::uuid, pg_temp.i('S5_prod'), 2, 3, 4, '{}', 'S5' || pg_temp.c('company'));
  PERFORM pg_temp.abc(4, 7, 6);
  PERFORM pg_temp.eq(pg_temp.units(pg_temp.order_('S5:1')), 'Nude:3,Branca:2', 'estoque de segurança preservado');
  PERFORM pg_temp.eq(pg_temp.bal(), '4,4,4', 'fica exatamente a reserva');
END $$;

DO $$ BEGIN RAISE NOTICE 'family_kits_stock: TODOS OS CENÁRIOS PASSARAM'; END $$;
ROLLBACK;
