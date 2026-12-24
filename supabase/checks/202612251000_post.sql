-- Pós-validação SOMENTE LEITURA de 202612251000_catalog_commercial.sql.
-- As linhas "dados:*" têm de ser idênticas às do pré; as linhas "ok:*" têm de ser true.
BEGIN READ ONLY;
SELECT * FROM (
  SELECT 'requisito:channel_listing_groups' AS item, (to_regclass('public.channel_listing_groups') IS NOT NULL)::text AS valor
  UNION ALL SELECT 'requisito:kit_specs', (to_regclass('public.kit_specs') IS NOT NULL)::text
  UNION ALL SELECT 'requisito:product_color_groups', (to_regclass('public.product_color_groups') IS NOT NULL)::text
  UNION ALL SELECT 'ok:tabela', (to_regclass('public.catalog_profiles') IS NOT NULL)::text
  UNION ALL SELECT 'ok:rls', relrowsecurity::text FROM pg_class WHERE oid = 'public.catalog_profiles'::regclass
  UNION ALL SELECT 'ok:anon_sem_acesso', (NOT has_table_privilege('anon', 'public.catalog_profiles', 'SELECT,INSERT,UPDATE,DELETE'))::text
  UNION ALL SELECT 'ok:authenticated_sem_acesso', (NOT has_table_privilege('authenticated', 'public.catalog_profiles', 'SELECT,INSERT,UPDATE,DELETE'))::text
  UNION ALL SELECT 'ok:service_role', has_table_privilege('service_role', 'public.catalog_profiles', 'SELECT,INSERT,UPDATE,DELETE')::text
  UNION ALL SELECT 'ok:modalidade_combined', (pg_get_constraintdef(oid) LIKE '%combined%')::text FROM pg_constraint WHERE conname = 'channel_listing_groups_modality_check'
  UNION ALL SELECT 'ok:conta_obrigatoria_no_ml', count(*)::int::boolean::text FROM pg_constraint WHERE conname = 'channel_listing_groups_account_required'
  UNION ALL SELECT 'dados:products', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM products t
  UNION ALL SELECT 'dados:product_variations', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM product_variations t
  UNION ALL SELECT 'dados:product_kit_components', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM product_kit_components t
  UNION ALL SELECT 'dados:kit_specs', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM kit_specs t
  UNION ALL SELECT 'dados:stock_balances', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM stock_balances t
  UNION ALL SELECT 'dados:channel_listings', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM channel_listings t
  UNION ALL SELECT 'dados:channel_listing_groups', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM channel_listing_groups t
  UNION ALL SELECT 'dados:channel_listing_group_items', count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '') FROM channel_listing_group_items t
) r ORDER BY item;
ROLLBACK;
