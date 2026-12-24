-- Agrupamentos de anúncios (202612241000). Roda em banco DESCARTÁVEL; desfaz tudo no final.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/channel_listing_groups.test.sql
BEGIN;

DO $$
DECLARE
  v_c1 int; v_c2 int; v_int bigint; v_fam bigint; v_p int; v_v int; v_g bigint; v_other int;
  v_stock bigint; v_rows bigint; v_cat int;

BEGIN
  SELECT count(*), COALESCE(sum(quantity), 0) INTO v_rows, v_stock FROM stock_balances;

  INSERT INTO companies (name, slug) VALUES ('Grupo A', 'grp-a') RETURNING id INTO v_c1;
  INSERT INTO companies (name, slug) VALUES ('Grupo B', 'grp-b') RETURNING id INTO v_c2;
  INSERT INTO categories (name, slug) VALUES ('Grupo teste', 'grp-cat') RETURNING id INTO v_cat;
  INSERT INTO company_integrations (company_id, provider) VALUES (v_c1, 'mercadolivre') RETURNING id INTO v_int;
  INSERT INTO product_color_groups (company_id, name) VALUES (v_c1, 'Invisible Low') RETURNING id INTO v_fam;
  INSERT INTO products (company_id, category_id, name, sku, base_price, base_cost, tipo, modelo, ano) VALUES (v_c1, v_cat, 'Kit 3 Preto', 'GRP-K3', 59.9, 20, 'calcinha', 'teste', '2026') RETURNING id INTO v_p;
  INSERT INTO product_variations (product_id, sku_variation) VALUES (v_p, 'GRP-K3-PM') RETURNING id INTO v_v;
  INSERT INTO products (company_id, category_id, name, sku, base_price, base_cost, tipo, modelo, ano) VALUES (v_c2, v_cat, 'Outra', 'GRP-B', 10, 1, 'calcinha', 'teste', '2026') RETURNING id INTO v_other;

  INSERT INTO channel_listing_groups (company_id, integration_id, provider, family_id, name, modality, pieces, mode)
  VALUES (v_c1, v_int, 'mercadolivre', v_fam, 'Oferta', 'single_color', 3, 'grouped') RETURNING id INTO v_g;
  INSERT INTO channel_listing_group_items (group_id, company_id, product_id, product_variation_id, option_key, size_id)
  VALUES (v_g, v_c1, v_p, v_v, 'c1', 1);

  -- mesma variação duas vezes no mesmo agrupamento
  BEGIN
    INSERT INTO channel_listing_group_items (group_id, company_id, product_id, product_variation_id, option_key)
    VALUES (v_g, v_c1, v_p, v_v, 'c1');
    RAISE EXCEPTION 'FALHOU: item duplicado';
  EXCEPTION WHEN unique_violation THEN NULL; END;

  -- outra empresa não usa a integração/família nem o item
  BEGIN
    INSERT INTO channel_listing_groups (company_id, integration_id, provider, family_id, name, modality, pieces, mode)
    VALUES (v_c2, v_int, 'mercadolivre', v_fam, 'x', 'single_color', 3, 'grouped');
    RAISE EXCEPTION 'FALHOU: integração de outra empresa';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'FALHOU%' THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO channel_listing_group_items (group_id, company_id, product_id, product_variation_id, option_key)
    VALUES (v_g, v_c2, v_other, v_v, 'c1');
    RAISE EXCEPTION 'FALHOU: item de outra empresa';
  EXCEPTION WHEN raise_exception THEN IF SQLERRM LIKE 'FALHOU%' THEN RAISE; END IF; END;

  -- unidade ⇔ 1 peça
  BEGIN
    INSERT INTO channel_listing_groups (company_id, integration_id, provider, family_id, name, modality, pieces, mode)
    VALUES (v_c1, v_int, 'mercadolivre', v_fam, 'x', 'unit', 3, 'grouped');
    RAISE EXCEPTION 'FALHOU: unidade com 3 peças';
  EXCEPTION WHEN check_violation THEN NULL; END;

  IF has_table_privilege('authenticated', 'channel_listing_groups', 'SELECT')
     OR has_table_privilege('anon', 'channel_listing_group_items', 'SELECT')
     OR NOT has_table_privilege('service_role', 'channel_listing_group_items', 'INSERT') THEN
    RAISE EXCEPTION 'FALHOU: privilégios';
  END IF;

  DELETE FROM channel_listing_groups WHERE id = v_g;
  IF EXISTS (SELECT 1 FROM channel_listing_group_items WHERE group_id = v_g) THEN RAISE EXCEPTION 'FALHOU: cascade'; END IF;
  IF NOT EXISTS (SELECT 1 FROM product_variations WHERE id = v_v) THEN RAISE EXCEPTION 'FALHOU: apagou variação'; END IF;

  IF (SELECT count(*) FROM stock_balances) <> v_rows OR (SELECT COALESCE(sum(quantity), 0) FROM stock_balances) <> v_stock THEN
    RAISE EXCEPTION 'FALHOU: mexeu no estoque';
  END IF;
  RAISE NOTICE 'OK: agrupamentos de anúncios';
END $$;

ROLLBACK;
