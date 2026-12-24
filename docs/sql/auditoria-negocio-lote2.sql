-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 2 (somente leitura)
-- Uma consulta por vez. M03 e M05 trazem a coluna "description" de lançamentos:
-- confira antes de colar se não há nome de pessoa/dado sensível.
-- =============================================================================

-- ===== M01 | Itens com custo ZERO por mês (distorcem a margem) ===============
SELECT DATE_TRUNC('month', s.sale_date)::date AS mes,
       COUNT(*) FILTER (WHERE COALESCE(si.unit_cost,0) = 0)           AS itens_custo_zero,
       COUNT(*)                                                       AS itens,
       ROUND(SUM(si.total_price) FILTER (WHERE COALESCE(si.unit_cost,0) = 0), 2) AS receita_custo_zero,
       ROUND(100.0 * SUM(si.total_price) FILTER (WHERE COALESCE(si.unit_cost,0) = 0)
             / NULLIF(SUM(si.total_price),0), 1)                      AS pct_receita_sem_custo
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== M02 | Margem AJUSTADA: custo zero trocado pelo custo cadastrado =======
-- (base_cost do produto / cost_override da variação). Estimativa, não contábil.
SELECT DATE_TRUNC('month', s.sale_date)::date AS mes,
       ROUND(SUM(si.total_price), 2) AS receita_itens,
       ROUND(SUM(si.quantity * COALESCE(NULLIF(si.unit_cost,0), NULLIF(pv.cost_override,0), p.base_cost, 0)), 2) AS cmv_ajustado,
       ROUND(100.0 * (SUM(si.total_price)
             - SUM(si.quantity * COALESCE(NULLIF(si.unit_cost,0), NULLIF(pv.cost_override,0), p.base_cost, 0)))
             / NULLIF(SUM(si.total_price),0), 1) AS margem_ajustada_pct
FROM public.sale_items si
JOIN public.sales s               ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== M03 | Despesas operacionais grandes (> R$ 1.000), uma a uma ===========
SELECT reference_date, category, ROUND(amount,2) AS valor, description,
       payment_status
FROM public.finance_entries
WHERE type = 'expense' AND category <> 'stock_purchase' AND amount > 1000
ORDER BY amount DESC
LIMIT 30;

-- ===== M04 | Conciliação de estoque: compras × vendido × saldo ===============
SELECT 'compras (stock_lots.total_lot_cost)'  AS item, ROUND(SUM(total_lot_cost),2) AS valor FROM public.stock_lots
UNION ALL
SELECT 'compras (finance_entries stock_purchase)', ROUND(SUM(amount),2)
  FROM public.finance_entries WHERE category='stock_purchase' AND type='expense'
UNION ALL
SELECT 'saldo restante nos lotes a custo', ROUND(SUM(quantity_remaining * cost_per_unit),2) FROM public.stock_lots
UNION ALL
SELECT 'saldo em stock a custo médio', ROUND(SUM(quantity * avg_cost),2) FROM public.stock
UNION ALL
SELECT 'CMV vendas válidas (sale_items)', ROUND(SUM(si.unit_cost * si.quantity),2)
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned');

-- ===== M05 | Marketing: lançamentos e custos por campanha ====================
SELECT cost_date, category, ROUND(amount,2) AS valor, description, campaign_id
FROM public.marketing_costs
ORDER BY cost_date;

-- ===== M06 | Peças por venda (UPT) e ticket por mês ==========================
SELECT DATE_TRUNC('month', s.sale_date)::date AS mes,
       ROUND(SUM(si.quantity)::numeric / COUNT(DISTINCT s.id), 2) AS pecas_por_venda,
       ROUND(SUM(si.total_price) / NULLIF(SUM(si.quantity),0), 2) AS preco_medio_peca,
       ROUND(100.0 * COUNT(DISTINCT s.id) FILTER (WHERE s.total < 50) / COUNT(DISTINCT s.id), 1) AS pct_vendas_abaixo_50
