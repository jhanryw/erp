-- =============================================================================
-- DIAGNÓSTICO DO BANCO REAL — ERP SANTTORINI  (SOMENTE LEITURA)
-- =============================================================================
-- Execute UMA consulta por vez (ou cada lote), no SQL Editor do Supabase, SEMPRE
-- na ordem do guia: docs/sql/guia-execucao-diagnostico.md
--
-- Regras seguidas aqui:
--   * somente SELECT / WITH (CTE de leitura) sobre tabelas, information_schema e pg_catalog;
--   * nenhuma chamada a RPC de negócio, nenhum lock explícito, nenhum DDL/DML;
--   * nenhum SELECT * em tabela de produção; retornam contagens e indicadores;
--   * nenhuma coluna de PII (nome, e-mail, telefone, CPF), token, segredo ou corpo de função;
--   * "TABELA/COLUNA NÃO CONFIRMADA": se a consulta falhar com
--     'relation ... does not exist' ou 'column ... does not exist', NÃO é um erro
--     do diagnóstico — é um ACHADO (a migration correspondente não foi aplicada).
--     Copie a mensagem de erro e siga para a próxima consulta.
--   * Nomes reais usados (conferidos nas migrations): product_variations (não existe
--     "product_variants"), stock_balances, stock_movements, pedidos/pedidos_itens,
--     produto_map, channel_listings, channel_orders, wholesale_orders, ...
--
-- Custo: indicado em cada consulta (BAIXO = catálogo/contagem; MÉDIO = agregações com
-- JOIN; ALTO = varredura de ledger). As "ALTO" têm alternativa mais leve.
-- =============================================================================


-- #############################################################################
-- BLOCO 01 — IDENTIFICAÇÃO DO SCHEMA REAL
-- #############################################################################

-- ===== Q01A | Existência das tabelas/objetos principais (nunca falha) =========
-- Finalidade: saber o que existe antes de rodar o resto. Custo: BAIXO.
WITH alvo(nome) AS (VALUES
  ('companies'),('products'),('product_variations'),('product_variation_attributes'),
  ('variation_types'),('variation_values'),('product_color_groups'),
  ('stock'),('stock_balances'),('stock_locations'),('stock_movements'),('stock_lots'),
  ('sales'),('sale_items'),('sale_payments'),('finance_entries'),
  ('pedidos'),('pedidos_itens'),('produto_map'),('nuvemshop_sync_logs'),('webhook_log'),
  ('company_integrations'),('integration_secrets'),
  ('channel_listings'),('channel_orders'),('channel_order_items'),('inbound_events'),
  ('integration_outbox'),('integration_event_deliveries'),
  ('wholesale_orders'),('wholesale_order_items'),('wholesale_order_counters'),
  ('wholesale_site_settings'),('wholesale_checkout_idempotency'),
  ('product_kit_components'),('sale_item_components'),('variation_availability'),
  ('stock_availability_changes'),('product_sku_identities'),
  ('customers'),('users'),('audit_log'),('fiscal_documents')
)
SELECT a.nome AS objeto,
       c.relkind AS tipo_relkind,      -- r=tabela, v=view, m=mat.view, NULL=NÃO EXISTE
       n.nspname AS schema,
       c.relrowsecurity AS rls_ligado
FROM alvo a
LEFT JOIN pg_class c ON c.relname = a.nome AND c.relkind IN ('r','v','m','p')
LEFT JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
WHERE c.oid IS NULL OR n.nspname = 'public'
ORDER BY (c.oid IS NULL) DESC, a.nome;

-- ===== Q01B | Schemas de aplicação e quantidade de tabelas ====================
-- Custo: BAIXO.
SELECT n.nspname AS schema, count(*) FILTER (WHERE c.relkind IN ('r','p')) AS tabelas,
       count(*) FILTER (WHERE c.relkind = 'v') AS views,
       count(*) FILTER (WHERE c.relkind = 'm') AS materialized_views
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
  AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast_temp%'
GROUP BY 1 ORDER BY 2 DESC;

-- ===== Q01C | Colunas das tabelas-chave (tipos) ===============================
-- Finalidade: confirmar nomes/tipos reais. Custo: BAIXO. Saída: ~300 linhas.
-- Se preferir, rode uma tabela por vez trocando a lista.
SELECT table_name AS tabela, ordinal_position AS pos, column_name AS coluna,
       data_type AS tipo, is_nullable AS aceita_nulo
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('products','product_variations','product_color_groups','stock',
                     'stock_balances','stock_movements','pedidos','pedidos_itens','produto_map',
                     'wholesale_orders','wholesale_order_items','channel_listings','channel_orders',
                     'sales','sale_items')
ORDER BY table_name, ordinal_position;

-- ===== Q01D | PK / UNIQUE / CHECK / FK das tabelas-chave ======================
-- Custo: BAIXO. Mostra a definição das constraints (sem dados).
SELECT conrelid::regclass::text AS tabela, conname AS constraint_nome,
       CASE contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY'
                    WHEN 'c' THEN 'CHECK' ELSE contype::text END AS tipo,
       convalidated AS validada,
       pg_get_constraintdef(oid) AS definicao
FROM pg_constraint
WHERE conrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                   WHERE n.nspname='public'
                     AND c.relname IN ('products','product_variations','product_color_groups','stock',
                                       'stock_balances','pedidos','pedidos_itens','produto_map',
                                       'wholesale_orders','wholesale_order_items','channel_listings',
                                       'channel_orders'))
ORDER BY 1, 3, 2;

-- ===== Q01E | Índices únicos (parciais incluídos) das tabelas-chave ============
-- Custo: BAIXO.
SELECT tablename AS tabela, indexname AS indice, indexdef AS definicao
FROM pg_indexes
WHERE schemaname='public'
  AND tablename IN ('products','product_variations','stock_balances','pedidos','produto_map',
                    'wholesale_orders','channel_listings','channel_orders','inbound_events')
  AND indexdef ILIKE '%UNIQUE%'
ORDER BY tablename, indexname;


-- #############################################################################
-- BLOCO 02 — HISTÓRICO DE MIGRATIONS
-- #############################################################################

-- ===== Q02A | Existe tabela de histórico de migrations? (nunca falha) ==========
-- Custo: BAIXO.
SELECT to_regclass('supabase_migrations.schema_migrations') AS tabela_supabase_cli,
       (SELECT string_agg(n.nspname||'.'||c.relname, ', ')
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE c.relkind='r' AND c.relname ILIKE '%migration%'
           AND n.nspname NOT IN ('pg_catalog','information_schema')) AS outras_tabelas_com_migration_no_nome;

-- ===== Q02B | Migrations registradas — resumo (DEPENDE de Q02A achar a tabela) ==
-- TABELA NÃO CONFIRMADA: supabase_migrations.schema_migrations. Se der erro, pule.
-- Custo: BAIXO. Retorna só versões (sem SQL).
SELECT count(*) AS total_registradas, min(version) AS primeira, max(version) AS ultima
FROM supabase_migrations.schema_migrations;

