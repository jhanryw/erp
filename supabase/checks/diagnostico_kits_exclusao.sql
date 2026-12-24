-- SOMENTE LEITURA (um único SELECT). Quem apagou os kits, quando, e o que ficou órfão.
WITH criados AS (
  SELECT resource_id AS id, min(ts) AS criado_em, min(detail) AS detalhe
  FROM audit_logs
  WHERE resource = 'product' AND action = 'create' AND detail ILIKE 'kit de família%' AND resource_id IS NOT NULL
  GROUP BY resource_id
), exclusoes AS (
  SELECT a.* FROM audit_logs a
  WHERE a.resource = 'product' AND a.action = 'delete'
    AND (a.resource_id IN (SELECT id FROM criados) OR a.ts >= (SELECT min(criado_em) FROM criados))
)
SELECT secao, detalhe FROM (
  SELECT 1 AS ordem, 'resumo' AS secao, jsonb_build_object(
    'kits_criados_na_auditoria', (SELECT count(*) FROM criados),
    'ainda_existem', (SELECT count(*) FROM criados c WHERE EXISTS (SELECT 1 FROM products p WHERE p.id::text = c.id)),
    'com_registro_de_exclusao', (SELECT count(*) FROM criados c WHERE EXISTS (SELECT 1 FROM exclusoes e WHERE e.resource_id = c.id)),
    'primeira_criacao', (SELECT min(criado_em) FROM criados),
    'ultima_criacao', (SELECT max(criado_em) FROM criados)) AS detalhe
  UNION ALL
  SELECT 2, 'exclusao', jsonb_build_object('quando', e.ts, 'id', e.resource_id, 'usuario', e.user_id,
    'papel', e.user_role, 'era_kit_da_auditoria', e.resource_id IN (SELECT id FROM criados),
    'nome', e.before_data->>'name', 'sku', e.before_data->>'sku', 'preco', e.before_data->>'base_price',
    'ativo', e.before_data->>'active')
  FROM exclusoes e
  UNION ALL
  SELECT 3, 'outras_alteracoes_nos_kits', jsonb_build_object('quando', a.ts, 'id', a.resource_id,
    'acao', a.action, 'usuario', a.user_id, 'detalhe', a.detail)
  FROM audit_logs a WHERE a.resource = 'product' AND a.action <> 'create' AND a.action <> 'delete'
    AND a.resource_id IN (SELECT id FROM criados)
  UNION ALL
  -- Fotos cuja ligação sobrou apontando para um produto ou variação que não existe mais.
  SELECT 4, 'fotos_orfas', jsonb_build_object('tipo', u.entity_type, 'entidade', u.entity_id,
    'era_kit_da_auditoria', u.entity_type = 'product' AND u.entity_id IN (SELECT id FROM criados),
    'midia', u.media_id, 'papel', u.role)
  FROM media_usages u
  WHERE (u.entity_type = 'product' AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id::text = u.entity_id))
     OR (u.entity_type = 'product_variation' AND NOT EXISTS (SELECT 1 FROM product_variations v WHERE v.id::text = u.entity_id))
  UNION ALL
  SELECT 5, 'referencias_anuladas', jsonb_build_object(
    'itens_de_pedido_atacado_sem_produto', (SELECT count(*) FROM wholesale_order_items WHERE product_id IS NULL OR variation_id IS NULL),
    'mapa_nuvemshop_sem_variacao', (SELECT count(*) FROM produto_map WHERE product_variation_id IS NULL),
    'mapa_nuvemshop_produto_inexistente', (SELECT count(*) FROM produto_map m WHERE m.produto_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM products p WHERE p.id = m.produto_id)),
    'mapa_nuvemshop_de_kit_excluido', (SELECT count(*) FROM produto_map m WHERE m.produto_id::text IN (SELECT id FROM criados)))
  UNION ALL
  -- O que o banco impede de apagar (a = sem ação, r = restringe, c = cascata, n = anula).
  SELECT 6, 'chaves_para_produtos', jsonb_build_object('tabela', conrelid::regclass::text,
    'referencia', confrelid::regclass::text, 'ao_excluir', confdeltype)
  FROM pg_constraint
  WHERE contype = 'f' AND confrelid IN ('public.products'::regclass, 'public.product_variations'::regclass)
) r ORDER BY ordem, detalhe::text;
