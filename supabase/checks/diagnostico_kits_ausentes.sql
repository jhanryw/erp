-- SOMENTE LEITURA (um único SELECT). Produção tem 0 kit_specs: por quê?
SELECT secao, detalhe FROM (
  SELECT 1 AS ordem, 'produtos_por_tipo' AS secao,
         jsonb_build_object('company_id', company_id, 'product_kind', product_kind, 'ativo', active, 'qtd', count(*)) AS detalhe
  FROM products GROUP BY company_id, product_kind, active
  UNION ALL
  SELECT 2, 'produtos_com_kit_no_nome',
         jsonb_build_object('total', count(*), 'com_saldo', count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM product_variations v JOIN stock_balances b ON b.product_variation_id = v.id
             WHERE v.product_id = p.id AND b.quantity > 0)),
           'exemplos', (SELECT jsonb_agg(x) FROM (SELECT id, name, product_kind, active FROM products
                        WHERE name ILIKE '%kit%' ORDER BY id DESC LIMIT 40) x))
  FROM products p WHERE p.name ILIKE '%kit%'
  UNION ALL
  SELECT 3, 'auditoria_de_kits_de_familia',
         jsonb_build_object('registros', count(*), 'primeiro', min(ts), 'ultimo', max(ts))
  FROM audit_logs WHERE detail ILIKE 'kit de família%'
  UNION ALL
  SELECT 4, 'regras_de_sortido_salvas', jsonb_build_object('linhas', count(*)) FROM kit_mix_defaults
  UNION ALL
  SELECT 5, 'funcao_de_criacao', jsonb_build_object('assinatura', oid::regprocedure::text,
           'service_role_executa', has_function_privilege('service_role', oid, 'EXECUTE'))
  FROM pg_proc WHERE proname IN ('rpc_create_family_kit', '_kit_create_variation')
  UNION ALL
  SELECT 6, 'restricoes_de_produtos', jsonb_build_object('tabela', conrelid::regclass::text, 'nome', conname,
           'definicao', pg_get_constraintdef(oid))
  FROM pg_constraint WHERE conrelid IN ('public.products'::regclass, 'public.product_variations'::regclass)
  UNION ALL
  SELECT 7, 'indices_unicos', jsonb_build_object('nome', indexname, 'definicao', indexdef)
  FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('products', 'product_variations') AND indexdef ILIKE '%unique%'
  UNION ALL
  SELECT 8, 'colunas_obrigatorias_sem_default', jsonb_build_object('tabela', table_name, 'coluna', column_name)
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name IN ('products', 'product_variations')
    AND is_nullable = 'NO' AND column_default IS NULL AND is_identity = 'NO'
  UNION ALL
  SELECT 9, 'gatilhos', jsonb_build_object('tabela', tgrelid::regclass::text, 'nome', tgname, 'funcao', tgfoid::regproc::text)
  FROM pg_trigger WHERE NOT tgisinternal AND tgrelid IN ('public.products'::regclass, 'public.product_variations'::regclass)
  UNION ALL
  SELECT 10, 'familias_prontas_para_kit', jsonb_build_object('familia', g.name, 'produtos_ativos', count(p.id),
           'categoria_do_modelo_valida', bool_and(c.id IS NOT NULL AND (c.company_id = g.company_id OR c.company_id IS NULL)))
  FROM product_color_groups g
  LEFT JOIN products p ON p.color_group_id = g.id AND p.company_id = g.company_id AND p.active
  LEFT JOIN categories c ON c.id = p.category_id
  GROUP BY g.id, g.name, g.company_id
) r ORDER BY ordem, detalhe::text;