-- ===== Q02C | Últimas 40 versões registradas (DEPENDE de Q02A) =================
-- Custo: BAIXO. Compare com `ls supabase/migrations` do repositório.
SELECT version FROM supabase_migrations.schema_migrations ORDER BY version DESC LIMIT 40;

-- ===== Q02D | Evidência ESTRUTURAL de migrations (nunca falha) =================
-- Finalidade: se o histórico não existe/não é confiável, inferir pelo que existe.
-- "aplicada_estruturalmente" = o objeto-chave da migration existe. NÃO prova a ordem.
-- Custo: BAIXO.
WITH checks(migration, tipo, objeto) AS (VALUES
  ('20260610_multi_estoque','tabela','stock_balances'),
  ('20260610_multi_estoque','tabela','stock_locations'),
  ('202607302600_pim_product_sku_identity','tabela','product_sku_identities'),
  ('20260817_integration_foundation_schema','tabela','company_integrations'),
  ('20260921_wholesale_orders','tabela','wholesale_orders'),
  ('20260920_products_wholesale_enabled','coluna','products.wholesale_enabled'),
  ('202608311200_wholesale_retail_schema_foundation','coluna','sales.sale_type'),
  ('202608311200_wholesale_retail_schema_foundation','coluna','products.wholesale_price'),
  ('202609231000_product_kits_foundation','coluna','products.product_kind'),
  ('202609231000_product_kits_foundation','tabela','product_kit_components'),
  ('202609231000_product_kits_foundation','tabela','sale_item_components'),
  ('202609241000_mercadolivre_oauth_foundation','tabela','integration_oauth_states'),
  ('202609251000_channel_listings','tabela','channel_listings'),
  ('202609260900_channel_listings_multi_offer','coluna','channel_listings.offer_key'),
  ('202609261100_channel_orders_foundation','tabela','channel_orders'),
  ('202609261100_channel_orders_foundation','tabela','inbound_events'),
  ('202609261100_channel_orders_foundation','coluna','channel_listings.stock_sync_pending'),
  ('202609271000_channel_listings_reconcile','coluna','channel_listings.last_reconciled_at'),
  ('202609281100_products_shipping_dimensions','coluna','products.weight_g'),
  ('202610091300_product_color_groups','tabela','product_color_groups'),
  ('202610091300_product_color_groups','coluna','products.color_group_id'),
  ('202610131000_wholesale_orders_optional_contact','tabela','wholesale_orders'),
  ('202610141000_wholesale_site_chrome','tabela','wholesale_site_settings'),
  ('20260521_webhook_idempotency','coluna','pedidos.processing_lock'),
  ('20260515_nuvemshop_sale_link','coluna','pedidos.sale_id'),
  ('20260618_fix_pedidos_itens_webhook_columns','coluna','pedidos_itens.mapped')
)
SELECT c.migration, c.tipo, c.objeto,
       CASE c.tipo
         WHEN 'tabela' THEN to_regclass('public.'||c.objeto) IS NOT NULL
         ELSE EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema='public'
                        AND table_name = split_part(c.objeto,'.',1)
                        AND column_name = split_part(c.objeto,'.',2))
       END AS existe_no_banco
FROM checks c
ORDER BY c.migration, c.objeto;
-- OBS: 'products.weight_g' e 'channel_listings.last_reconciled_at' são nomes PROVÁVEIS;
-- se vierem false, confirme o nome real na migration antes de concluir que faltou aplicar.


-- #############################################################################
-- BLOCO 03 — FUNÇÕES DE VENDA (sem corpo de função)
-- #############################################################################

-- ===== Q03A | Assinaturas de rpc_create_sale e metadados seguros ===============
-- Finalidade: quantas sobrecargas existem. Custo: BAIXO. NÃO retorna o corpo.
SELECT p.oid::regprocedure::text AS assinatura,
       n.nspname AS schema,
       p.pronargs AS qtd_args,
       pg_get_function_identity_arguments(p.oid) AS argumentos,
       p.prosecdef AS security_definer,
       p.proconfig AS config_funcao,                -- ex.: search_path
       md5(p.prosrc) AS hash_do_corpo               -- só o hash, para comparar com o repositório
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE p.proname = 'rpc_create_sale'
ORDER BY p.pronargs DESC;

-- ===== Q03B | Permissões de execução das RPCs de negócio (sem corpo) ===========
-- Custo: BAIXO. Espera-se: sem EXECUTE para anon/public nas RPCs sensíveis.
SELECT p.proname AS funcao, p.pronargs AS qtd_args,
       has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon_executa,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_executa,
       has_function_privilege('service_role', p.oid, 'EXECUTE')  AS service_role_executa,
       p.prosecdef AS security_definer
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public'
  AND (p.proname LIKE 'rpc\_%' ESCAPE '\' OR p.proname IN ('release_stale_pedido_locks','set_sale_number',
        'generate_sale_number','trigger_generate_cashback'))
ORDER BY p.proname, p.pronargs;

-- ===== Q03C | Outras funções de venda/estoque relevantes e triggers ============
-- Custo: BAIXO. Confirma funções "sem migration" citadas no relatório (set_sale_number etc.).
SELECT 'funcao' AS tipo, p.proname AS nome, p.pronargs::text AS detalhe
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public'
  AND p.proname IN ('set_sale_number','generate_sale_number','trigger_generate_cashback',
                    'fn_variation_sellable_quantity','fn_main_store_id','release_stale_pedido_locks')
UNION ALL
SELECT 'trigger', t.tgname, c.relname
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND NOT t.tgisinternal
  AND c.relname IN ('sales','sale_items','stock','stock_balances','stock_movements','products','channel_listings')
ORDER BY 1, 2;


-- #############################################################################
-- BLOCO 04 — ESTOQUE ATUAL   (stock = LEGADO; stock_balances = oficial desde 20260610)
-- #############################################################################

-- ===== Q04A | Cobertura e frescor: stock × stock_balances ======================
-- Finalidade: confirmar se `stock` está congelada. Custo: BAIXO.
-- stock_balances.last_updated e stock.last_updated: confirmados nas migrations.
SELECT 'stock (legado)' AS tabela,
       count(*) AS linhas,
       count(DISTINCT product_variation_id) AS variacoes,
       count(*) FILTER (WHERE quantity > 0) AS linhas_com_saldo,
       count(*) FILTER (WHERE quantity < 0) AS linhas_negativas,
       min(last_updated) AS atualizacao_mais_antiga,
       max(last_updated) AS atualizacao_mais_recente
FROM public.stock
UNION ALL
SELECT 'stock_balances (oficial)',
       count(*), count(DISTINCT product_variation_id),
       count(*) FILTER (WHERE quantity > 0),
       count(*) FILTER (WHERE quantity < 0),
       min(last_updated), max(last_updated)
FROM public.stock_balances;