FROM public.sales s
JOIN public.sale_items si ON si.sale_id = s.id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== M07 | Vendas identificadas × consumidor padrão (cliente 10) por mês ===
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       COUNT(*) FILTER (WHERE customer_id = 10)  AS vendas_cliente_10,
       COUNT(*) FILTER (WHERE customer_id <> 10) AS vendas_identificadas,
       ROUND(100.0 * COUNT(*) FILTER (WHERE customer_id = 10) / COUNT(*), 1) AS pct_sem_identificar
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== M08 | Clientes IDENTIFICADOS: recompra real (exclui cliente 10) ======
WITH c AS (
  SELECT customer_id, COUNT(*) AS compras, SUM(total) AS gasto,
         MIN(sale_date) AS primeira, MAX(sale_date) AS ultima
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  GROUP BY customer_id
)
SELECT COUNT(*)                                        AS clientes,
       COUNT(*) FILTER (WHERE compras >= 2)            AS recompraram,
       ROUND(100.0 * COUNT(*) FILTER (WHERE compras >= 2) / COUNT(*), 1) AS taxa_recompra_pct,
       ROUND(AVG(gasto), 2)                            AS gasto_medio,
       COUNT(*) FILTER (WHERE primeira >= NOW() - INTERVAL '30 days')    AS novos_30d,
       COUNT(*) FILTER (WHERE ultima  <  NOW() - INTERVAL '90 days')     AS inativos_90d
FROM c;

-- ===== M09 | Mix de pagamento por mês (base p/ taxa de cartão) ===============
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       ROUND(SUM(total) FILTER (WHERE payment_method IN ('credit_card','card')), 2) AS credito,
       ROUND(SUM(total) FILTER (WHERE payment_method = 'debit_card'), 2)           AS debito,
       ROUND(SUM(total) FILTER (WHERE payment_method = 'pix'), 2)                  AS pix,
       ROUND(SUM(total) FILTER (WHERE payment_method = 'cash'), 2)                 AS dinheiro
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== M10 | Idade do estoque (lotes com saldo, por mês de entrada) =========
SELECT DATE_TRUNC('month', entry_date)::date AS mes_entrada,
       SUM(quantity_remaining)                                  AS pecas_em_saldo,
       ROUND(SUM(quantity_remaining * cost_per_unit), 2)        AS capital_a_custo,
       ROUND(100.0 * SUM(quantity_remaining) / NULLIF(SUM(quantity_original),0), 1) AS pct_ainda_nao_vendido
FROM public.stock_lots
WHERE quantity_remaining > 0
GROUP BY 1 ORDER BY 1;

-- ===== M11 | Curva ABC: quantos produtos geram 80% da receita ================
WITH r AS (
  SELECT p.id, SUM(si.total_price) AS receita
  FROM public.sale_items si
  JOIN public.sales s               ON s.id = si.sale_id
  JOIN public.product_variations pv ON pv.id = si.product_variation_id
  JOIN public.products p            ON p.id = pv.product_id
  WHERE s.status NOT IN ('cancelled','returned')
  GROUP BY p.id
), acc AS (
  SELECT receita,
         SUM(receita) OVER (ORDER BY receita DESC) / SUM(receita) OVER () AS acumulado
  FROM r
)
SELECT (SELECT COUNT(*) FROM r)                              AS produtos_que_venderam,
       COUNT(*) FILTER (WHERE acumulado <= 0.8)              AS produtos_ate_80pct_receita,
       (SELECT COUNT(*) FROM public.products WHERE active)   AS produtos_ativos_cadastrados
FROM acc;

-- ===== M12 | Frete cobrado × frete lançado por mês (N15 corrigido) ===========
WITH cobrado AS (
  SELECT DATE_TRUNC('month', sale_date)::date AS mes, SUM(shipping_charged) AS frete_cobrado
  FROM public.sales WHERE status NOT IN ('cancelled','returned') GROUP BY 1
), custo AS (
  SELECT DATE_TRUNC('month', reference_date)::date AS mes, SUM(amount) AS frete_custo
  FROM public.finance_entries WHERE category='freight_cost' AND type='expense' GROUP BY 1
)
SELECT COALESCE(a.mes,b.mes) AS mes,
       ROUND(a.frete_cobrado,2) AS frete_cobrado,
       ROUND(b.frete_custo,2)   AS frete_custo_lancado
FROM cobrado a FULL OUTER JOIN custo b ON a.mes = b.mes
ORDER BY 1;

-- ===== M13 | Compromissos futuros (despesas ainda não pagas) =================
SELECT payment_status, category, COUNT(*) AS qtd, ROUND(SUM(amount),2) AS valor,
       MIN(reference_date) AS de, MAX(reference_date) AS ate
FROM public.finance_entries
WHERE type='expense' AND payment_status IN ('pending','scheduled')
GROUP BY 1,2 ORDER BY valor DESC;

-- ===== M14 | Vendas por dia da semana ========================================
SELECT EXTRACT(DOW FROM sale_date)::int AS dia_semana_0dom,
       COUNT(*) AS vendas, ROUND(SUM(total),2) AS total, ROUND(AVG(total),2) AS ticket
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;
