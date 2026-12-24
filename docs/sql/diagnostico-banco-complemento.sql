-- =============================================================================
-- DIAGNÓSTICO COMPLEMENTAR (Fase 2) — SOMENTE LEITURA
-- Gerado após os resultados dos lotes L01–L20. Mesmas regras do arquivo principal:
-- só SELECT/WITH, sem dado pessoal, sem corpo de função, sem SELECT * em produção.
-- Execute uma consulta por vez e cole o resultado com o identificador (F01…).
-- NÃO foram executadas em banco de teste (diferente do arquivo principal): se der
-- erro de coluna, cole a mensagem.
-- =============================================================================

-- ===== F01 | RLS das tabelas que ficaram FORA do Q11A (lista cortada em 'push_send_logs') =====
-- Prioridade ALTA. Custo: BAIXO.
SELECT c.relname AS tabela, c.relrowsecurity AS rls_ligado,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname > 'push_send_logs'
ORDER BY c.relrowsecurity, c.relname;

-- ===== F02 | Policies das tabelas centrais (sem expressões completas) ==========
-- Prioridade ALTA. Custo: BAIXO.
SELECT tablename AS tabela, policyname AS policy, cmd, roles,
       (qual ILIKE '%company_id%' OR with_check ILIKE '%company_id%') AS filtra_empresa,
       (qual = 'true') AS using_true
FROM pg_policies
WHERE schemaname='public'
  AND tablename IN ('sales','sale_items','sale_payments','sale_recipients','stock_balances',
                    'stock_movements','stock_locations','customers','users','products',
                    'product_variations','finance_entries','crm_messages','crm_conversations')
ORDER BY tablename, policyname;

-- ===== F03 | Jobs agendados no pg_cron (SEM o comando, que pode conter segredo) =====
-- Prioridade ALTA: mostra se os jobs de canais/outbox estão agendados. Custo: BAIXO.
SELECT jobid, jobname, schedule, active FROM cron.job ORDER BY jobid;

-- ===== F04 | Fila outbox parada: por tipo de evento e idade ====================
-- Prioridade ALTA. Custo: BAIXO. 551 eventos 'pending' desde 2026-08-17.
SELECT event_type, status, count(*) AS qtd, min(created_at) AS mais_antigo, max(created_at) AS mais_recente
FROM public.integration_outbox GROUP BY 1,2 ORDER BY 3 DESC;
-- Entregas geradas (Q12D mostrou 0 linhas em integration_event_deliveries):
SELECT count(*) AS entregas_total FROM public.integration_event_deliveries;

-- ===== F05 | Vendas da Nuvemshop pelo TEXTO das observações, SEM filtrar canal ====
-- Substitui Q09E (que filtrou sales_channel='nuvemshop' e deu 0 porque as 5 vendas
-- são anteriores à coluna sales_channel). Só o número do pedido externo é extraído.
-- Prioridade ALTA. Custo: MÉDIO.
WITH v AS (
  SELECT s.id AS sale_id, s.status::text AS status, s.created_at,
         substring(to_jsonb(s)->>'notes' FROM 'Pedido Nuvemshop #([0-9]+)') AS pedido_externo
  FROM public.sales s
  WHERE to_jsonb(s)->>'notes' ILIKE '%Pedido Nuvemshop #%'
)
SELECT count(*) AS vendas_com_texto_nuvemshop,
       count(DISTINCT pedido_externo) AS pedidos_externos_distintos,
       count(*) FILTER (WHERE status NOT IN ('cancelled','returned')) AS vendas_ativas,
       (SELECT count(*) FROM (SELECT pedido_externo FROM v WHERE status NOT IN ('cancelled','returned')
                              GROUP BY 1 HAVING count(*) > 1) d) AS pedidos_com_mais_de_uma_venda_ativa,
       min(created_at) AS primeira, max(created_at) AS ultima
FROM v;

-- ===== F06 | Custo zero nas vendas, por mês e canal (2026) =====================
-- Prioridade MÉDIA. Custo: MÉDIO. Mostra se o problema de custo zero ainda ocorre.
SELECT to_char(date_trunc('month', s.created_at), 'YYYY-MM') AS mes,
       coalesce(s.sales_channel,'(nulo)') AS canal,
       count(*) AS itens,
       count(*) FILTER (WHERE si.unit_cost IS NULL OR si.unit_cost = 0) AS itens_custo_zero
FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
WHERE s.status::text <> 'cancelled' AND s.created_at >= date '2026-04-01'
GROUP BY 1,2 ORDER BY 1,2;

-- ===== F07 | Ids de variação com divergência saldo × ledger: histórico por tipo ==
-- Prioridade BAIXA. Custo: BAIXO. Variações 247, 618 e 56 (ids técnicos).
SELECT product_variation_id, type, count(*) AS movimentos, sum(quantity) AS soma, min(created_at) AS primeiro, max(created_at) AS ultimo
FROM public.stock_movements
WHERE product_variation_id IN (247, 618, 56)
GROUP BY 1,2 ORDER BY 1,2;

-- ===== F08 | Q08G que não veio: ids externos duplicados na Nuvemshop ============
-- Prioridade BAIXA. Custo: BAIXO.
SELECT
  (SELECT count(*) FROM (SELECT external_variant_id FROM public.produto_map
        WHERE source='nuvemshop' AND external_variant_id IS NOT NULL
        GROUP BY 1 HAVING count(*) > 1) x) AS variant_ids_duplicados,
  (SELECT count(*) FROM (SELECT external_id FROM public.produto_map
        WHERE source='nuvemshop' AND product_variation_id IS NULL
        GROUP BY 1 HAVING count(*) > 1) x) AS product_ids_duplicados;

-- ===== F09 | Dimensões de frete (nomes reais: weight_kg etc.) ==================
-- Substitui o palpite 'weight_g' do Q02D. Prioridade BAIXA. Custo: BAIXO.
SELECT count(*) AS produtos,
       count(*) FILTER (WHERE weight_kg IS NOT NULL) AS com_peso,
       count(*) FILTER (WHERE package_length_cm IS NOT NULL AND package_width_cm IS NOT NULL
                          AND package_height_cm IS NOT NULL) AS com_dimensoes
FROM public.products;

-- ===== F10 | Outras aplicações no mesmo banco (somente nomes e RLS) ============
-- Prioridade MÉDIA: os schemas crm, messaging, attribution, analytics e capi_queue
-- não existem neste repositório. Custo: BAIXO.
SELECT n.nspname AS schema, c.relname AS tabela, c.relrowsecurity AS rls_ligado
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('crm','messaging','attribution','analytics','capi_queue') AND c.relkind='r'
ORDER BY 1,2;

-- ===== F11 | Tabelas expostas a 'anon' com RLS desligado: linhas (ordem de grandeza) =====
-- Prioridade ALTA, para dimensionar a exposição. Custo: BAIXO (estimativa do catálogo,
-- sem ler as tabelas). Não retorna conteúdo.
SELECT c.relname AS tabela, c.reltuples::bigint AS linhas_estimadas
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity
  AND has_table_privilege('anon', c.oid, 'SELECT')
ORDER BY 2 DESC;