-- ===== Q04B | Cobertura cruzada e locais ======================================
-- Custo: BAIXO/MÉDIO. Variações em cada estrutura e locais cadastrados.
SELECT
  (SELECT count(*) FROM public.stock_locations)                                  AS locais_total,
  (SELECT count(*) FROM public.stock_locations WHERE active)                     AS locais_ativos,
  (SELECT count(*) FROM public.stock_locations WHERE is_main_store)              AS locais_principais,
  (SELECT count(DISTINCT product_variation_id) FROM public.stock_balances
     WHERE quantity > 0)                                                         AS variacoes_com_saldo_oficial,
  (SELECT count(*) FROM public.stock s
     WHERE NOT EXISTS (SELECT 1 FROM public.stock_balances b
                       WHERE b.product_variation_id = s.product_variation_id))   AS variacoes_so_no_legado,
  (SELECT count(DISTINCT b.product_variation_id) FROM public.stock_balances b
     WHERE NOT EXISTS (SELECT 1 FROM public.stock s
                       WHERE s.product_variation_id = b.product_variation_id))   AS variacoes_so_no_oficial;

-- ===== Q04C | Integridade dos saldos oficiais =================================
-- Custo: BAIXO/MÉDIO. Todos os números esperados = 0 (exceto "total").
SELECT
  count(*)                                                   AS saldos_total,
  count(*) FILTER (WHERE b.quantity < 0)                     AS saldos_negativos,
  count(*) FILTER (WHERE pv.id IS NULL)                      AS sem_variacao_valida,
  count(*) FILTER (WHERE sl.id IS NULL)                      AS sem_local_valido,
  count(*) FILTER (WHERE b.avg_cost IS NULL OR b.avg_cost = 0) AS custo_medio_zero_ou_nulo,
  count(*) FILTER (WHERE b.quantity > 0 AND (b.avg_cost IS NULL OR b.avg_cost = 0)) AS com_saldo_e_sem_custo
FROM public.stock_balances b
LEFT JOIN public.product_variations pv ON pv.id = b.product_variation_id
LEFT JOIN public.stock_locations   sl ON sl.id = b.stock_location_id;

-- ===== Q04D | Duplicidade por variação+local (PK deveria impedir) =============
-- Custo: BAIXO. Esperado: 0 linhas.
SELECT product_variation_id, stock_location_id, count(*) AS ocorrencias
FROM public.stock_balances
GROUP BY 1,2 HAVING count(*) > 1
LIMIT 50;

-- ===== Q04E | Saldo em variações de KIT (deve ser zero) — DEPENDE de kits ======
-- TABELA/COLUNA NÃO CONFIRMADA: products.product_kind (migration 202609231000).
-- Custo: BAIXO.
SELECT count(*) AS linhas_de_saldo_em_kit,
       coalesce(sum(b.quantity),0) AS unidades_em_kit
FROM public.stock_balances b
JOIN public.product_variations pv ON pv.id = b.product_variation_id
JOIN public.products p ON p.id = pv.product_id
WHERE p.product_kind = 'kit';


-- #############################################################################
-- BLOCO 05 — DIVERGÊNCIAS E INTEGRIDADE DE ESTOQUE
-- #############################################################################

-- ===== Q05A | Estrutura da view vw_stock_divergence (sem executá-la) ===========
-- Finalidade: ver se ela lê `stock` (legado) ou `stock_balances`. Custo: BAIXO.
SELECT c.relname AS view_nome,
       (pg_get_viewdef(c.oid) ILIKE '%stock_balances%') AS menciona_stock_balances,
       (pg_get_viewdef(c.oid) ~* 'from\s+(public\.)?stock\s') AS menciona_stock_legado,
       (pg_get_viewdef(c.oid) ILIKE '%stock_movements%') AS menciona_ledger
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname IN ('vw_stock_divergence','vw_stock_live','vw_data_quality_issues');
-- Resultado vazio = a view NÃO existe.

-- ===== Q05B | Convenção de sinal do ledger (stock_movements) ===================
-- Finalidade: ANTES de qualquer reconciliação, saber se `quantity` é assinada
-- (venda negativa?) e que tipos existem. Custo: MÉDIO (agrega o ledger inteiro;
-- alternativa leve: acrescentar "WHERE created_at > now() - interval '90 days'").
-- Colunas confirmadas nas migrations: type, quantity, created_at. 'movement_type'
-- só existe após 20260610 (por isso usamos to_jsonb para não falhar).
SELECT to_jsonb(m)->>'type'          AS tipo,
       to_jsonb(m)->>'movement_type' AS movement_type,
       count(*)                      AS movimentos,
       count(*) FILTER (WHERE m.quantity < 0) AS qtd_negativas,
       count(*) FILTER (WHERE m.quantity > 0) AS qtd_positivas,
       count(*) FILTER (WHERE m.quantity = 0) AS qtd_zero
FROM public.stock_movements m
GROUP BY 1,2
ORDER BY 3 DESC;

-- ===== Q05C | Colunas de stock_movements (confirma nomes antes de Q05D/E) ======
-- Custo: BAIXO.
SELECT column_name AS coluna, data_type AS tipo
FROM information_schema.columns
WHERE table_schema='public' AND table_name='stock_movements'
ORDER BY ordinal_position;

-- ===== Q05D | Movimentos órfãos (variação/venda inexistente) ===================
-- Custo: MÉDIO. `reference_id` é comparado como texto (a RPC grava sale_id::text).
SELECT
  count(*) AS movimentos_total,
  count(*) FILTER (WHERE pv.id IS NULL) AS sem_variacao_valida,
  count(*) FILTER (WHERE to_jsonb(m)->>'reference_type' = 'sale'
                     AND NOT EXISTS (SELECT 1 FROM public.sales s
                                     WHERE s.id::text = m.reference_id::text)) AS ref_venda_inexistente
FROM public.stock_movements m
LEFT JOIN public.product_variations pv ON pv.id = m.product_variation_id;

-- ===== Q05E | Saldo oficial × soma do ledger por variação (RESUMO) =============
-- ATENÇÃO: só interprete depois de ver Q05B. Pressupõe que `quantity` do ledger é
-- ASSINADA (entrada +, saída −) e que transferências somam zero entre locais.
-- Se Q05B mostrar vendas com quantity POSITIVA, os resultados abaixo NÃO valem.
-- Custo: ALTO (agrega todo o ledger). Alternativa leve: limitar a uma empresa/variações
-- recentes trocando o WHERE final. Retorna só contagens e as 20 maiores diferenças.
WITH saldo AS (
  SELECT product_variation_id, sum(quantity)::bigint AS saldo_oficial
  FROM public.stock_balances GROUP BY 1
), ledger AS (
  SELECT product_variation_id, sum(quantity)::bigint AS soma_ledger
  FROM public.stock_movements GROUP BY 1
), j AS (
  SELECT coalesce(s.product_variation_id, l.product_variation_id) AS product_variation_id,
         coalesce(s.saldo_oficial,0) AS saldo_oficial,
         coalesce(l.soma_ledger,0)   AS soma_ledger
  FROM saldo s FULL JOIN ledger l USING (product_variation_id)
)
SELECT
  count(*)                                        AS variacoes_analisadas,
  count(*) FILTER (WHERE saldo_oficial = soma_ledger) AS iguais,
  count(*) FILTER (WHERE saldo_oficial <> soma_ledger) AS divergentes,
  coalesce(sum(saldo_oficial - soma_ledger) FILTER (WHERE saldo_oficial <> soma_ledger),0) AS divergencia_liquida_unidades,
  coalesce(max(abs(saldo_oficial - soma_ledger)),0) AS maior_divergencia_absoluta
