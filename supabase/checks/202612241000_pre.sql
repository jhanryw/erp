-- PRÉ-VALIDAÇÃO de 202612241000 — SOMENTE LEITURA. Guarde o JSON retornado.
-- GO se "apto" = true. "dados" é comparado com a pós-validação.
BEGIN TRANSACTION READ ONLY;
WITH c(item, ok) AS (VALUES
  ('tabelas novas ainda não existem', to_regclass('public.channel_listing_groups') IS NULL AND to_regclass('public.channel_listing_group_items') IS NULL),
  ('funções novas ainda não existem', to_regproc('public.fn_channel_listing_groups_validate') IS NULL AND to_regproc('public.fn_channel_listing_group_items_validate') IS NULL),
  ('nomes de índice livres', NOT EXISTS (SELECT 1 FROM pg_class WHERE relname LIKE 'idx\_channel\_listing\_group%')),
  ('202612231000 aplicada', to_regclass('public.kit_specs') IS NOT NULL AND to_regproc('public.rpc_create_family_kit') IS NOT NULL),
  ('202612231100 aplicada', NOT has_table_privilege('anon', 'public.vw_dre_mensal', 'SELECT')),
  ('tabelas referenciadas existem', to_regclass('public.companies') IS NOT NULL AND to_regclass('public.company_integrations') IS NOT NULL AND to_regclass('public.product_color_groups') IS NOT NULL AND to_regclass('public.products') IS NOT NULL AND to_regclass('public.product_variations') IS NOT NULL AND to_regclass('public.channel_listings') IS NOT NULL),
  ('função de updated_at existe', to_regproc('public.company_integrations_touch_updated_at') IS NOT NULL),
  ('tipos das chaves compatíveis', (SELECT count(*) = 6 FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'id' AND (table_name, data_type) IN (('companies','integer'),('company_integrations','bigint'),('product_color_groups','bigint'),('products','integer'),('product_variations','integer'),('channel_listings','bigint')))),
  ('sem transação aberta há mais de 1 min', NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND xact_start < now() - interval '1 minute' AND pid <> pg_backend_pid() AND backend_type = 'client backend'))
)
SELECT jsonb_pretty(jsonb_build_object(
  'apto', (SELECT bool_and(ok) FROM c),
  'checagens', (SELECT jsonb_object_agg(item, ok) FROM c),
  -- Informativo (não bloqueia): como os kits reais aparecem na tela nova.
  'kits', jsonb_build_object(
    'total', (SELECT count(*) FROM public.products WHERE product_kind = 'kit'),
    'por_modalidade', (SELECT coalesce(jsonb_object_agg(k, n), '{}') FROM (SELECT composition_type || ' ' || pieces AS k, count(*) AS n FROM public.kit_specs GROUP BY 1) x),
    'fora_da_tela_por_nao_ter_familia', (SELECT count(*) FROM public.products p WHERE p.product_kind = 'kit' AND NOT EXISTS (SELECT 1 FROM public.kit_specs s WHERE s.product_id = p.id)),
    'kit_specs_de_outra_empresa', (SELECT count(*) FROM public.kit_specs s JOIN public.products p ON p.id = s.product_id WHERE p.company_id <> s.company_id)
  ),
  'dados', jsonb_build_object(
    'products',               (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.products t),
    'product_variations',     (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.product_variations t),
    'product_kit_components', (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.product_kit_components t),
    'kit_specs',              (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.kit_specs t),
    'product_color_groups',   (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.product_color_groups t),
    'stock_balances',         (SELECT jsonb_build_object('linhas', count(*), 'pecas', coalesce(sum(quantity), 0), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.stock_balances t),
    'stock_lots',             (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.stock_lots t),
    'stock_movements',        (SELECT count(*) FROM public.stock_movements),
    'channel_listings',       (SELECT jsonb_build_object('n', count(*), 'md5', md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), ''))) FROM public.channel_listings t)
  )
)) AS pre_validacao FROM (SELECT 1) one;
ROLLBACK;
