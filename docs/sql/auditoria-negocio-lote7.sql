-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 7 (somente leitura)
-- Transforma o diagnóstico de estoque em LISTAS DE AÇÃO:
--   V01 = o que liquidar/montar em kit;  V02 = o que (pouco) repor;
--   V03 = ritmo semanal de vendas (para acompanhar a meta).
-- Usa stock_balances (fonte real do saldo).
-- =============================================================================

-- ===== V01 | 40 maiores capitais SEM venda em 90 dias (candidatos a kit/saída)
WITH v AS (
  SELECT si.product_variation_id,
         SUM(si.quantity) FILTER (WHERE s.sale_date >= NOW() - INTERVAL '90 days') AS vendido_90d,
         MAX(s.sale_date)::date AS ultima_venda
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned')
  GROUP BY 1
), e AS (
  SELECT product_variation_id, SUM(quantity) AS qtd, MAX(avg_cost) AS custo
  FROM public.stock_balances GROUP BY 1
)
SELECT p.name, pv.sku_variation, e.qtd AS pecas,
       ROUND(e.qtd * e.custo, 2)                         AS capital_a_custo,
       ROUND(COALESCE(pv.price_override, p.base_price),2) AS preco_cadastrado,
       v.ultima_venda
FROM e
JOIN public.product_variations pv ON pv.id = e.product_variation_id
JOIN public.products p ON p.id = pv.product_id
LEFT JOIN v ON v.product_variation_id = e.product_variation_id
WHERE e.qtd > 0 AND COALESCE(v.vendido_90d,0) = 0
ORDER BY capital_a_custo DESC
LIMIT 40;

-- ===== V02 | Reposição enxuta: vendem e estão com <= 3 meses de cobertura ====
-- sugestao = peças para chegar a ~2 meses de cobertura (não é ordem de compra).
WITH v AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
), e AS (
  SELECT product_variation_id, SUM(quantity) AS qtd, MAX(avg_cost) AS custo
  FROM public.stock_balances GROUP BY 1
)
SELECT p.name, pv.sku_variation, COALESCE(e.qtd,0) AS estoque, v.vendido_90d,
       ROUND(COALESCE(e.qtd,0) / (v.vendido_90d / 3.0), 1)               AS meses_cobertura,
       GREATEST(CEIL(v.vendido_90d / 3.0 * 2 - COALESCE(e.qtd,0)), 0)    AS sugestao_pecas,
       ROUND(GREATEST(CEIL(v.vendido_90d / 3.0 * 2 - COALESCE(e.qtd,0)), 0) * COALESCE(e.custo,0), 2) AS custo_estimado
FROM v
JOIN public.product_variations pv ON pv.id = v.product_variation_id
JOIN public.products p ON p.id = pv.product_id
LEFT JOIN e ON e.product_variation_id = v.product_variation_id
WHERE v.vendido_90d >= 6
  AND COALESCE(e.qtd,0) / (v.vendido_90d / 3.0) <= 3
ORDER BY v.vendido_90d DESC
LIMIT 40;

-- ===== V03 | Ritmo semanal das últimas 12 semanas ============================
SELECT DATE_TRUNC('week', sale_date)::date AS semana,
       COUNT(*)                            AS vendas,
       ROUND(SUM(total), 2)                AS faturamento,
       ROUND(AVG(total), 2)                AS ticket,
       ROUND(100.0 * COUNT(*) FILTER (WHERE customer_id <> 10) / COUNT(*), 1) AS pct_identificadas
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
  AND sale_date >= NOW() - INTERVAL '12 weeks'
GROUP BY 1 ORDER BY 1;