FROM j;

-- ===== Q05F | Top 20 divergências saldo × ledger (sem nomes de produto) ========
-- Mesma ressalva de Q05E. Custo: ALTO. Retorna ids técnicos, não dados pessoais.
WITH saldo AS (SELECT product_variation_id, sum(quantity)::bigint AS saldo_oficial FROM public.stock_balances GROUP BY 1),
     ledger AS (SELECT product_variation_id, sum(quantity)::bigint AS soma_ledger FROM public.stock_movements GROUP BY 1)
SELECT coalesce(s.product_variation_id, l.product_variation_id) AS product_variation_id,
       coalesce(s.saldo_oficial,0) AS saldo_oficial,
       coalesce(l.soma_ledger,0)   AS soma_ledger,
       coalesce(s.saldo_oficial,0) - coalesce(l.soma_ledger,0) AS diferenca
FROM saldo s FULL JOIN ledger l USING (product_variation_id)
WHERE coalesce(s.saldo_oficial,0) <> coalesce(l.soma_ledger,0)
ORDER BY abs(coalesce(s.saldo_oficial,0) - coalesce(l.soma_ledger,0)) DESC
LIMIT 20;

-- ===== Q05G | Legado `stock` × oficial: diferença de quantidade (informativo) ==
-- NÃO assume que as duas medem o mesmo conceito: compara apenas total por variação
-- (soma de todos os locais). Se `stock` estiver congelada, é esperado divergir.
-- Custo: MÉDIO.
WITH o AS (SELECT product_variation_id, sum(quantity)::bigint AS q FROM public.stock_balances GROUP BY 1)
SELECT count(*) AS variacoes_em_ambas,
       count(*) FILTER (WHERE s.quantity = o.q) AS iguais,
       count(*) FILTER (WHERE s.quantity <> o.q) AS diferentes
FROM public.stock s JOIN o ON o.product_variation_id = s.product_variation_id;


-- #############################################################################
-- BLOCO 06 — PRODUTOS E SKUs
-- #############################################################################

-- ===== Q06A | Contagens gerais de produtos e variações =========================
-- Custo: BAIXO.
SELECT
  (SELECT count(*) FROM public.products)                                  AS produtos,
  (SELECT count(*) FROM public.products WHERE active)                     AS produtos_ativos,
  (SELECT count(*) FROM public.product_variations)                        AS variacoes,
  (SELECT count(*) FROM public.product_variations WHERE active)           AS variacoes_ativas,
  (SELECT count(DISTINCT company_id) FROM public.products)                AS empresas_com_produtos;

-- ===== Q06B | Integridade de SKU =============================================
-- Custo: BAIXO/MÉDIO. products.sku NÃO é único por desenho (SKU-base compartilhado).
SELECT
  count(*) FILTER (WHERE p.sku IS NULL)                      AS produtos_sku_nulo,
  count(*) FILTER (WHERE btrim(coalesce(p.sku,'')) = '')     AS produtos_sku_vazio,
  (SELECT count(*) FROM public.product_variations v WHERE v.sku_variation IS NULL)                  AS variacoes_sku_nulo,
  (SELECT count(*) FROM public.product_variations v WHERE btrim(coalesce(v.sku_variation,'')) = '') AS variacoes_sku_vazio
FROM public.products p;

-- ===== Q06C | SKU de variação duplicado (escopo: por empresa) =================
-- Custo: MÉDIO. Esperado 0. Mostra contagem de grupos e o maior grupo, sem listar SKUs.
WITH dup AS (
  SELECT p.company_id, v.sku_variation, count(*) AS n
  FROM public.product_variations v JOIN public.products p ON p.id = v.product_id
  WHERE v.sku_variation IS NOT NULL
  GROUP BY 1,2 HAVING count(*) > 1
)
SELECT count(*) AS skus_de_variacao_duplicados, coalesce(max(n),0) AS maior_repeticao,
       coalesce(sum(n),0) AS variacoes_envolvidas
FROM dup;

-- ===== Q06D | SKU-base de produto compartilhado (esperado em dados históricos) =
-- Custo: BAIXO. Distribuição do tamanho dos grupos de SKU-base (sem listar SKUs).
WITH g AS (SELECT company_id, sku, count(*) AS n FROM public.products
           WHERE sku IS NOT NULL GROUP BY 1,2)
SELECT n AS produtos_no_mesmo_sku_base, count(*) AS qtd_de_skus_base
FROM g GROUP BY 1 ORDER BY 1;

-- ===== Q06E | Órfãos e produtos sem variação ==================================
-- Custo: BAIXO/MÉDIO.
SELECT
  (SELECT count(*) FROM public.product_variations v
     WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = v.product_id)) AS variacoes_orfas,
  (SELECT count(*) FROM public.products p
     WHERE NOT EXISTS (SELECT 1 FROM public.product_variations v WHERE v.product_id = p.id)) AS produtos_sem_variacao,
  (SELECT count(*) FROM public.products p
     WHERE p.active AND NOT EXISTS (SELECT 1 FROM public.product_variations v
                                    WHERE v.product_id = p.id AND v.active)) AS ativos_sem_variacao_ativa,
  (SELECT count(*) FROM public.product_variations v
     WHERE NOT EXISTS (SELECT 1 FROM public.product_variation_attributes a
                       WHERE a.product_variation_id = v.id)) AS variacoes_sem_atributos;

-- ===== Q06F | Possíveis produtos duplicados (mesmo nome normalizado/empresa) ===
-- Custo: BAIXO/MÉDIO. Só contagem; não lista nomes.
WITH d AS (SELECT company_id, lower(btrim(name)) AS nome_norm, count(*) AS n
           FROM public.products GROUP BY 1,2 HAVING count(*) > 1)
SELECT count(*) AS nomes_repetidos, coalesce(sum(n),0) AS produtos_envolvidos,
       coalesce(max(n),0) AS maior_repeticao
FROM d;


-- #############################################################################
-- BLOCO 07 — GRUPOS DE CORES   (TABELA NÃO CONFIRMADA: migration 202610091300)
-- #############################################################################

-- ===== Q07A | A estrutura de grupos existe? (nunca falha) ======================
SELECT to_regclass('public.product_color_groups') AS tabela_grupos,
       EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema='public' AND table_name='products'
                 AND column_name='color_group_id') AS coluna_products_color_group_id;

-- ===== Q07B | Visão geral (DEPENDE de Q07A = true/true) ========================
-- Custo: BAIXO.
SELECT
  (SELECT count(*) FROM public.product_color_groups)                                AS grupos,
  (SELECT count(*) FROM public.products WHERE color_group_id IS NOT NULL)           AS produtos_agrupados,
  (SELECT count(*) FROM public.products WHERE color_group_id IS NULL)               AS produtos_sem_grupo,
  (SELECT count(*) FROM public.products WHERE color_group_id IS NULL AND active AND wholesale_enabled) AS ativos_atacado_sem_grupo;

