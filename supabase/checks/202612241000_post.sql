-- PÓS-VALIDAÇÃO de 202612241000 — SOMENTE LEITURA.
-- Esperado: "ok" = true e "dados" IGUAL ao da pré-validação (se não houve venda/edição no intervalo).
BEGIN TRANSACTION READ ONLY;
WITH t(tab) AS (VALUES ('public.channel_listing_groups'::regclass), ('public.channel_listing_group_items'::regclass)),
c(item, ok) AS (VALUES
  ('RLS ligado nas 2 tabelas', (SELECT bool_and(relrowsecurity) FROM pg_class JOIN t ON t.tab = pg_class.oid)),
  ('nenhuma policy (acesso só pelo backend)', NOT EXISTS (SELECT 1 FROM pg_policy JOIN t ON t.tab = polrelid)),
  ('anon/authenticated sem nenhum privilégio', NOT EXISTS (SELECT 1 FROM t, unnest(ARRAY['anon','authenticated']) r, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p WHERE has_table_privilege(r, t.tab, p))),
  ('service_role com leitura e escrita', (SELECT bool_and(has_table_privilege('service_role', t.tab, p)) FROM t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p)),
  ('funções não executáveis por anon/authenticated', NOT has_function_privilege('anon', 'public.fn_channel_listing_groups_validate()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_channel_listing_group_items_validate()', 'EXECUTE')),
  ('3 gatilhos criados', (SELECT count(*) = 3 FROM pg_trigger JOIN t ON t.tab = tgrelid WHERE NOT tgisinternal)),
  ('5 índices criados', (SELECT count(*) = 5 FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE 'idx\_channel\_listing\_group%')),
  ('tabelas vazias', (SELECT count(*) = 0 FROM public.channel_listing_groups) AND (SELECT count(*) = 0 FROM public.channel_listing_group_items))
)
SELECT jsonb_pretty(jsonb_build_object(
  'ok', (SELECT bool_and(ok) FROM c),
  'checagens', (SELECT jsonb_object_agg(item, ok) FROM c),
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
)) AS pos_validacao FROM (SELECT 1) one;
ROLLBACK;
