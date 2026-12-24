-- Pré-validação SOMENTE LEITURA de 202612251000_catalog_commercial.sql.
-- Rode antes, guarde o resultado e compare com o pós (linhas "dados:*" têm de ser idênticas).
BEGIN READ ONLY;
SELECT * FROM (
  SELECT 'requisito:channel_listing_groups' AS item, (to_regclass('public.channel_listing_groups') IS NOT NULL)::text AS valor
  UNION ALL SELECT 'requisito:kit_specs', (to_regclass('public.kit_specs') IS NOT NULL)::text
  UNION ALL SELECT 'requisito:product_color_groups', (to_regclass('public.product_color_groups') IS NOT NULL)::text
  UNION ALL SELECT 'esperado_false:catalog_profiles_ja_existe', (to_regclass('public.catalog_profiles') IS NOT NULL)::text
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