-- ===== Q07C | Qualidade dos grupos (DEPENDE de Q07A) ===========================
-- Custo: BAIXO/MÉDIO.
WITH m AS (
  SELECT g.id, g.company_id,
         count(p.id) AS membros,
         count(p.id) FILTER (WHERE p.company_id <> g.company_id) AS membros_outra_empresa,
         count(p.id) FILTER (WHERE p.active) AS membros_ativos
  FROM public.product_color_groups g
  LEFT JOIN public.products p ON p.color_group_id = g.id
  GROUP BY g.id, g.company_id
)
SELECT count(*)                                         AS grupos,
       count(*) FILTER (WHERE membros = 0)              AS grupos_sem_produtos,
       count(*) FILTER (WHERE membros = 1)              AS grupos_com_1_produto,
       count(*) FILTER (WHERE membros >= 2)             AS grupos_validos_2mais,
       count(*) FILTER (WHERE membros_outra_empresa > 0) AS grupos_com_produto_de_outra_empresa,
       count(*) FILTER (WHERE membros_ativos = 0 AND membros > 0) AS grupos_todos_inativos,
       round(avg(membros) FILTER (WHERE membros > 0), 2) AS media_produtos_por_grupo,
       coalesce(max(membros),0)                         AS maior_grupo
FROM m;

-- ===== Q07D | Produtos com grupo inexistente (a FK deveria impedir) ============
-- Custo: BAIXO. Esperado 0.
SELECT count(*) AS produtos_com_grupo_inexistente_ou_de_outra_empresa
FROM public.products p
WHERE p.color_group_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.product_color_groups g
                  WHERE g.id = p.color_group_id AND g.company_id = p.company_id);

-- ===== Q07E | Membros de grupo: quantas cores distintas cada produto tem =======
-- Finalidade: a regra da UI exige produto com exatamente 1 cor. Depende de os
-- tipos de variação serem identificáveis; usamos o slug/nome do tipo. Custo: MÉDIO.
-- COLUNAS NÃO CONFIRMADAS: variation_types.name/slug. Se falhar, rode Q07F.
SELECT vt.id AS variation_type_id, vt.name AS tipo_variacao, count(*) AS usos
FROM public.variation_types vt
LEFT JOIN public.variation_values vv ON vv.variation_type_id = vt.id
GROUP BY 1,2 ORDER BY 3 DESC;


-- #############################################################################
-- BLOCO 08 — INTEGRAÇÕES E PUBLICAÇÕES
-- #############################################################################

-- ===== Q08A | Integrações cadastradas (sem identificadores de conta) ===========
-- Custo: BAIXO. Não retorna external_account_id nem segredos.
SELECT provider, status, count(*) AS integracoes,
       count(*) FILTER (WHERE external_account_id IS NOT NULL) AS com_conta_externa
FROM public.company_integrations
GROUP BY 1,2 ORDER BY 1,2;

-- ===== Q08B | channel_listings por canal e status ==============================
-- Custo: BAIXO.
SELECT provider, local_status, external_status, count(*) AS publicacoes
FROM public.channel_listings
GROUP BY 1,2,3 ORDER BY 1,2,3;

-- ===== Q08C | Integridade de channel_listings ==================================
-- Custo: BAIXO/MÉDIO. FKs deveriam impedir os "sem vínculo".
SELECT
  count(*) AS listings_total,
  count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.product_variations v WHERE v.id = l.product_variation_id)) AS sem_variacao,
  count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = l.product_id)) AS sem_produto,
  count(*) FILTER (WHERE l.local_status IN ('active','paused') AND l.external_listing_id IS NULL) AS ativo_sem_id_externo,
  count(*) FILTER (WHERE l.local_status = 'publishing' AND l.publish_lease_until < now()) AS publishing_com_lease_vencido,
  count(*) FILTER (WHERE l.local_status = 'error') AS em_erro,
  count(*) FILTER (WHERE l.stock_sync_pending) AS estoque_pendente_de_sync
FROM public.channel_listings l;
-- COLUNA NÃO CONFIRMADA: stock_sync_pending (migration 202609261100). Se falhar, remova a última linha.

-- ===== Q08D | Duplicidades de identificador externo / múltiplas ofertas =========
-- Custo: BAIXO/MÉDIO. Só contagens; nenhum id externo é exibido.
SELECT
  (SELECT count(*) FROM (SELECT integration_id, external_listing_id
        FROM public.channel_listings
        WHERE external_listing_id IS NOT NULL AND external_variant_id IS NULL AND local_status <> 'closed'
        GROUP BY 1,2 HAVING count(*) > 1) x) AS anuncios_externos_duplicados,
  (SELECT count(*) FROM (SELECT integration_id, product_variation_id
        FROM public.channel_listings WHERE local_status <> 'closed'
        GROUP BY 1,2 HAVING count(*) > 1) x) AS variacoes_com_varias_ofertas_vivas,
  (SELECT count(*) FROM (SELECT product_id FROM public.channel_listings
        WHERE local_status <> 'closed' GROUP BY 1 HAVING count(DISTINCT integration_id) > 1) x) AS produtos_em_mais_de_um_canal;

-- ===== Q08E | Mapeamento Nuvemshop (produto_map) ===============================
-- Custo: BAIXO. Colunas confirmadas: source, produto_id, product_variation_id,
-- external_id, external_variant_id, last_stock_synced_at.
SELECT source,
       count(*) AS linhas,
       count(*) FILTER (WHERE product_variation_id IS NULL)     AS linhas_de_produto,
       count(*) FILTER (WHERE product_variation_id IS NOT NULL) AS linhas_de_variacao,
       count(DISTINCT produto_id)                               AS produtos_distintos,
       max(last_stock_synced_at)                                AS ultimo_sync_de_estoque
FROM public.produto_map
GROUP BY 1;

-- ===== Q08F | Integridade de produto_map =======================================
-- Custo: BAIXO/MÉDIO. `produto_id` tem histórico de mudança de tipo (bigint); cast explícito.
SELECT
  count(*) AS linhas_total,
  count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id::bigint = m.produto_id::bigint)) AS produto_inexistente,
  count(*) FILTER (WHERE m.product_variation_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.product_variations v WHERE v.id = m.product_variation_id)) AS variacao_inexistente,
  count(*) FILTER (WHERE m.product_variation_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM public.product_variations v
                        WHERE v.id = m.product_variation_id AND v.product_id::bigint = m.produto_id::bigint)) AS variacao_de_outro_produto,
  count(*) FILTER (WHERE m.product_variation_id IS NOT NULL AND m.external_variant_id IS NULL) AS variacao_sem_id_externo
FROM public.produto_map m
WHERE m.source = 'nuvemshop';

-- ===== Q08G | Duplicidade de ids externos na Nuvemshop =========================
-- Custo: BAIXO. Esperado 0 em ambos.
SELECT
  (SELECT count(*) FROM (SELECT external_variant_id FROM public.produto_map
        WHERE source='nuvemshop' AND external_variant_id IS NOT NULL
        GROUP BY 1 HAVING count(*) > 1) x) AS variant_ids_duplicados,
  (SELECT count(*) FROM (SELECT external_id FROM public.produto_map
        WHERE source='nuvemshop' AND product_variation_id IS NULL
        GROUP BY 1 HAVING count(*) > 1) x) AS product_ids_duplicados;

-- ===== Q08H | Produtos ativos sem nenhuma publicação ===========================
-- Custo: MÉDIO. Mostra cobertura de publicação (não é erro por si só).
SELECT
  count(*) AS produtos_ativos,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.produto_map m
                                 WHERE m.source='nuvemshop' AND m.produto_id::bigint = p.id::bigint)) AS publicados_nuvemshop,
  count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.channel_listings l
                                 WHERE l.product_id = p.id AND l.local_status <> 'closed')) AS publicados_marketplace,
  count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.produto_map m
                                     WHERE m.source='nuvemshop' AND m.produto_id::bigint = p.id::bigint)
                    AND NOT EXISTS (SELECT 1 FROM public.channel_listings l
                                    WHERE l.product_id = p.id AND l.local_status <> 'closed')) AS sem_publicacao_alguma
FROM public.products p
WHERE p.active;


-- #############################################################################
-- BLOCO 09 — PEDIDOS E VENDAS DA NUVEMSHOP
-- #############################################################################

-- ===== Q09A | Pedidos importados — visão geral =================================
-- Custo: BAIXO. Colunas confirmadas: source, status, stock_processed, processing_lock,
-- sale_id (migrations 20260521 e 20260515). Nenhum dado de cliente é lido.
SELECT source,
       count(*)                                              AS pedidos,
       count(*) FILTER (WHERE stock_processed)               AS processados,
       count(*) FILTER (WHERE NOT stock_processed)           AS nao_processados,
       count(*) FILTER (WHERE processing_lock)               AS com_lock_ativo,
       count(*) FILTER (WHERE sale_id IS NOT NULL)           AS com_venda_vinculada,
       count(*) FILTER (WHERE stock_processed AND sale_id IS NULL) AS processado_sem_venda,
       count(*) FILTER (WHERE NOT stock_processed AND sale_id IS NOT NULL) AS venda_sem_flag_processado,
       min(created_at) AS primeiro_pedido, max(created_at) AS ultimo_pedido
FROM public.pedidos
GROUP BY 1;
-- COLUNA NÃO CONFIRMADA: pedidos.created_at. Se falhar, remova a última linha do SELECT.

-- ===== Q09B | Estados dos pedidos e locks ======================================
-- Custo: BAIXO.
SELECT status AS status_pedido, stock_processed, processing_lock,
       (sale_id IS NOT NULL) AS tem_venda,
       count(*) AS pedidos,
       min(processing_claimed_at) AS lock_mais_antigo
FROM public.pedidos
GROUP BY 1,2,3,4 ORDER BY 5 DESC;

-- ===== Q09C | Itens de pedido não mapeados =====================================
-- Custo: BAIXO/MÉDIO. Pedido com item sem mapeamento NÃO baixa estoque desse item.
SELECT
  (SELECT count(*) FROM public.pedidos_itens)                                   AS itens_total,
  (SELECT count(*) FROM public.pedidos_itens WHERE mapped)                      AS itens_mapeados,
  (SELECT count(*) FROM public.pedidos_itens WHERE NOT mapped)                  AS itens_nao_mapeados,
  (SELECT count(DISTINCT pedido_id) FROM public.pedidos_itens WHERE NOT mapped) AS pedidos_com_item_nao_mapeado,
  (SELECT count(*) FROM public.pedidos p
     WHERE NOT EXISTS (SELECT 1 FROM public.pedidos_itens i WHERE i.pedido_id = p.id)) AS pedidos_sem_itens;

-- ===== Q09D | Duplicidade de PEDIDO (mesmo external_id) ========================
-- Custo: BAIXO. Há UNIQUE (external_id, source) no banco (pedidos_external_id_source_key);
-- esperado 0. Se >0, a constraint não existe.
SELECT count(*) AS grupos_duplicados, coalesce(sum(n),0) AS pedidos_envolvidos
FROM (SELECT source, external_id, count(*) AS n FROM public.pedidos
      GROUP BY 1,2 HAVING count(*) > 1) x;

-- ===== Q09E | Vendas da Nuvemshop duplicadas para o mesmo pedido externo =======
-- Finalidade: evidência REAL do risco de venda duplicada. A venda guarda "Pedido
-- Nuvemshop #<id>" nas observações; extraímos só o número (nenhum dado pessoal) e
-- contamos vendas NÃO canceladas por número. Custo: MÉDIO.
-- Interpretação: 2+ vendas ativas para o mesmo número = duplicidade provável;
-- 1 ativa + canceladas pode ser reprocessamento legítimo após cancelamento.
WITH v AS (
  SELECT s.id AS sale_id, s.status::text AS status,
         substring(to_jsonb(s)->>'notes' FROM 'Pedido Nuvemshop #([0-9]+)') AS pedido_externo
  FROM public.sales s
  WHERE s.sales_channel = 'nuvemshop'
), g AS (
  SELECT pedido_externo, count(*) AS vendas_total,
         count(*) FILTER (WHERE status NOT IN ('cancelled','returned')) AS vendas_ativas
  FROM v WHERE pedido_externo IS NOT NULL GROUP BY 1
)
SELECT (SELECT count(*) FROM v) AS vendas_nuvemshop,
       (SELECT count(*) FROM v WHERE pedido_externo IS NULL) AS vendas_sem_numero_nas_notas,
       count(*) AS pedidos_externos_distintos,
       count(*) FILTER (WHERE vendas_total  > 1) AS com_mais_de_uma_venda,
       count(*) FILTER (WHERE vendas_ativas > 1) AS com_mais_de_uma_venda_ATIVA
FROM g;

-- ===== Q09F | Lista (só ids técnicos) das duplicidades ATIVAS — máx. 30 ========
-- Custo: MÉDIO. Rodar apenas se Q09E mostrar com_mais_de_uma_venda_ATIVA > 0.
WITH v AS (
  SELECT s.id AS sale_id, s.status::text AS status, s.created_at,
         substring(to_jsonb(s)->>'notes' FROM 'Pedido Nuvemshop #([0-9]+)') AS pedido_externo
  FROM public.sales s WHERE s.sales_channel = 'nuvemshop'
)
SELECT pedido_externo, count(*) AS vendas_ativas,
       array_agg(sale_id ORDER BY sale_id) AS ids_das_vendas,
       min(created_at) AS primeira, max(created_at) AS ultima
FROM v
WHERE pedido_externo IS NOT NULL AND status NOT IN ('cancelled','returned')
GROUP BY 1 HAVING count(*) > 1
ORDER BY max(created_at) DESC LIMIT 30;

-- ===== Q09G | Pedido ↔ venda ↔ estoque: consistência ===========================
-- Custo: MÉDIO. Para vendas ligadas a pedidos Nuvemshop:
--  * várias linhas de pedido apontando a mesma venda;
--  * venda ativa sem nenhum movimento de estoque (reference_id = id da venda);
--  * venda do canal sem pedido correspondente.
SELECT
  (SELECT count(*) FROM (SELECT sale_id FROM public.pedidos WHERE sale_id IS NOT NULL
        GROUP BY 1 HAVING count(*) > 1) x) AS vendas_ligadas_a_mais_de_um_pedido,
  (SELECT count(*) FROM public.sales s
     WHERE s.sales_channel='nuvemshop' AND s.status::text NOT IN ('cancelled','returned')
       AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.reference_id::text = s.id::text)) AS vendas_ativas_sem_movimento_de_estoque,
  (SELECT count(*) FROM public.sales s
     WHERE s.sales_channel='nuvemshop'
       AND NOT EXISTS (SELECT 1 FROM public.pedidos p WHERE p.sale_id = s.id)) AS vendas_nuvemshop_sem_pedido,
  (SELECT count(*) FROM public.pedidos p
     WHERE p.sale_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sales s WHERE s.id = p.sale_id)) AS pedido_com_venda_inexistente;

-- ===== Q09H | Venda cancelada × estoque devolvido (amostra agregada) ===========
-- Custo: MÉDIO. Conta vendas Nuvemshop canceladas e quantas têm movimentos de
-- estorno (mais de um movimento por venda sugere baixa+estorno). Indicador, não prova.
SELECT count(*) AS vendas_nuvemshop_canceladas,
       count(*) FILTER (WHERE (SELECT count(*) FROM public.stock_movements m
                                WHERE m.reference_id::text = s.id::text) >= 2) AS com_2mais_movimentos,
       count(*) FILTER (WHERE (SELECT count(*) FROM public.stock_movements m
                                WHERE m.reference_id::text = s.id::text) = 1) AS com_apenas_1_movimento
FROM public.sales s
WHERE s.sales_channel='nuvemshop' AND s.status::text = 'cancelled';


-- #############################################################################
-- BLOCO 10 — ATACADO
-- #############################################################################

-- ===== Q10A | Pedidos do site de atacado por status ============================
-- Custo: BAIXO. Tabela de migration 20260921 (NÃO CONFIRMADA).
SELECT status,
       count(*) AS pedidos,
       count(*) FILTER (WHERE sale_id IS NOT NULL) AS com_sale_id,
       count(*) FILTER (WHERE sale_id IS NULL)     AS sem_sale_id,
       coalesce(sum(subtotal),0) AS soma_subtotal,
       min(created_at) AS primeiro, max(created_at) AS ultimo
FROM public.wholesale_orders GROUP BY 1 ORDER BY 1;

-- ===== Q10B | Itens e consistência dos pedidos de atacado ======================
-- Custo: BAIXO/MÉDIO.
SELECT
  (SELECT count(*) FROM public.wholesale_orders) AS pedidos,
  (SELECT count(*) FROM public.wholesale_order_items) AS itens,
  (SELECT count(*) FROM public.wholesale_orders o
     WHERE NOT EXISTS (SELECT 1 FROM public.wholesale_order_items i WHERE i.order_id = o.id)) AS pedidos_sem_itens,
  (SELECT count(*) FROM public.wholesale_orders o
     WHERE o.total_items <> (SELECT coalesce(sum(i.quantity),0) FROM public.wholesale_order_items i WHERE i.order_id = o.id)) AS total_items_divergente,
  (SELECT count(*) FROM public.wholesale_orders o
     WHERE o.subtotal <> (SELECT coalesce(sum(i.subtotal),0) FROM public.wholesale_order_items i WHERE i.order_id = o.id)) AS subtotal_divergente,
  (SELECT count(*) FROM public.wholesale_order_items WHERE variation_id IS NULL) AS itens_com_variacao_removida;

-- ===== Q10C | Pedidos de atacado × estoque/financeiro (relação esperada: nenhuma)
-- Custo: BAIXO. sale_id preenchido => há venda; conferimos se essa venda existe e
-- se baixou estoque e gerou financeiro. Sem sale_id, nada deveria ter sido movimentado.
SELECT
  count(*) FILTER (WHERE o.sale_id IS NOT NULL) AS pedidos_com_venda,
  count(*) FILTER (WHERE o.sale_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sales s WHERE s.id=o.sale_id)) AS venda_inexistente,
  count(*) FILTER (WHERE o.sale_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.reference_id::text = o.sale_id::text)) AS com_movimento_de_estoque,
  count(*) FILTER (WHERE o.sale_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.finance_entries f WHERE f.sale_id = o.sale_id)) AS com_lancamento_financeiro
FROM public.wholesale_orders o;

-- ===== Q10D | Vendas de atacado feitas pelo PDV (sale_type='wholesale') ========
-- Custo: BAIXO. Mostra o fluxo realmente em uso para atacado.
SELECT sale_type, coalesce(sales_channel,'(nulo)') AS canal, status::text AS status,
       count(*) AS vendas, min(created_at) AS primeira, max(created_at) AS ultima
FROM public.sales
GROUP BY 1,2,3 ORDER BY 1,2,3;

-- ===== Q10E | Estruturas de preço de atacado ===================================
-- Custo: BAIXO.
SELECT
  count(*) FILTER (WHERE p.wholesale_enabled)                              AS produtos_habilitados_atacado,
  count(*) FILTER (WHERE p.wholesale_enabled AND p.wholesale_price IS NULL) AS habilitados_sem_preco_atacado,
  count(*) FILTER (WHERE p.wholesale_price IS NOT NULL)                    AS com_preco_atacado,
  (SELECT count(*) FROM public.product_variations v WHERE v.wholesale_price_override IS NOT NULL) AS variacoes_com_override_atacado,
  count(*) FILTER (WHERE p.wholesale_price IS NOT NULL AND p.wholesale_price >= p.base_price) AS preco_atacado_maior_ou_igual_ao_varejo
FROM public.products p;

-- ===== Q10F | Outras estruturas de atacado (descoberta, nunca falha) ===========
-- Finalidade: confirmar a ausência de cadastro/tabela de preços de atacadista.
SELECT table_name AS tabela
FROM information_schema.tables
WHERE table_schema='public'
  AND (table_name ILIKE '%wholesale%' OR table_name ILIKE '%atacad%' OR table_name ILIKE '%price%'
       OR table_name ILIKE '%preco%' OR table_name ILIKE '%reserv%')
ORDER BY 1;


-- #############################################################################
-- BLOCO 11 — RLS E PERMISSÕES
-- #############################################################################

-- ===== Q11A | RLS por tabela (public) ==========================================
-- Custo: BAIXO.
SELECT c.relname AS tabela, c.relrowsecurity AS rls_ligado, c.relforcerowsecurity AS rls_forcado,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p')
ORDER BY c.relrowsecurity, c.relname;

-- ===== Q11B | Policies permissivas demais (sem expor expressões completas) =====
-- Custo: BAIXO. "qual_e_true" = USING (true). Tabelas internas com isso = risco.
SELECT tablename AS tabela, policyname AS policy, cmd, roles,
       (qual = 'true') AS using_true, (with_check = 'true') AS check_true,
       (qual ILIKE '%company_id%' OR with_check ILIKE '%company_id%') AS filtra_empresa
FROM pg_policies
WHERE schemaname='public'
  AND (qual = 'true' OR with_check = 'true' OR policyname ILIKE '%full_access%')
ORDER BY tablename, policyname;

-- ===== Q11C | Tabelas SEM RLS e com privilégios para anon/authenticated ========
-- Custo: BAIXO. Prioridade: tabelas internas (wholesale_*, channel_*, integration_*,
-- company_integrations, fiscal_*, pedidos, stock_*, sales*).
SELECT c.relname AS tabela,
       c.relrowsecurity AS rls_ligado,
       has_table_privilege('anon', c.oid, 'SELECT')          AS anon_le,
       has_table_privilege('anon', c.oid, 'INSERT')          AS anon_insere,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_le,
       has_table_privilege('authenticated', c.oid, 'UPDATE') AS authenticated_atualiza
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p')
  AND (NOT c.relrowsecurity
       OR c.relname ~ '^(wholesale_|channel_|integration_|inbound_|fiscal_|company_integrations|pedidos|stock|sale|produto_map|product_color)')
ORDER BY c.relrowsecurity, c.relname;

-- ===== Q11D | Tabelas que o cliente externo (site de atacado) toca =============
-- O site público acessa via service_role no servidor. Esperado: anon NÃO lê estas.
-- Custo: BAIXO.
SELECT c.relname AS tabela,
       c.relrowsecurity AS rls_ligado,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_le
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname LIKE 'wholesale\_%' ESCAPE '\'
ORDER BY 1;


-- #############################################################################
-- BLOCO 12 — DIAGNÓSTICO COMPLEMENTAR
-- #############################################################################

-- ===== Q12A | Origem dos custos gravados nas vendas (por canal, 180 dias) ======
-- Finalidade: confirmar R9 (custo da Nuvemshop vindo de tabela legada). Custo: MÉDIO.
-- Compara o unit_cost gravado com o custo CADASTRAL atual e com o custo médio do saldo
-- oficial e do legado. Valores mudam com o tempo: use como indicador, não como prova.
WITH base AS (
  SELECT s.sales_channel, si.unit_cost, si.product_variation_id
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.created_at >= now() - interval '180 days'
    AND s.status::text NOT IN ('cancelled')
), ref AS (
  SELECT b.sales_channel, b.unit_cost,
         round(coalesce(pv.cost_override, p.base_cost, 0)::numeric, 2) AS custo_cadastral,
         (SELECT round(avg(sb.avg_cost)::numeric,2) FROM public.stock_balances sb
            WHERE sb.product_variation_id = b.product_variation_id AND sb.quantity > 0) AS custo_medio_oficial,
         (SELECT round(st.avg_cost::numeric,2) FROM public.stock st
            WHERE st.product_variation_id = b.product_variation_id LIMIT 1) AS custo_legado
  FROM base b
  JOIN public.product_variations pv ON pv.id = b.product_variation_id
  JOIN public.products p ON p.id = pv.product_id
)
SELECT coalesce(sales_channel,'(nulo)') AS canal,
       count(*) AS itens,
       count(*) FILTER (WHERE unit_cost = 0 OR unit_cost IS NULL) AS custo_zero,
       count(*) FILTER (WHERE round(unit_cost::numeric,2) = custo_cadastral) AS igual_ao_cadastral,
       count(*) FILTER (WHERE round(unit_cost::numeric,2) = custo_legado) AS igual_ao_legado_stock,
       count(*) FILTER (WHERE round(unit_cost::numeric,2) = custo_medio_oficial) AS igual_ao_medio_oficial
FROM ref GROUP BY 1 ORDER BY 2 DESC;

-- ===== Q12B | Idempotência / filas de canais (inbound_events) ==================
-- Custo: BAIXO. Tabela de migration 202609261100 (NÃO CONFIRMADA).
SELECT provider, status, count(*) AS eventos,
       coalesce(sum(received_count),0) AS notificacoes_recebidas,
       max(attempts) AS max_tentativas,
       min(created_at) AS mais_antigo
FROM public.inbound_events GROUP BY 1,2 ORDER BY 1,2;

-- ===== Q12C | Pedidos de canal (ML) por estado e consistência ==================
-- Custo: BAIXO. Tabela NÃO CONFIRMADA (202609261100).
SELECT provider, processing_state, is_test, count(*) AS pedidos,
       count(*) FILTER (WHERE sale_id IS NOT NULL) AS com_venda,
       (SELECT count(*) FROM (SELECT sale_id FROM public.channel_orders WHERE sale_id IS NOT NULL
            GROUP BY 1 HAVING count(*) > 1) d) AS vendas_compartilhadas_no_total
FROM public.channel_orders GROUP BY 1,2,3 ORDER BY 1,2,3;

-- ===== Q12D | Fila de eventos de domínio (outbox) e entregas ===================
-- Custo: BAIXO. Eventos presos = risco de integrações (n8n/Chatwoot) paradas.
SELECT 'outbox' AS fila, status, count(*) AS qtd, min(created_at) AS mais_antigo
FROM public.integration_outbox GROUP BY 1,2
UNION ALL
SELECT 'deliveries', status, count(*), min(created_at)
FROM public.integration_event_deliveries GROUP BY 1,2
ORDER BY 1,2;
-- COLUNAS NÃO CONFIRMADAS: status/created_at nessas duas tabelas (confirmar em Q01C se falhar).

-- ===== Q12E | Kits: estrutura e uso ============================================
-- Custo: BAIXO. Tabelas/colunas de 202609231000 (NÃO CONFIRMADAS).
SELECT
  (SELECT count(*) FROM public.products WHERE product_kind = 'kit')              AS produtos_kit,
  (SELECT count(*) FROM public.product_kit_components)                           AS linhas_de_componentes,
  (SELECT count(*) FROM public.products p WHERE p.product_kind='kit'
     AND NOT EXISTS (SELECT 1 FROM public.product_variations v
                     JOIN public.product_kit_components k ON k.kit_product_variation_id = v.id
                     WHERE v.product_id = p.id))                                 AS kits_sem_componentes,
  (SELECT count(*) FROM public.sale_item_components)                             AS consumos_de_componente_em_vendas,
  (SELECT count(*) FROM public.stock_availability_changes)                       AS fila_disponibilidade_total;

-- ===== Q12F | Integridade referencial geral das vendas =========================
-- Custo: MÉDIO. Esperado 0 em todas.
SELECT
  (SELECT count(*) FROM public.sale_items si WHERE NOT EXISTS (SELECT 1 FROM public.sales s WHERE s.id = si.sale_id)) AS itens_sem_venda,
  (SELECT count(*) FROM public.sale_items si WHERE NOT EXISTS (SELECT 1 FROM public.product_variations v WHERE v.id = si.product_variation_id)) AS itens_sem_variacao,
  (SELECT count(*) FROM public.sales s WHERE NOT EXISTS (SELECT 1 FROM public.sale_items si WHERE si.sale_id = s.id)) AS vendas_sem_itens,
  (SELECT count(*) FROM public.finance_entries f WHERE f.sale_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.sales s WHERE s.id = f.sale_id)) AS financeiro_sem_venda;
