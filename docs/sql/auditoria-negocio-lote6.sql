-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 6 (somente leitura)
-- CORREÇÃO: desde 20260610_multi_estoque.sql a fonte de verdade do saldo é
-- `stock_balances` (por local). A tabela `stock` é legada e parou de ser
-- atualizada em junho/2026. As consultas N14, M04, R02, R04, R06, R07, T01 e
-- T02 usaram `stock` e devem ser DESCONSIDERADAS — estas aqui as substituem.
-- =============================================================================

-- ===== U01 | Saldo real por local (peças e capital a custo) ==================
SELECT sl.name AS local,
       COUNT(*) FILTER (WHERE sb.quantity > 0)                       AS variacoes_com_saldo,
       SUM(sb.quantity)                                              AS pecas,
       ROUND(SUM(sb.quantity * sb.avg_cost), 2)                      AS capital_a_custo,
       COUNT(*) FILTER (WHERE sb.quantity > 0 AND COALESCE(sb.avg_cost,0) = 0) AS com_saldo_sem_custo
FROM public.stock_balances sb
JOIN public.stock_locations sl ON sl.id = sb.stock_location_id
GROUP BY sl.name
ORDER BY pecas DESC;

-- ===== U02 | Razão × stock_balances × tabela antiga ==========================
SELECT (SELECT SUM(quantity) FROM public.stock_movements) AS pelo_razao,
       (SELECT SUM(quantity) FROM public.stock_balances)  AS em_stock_balances,
       (SELECT SUM(quantity) FROM public.stock)           AS na_tabela_antiga_stock;

-- ===== U03 | Diferença razão × stock_balances por categoria ==================
WITH m AS (
  SELECT product_variation_id, SUM(quantity) AS ledger
  FROM public.stock_movements GROUP BY 1
), b AS (
  SELECT product_variation_id, SUM(quantity) AS saldo, MAX(avg_cost) AS custo
  FROM public.stock_balances GROUP BY 1
), d AS (
  SELECT p.category_id,
         COALESCE(m.ledger,0) - COALESCE(b.saldo,0)                         AS dif,
         COALESCE(NULLIF(b.custo,0), NULLIF(pv.cost_override,0), p.base_cost, 0) AS custo
  FROM public.product_variations pv
  JOIN public.products p ON p.id = pv.product_id
  LEFT JOIN m ON m.product_variation_id = pv.id
  LEFT JOIN b ON b.product_variation_id = pv.id
)
SELECT COALESCE(cat.name,'(sem categoria)') AS categoria,
       COUNT(*) FILTER (WHERE dif <> 0)     AS variacoes_com_diferenca,
       SUM(dif)                             AS pecas_diferenca,
       ROUND(SUM(dif * custo), 2)           AS valor_a_custo
FROM d LEFT JOIN public.categories cat ON cat.id = d.category_id
GROUP BY 1 HAVING SUM(dif) <> 0
ORDER BY ABS(SUM(dif * custo)) DESC;

-- ===== U04 | Cobertura do estoque REAL (substitui N14) =======================
WITH vendas90 AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
), est AS (
  SELECT product_variation_id, SUM(quantity) AS qtd, MAX(avg_cost) AS custo
  FROM public.stock_balances GROUP BY 1
)
SELECT CASE WHEN COALESCE(v.vendido_90d,0) = 0 THEN 'sem venda em 90d'
            WHEN e.qtd / NULLIF(v.vendido_90d / 3.0,0) > 6 THEN 'cobertura > 6 meses'
            WHEN e.qtd / NULLIF(v.vendido_90d / 3.0,0) > 3 THEN 'cobertura 3-6 meses'
            ELSE 'cobertura <= 3 meses' END AS situacao,
       COUNT(*)                         AS variacoes,
       SUM(e.qtd)                       AS pecas,
       ROUND(SUM(e.qtd * e.custo), 2)   AS capital_a_custo
FROM est e
LEFT JOIN vendas90 v ON v.product_variation_id = e.product_variation_id
WHERE e.qtd > 0
GROUP BY 1 ORDER BY capital_a_custo DESC;

-- ===== U05 | Campeões de venda com pouco estoque REAL (substitui R07) ========
WITH v AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
), e AS (
  SELECT product_variation_id, SUM(quantity) AS qtd
  FROM public.stock_balances GROUP BY 1
)
SELECT p.name, pv.sku_variation, v.vendido_90d, COALESCE(e.qtd,0) AS estoque_real
FROM v
JOIN public.product_variations pv ON pv.id = v.product_variation_id
JOIN public.products p ON p.id = pv.product_id
LEFT JOIN e ON e.product_variation_id = v.product_variation_id
WHERE v.vendido_90d >= 15 AND COALESCE(e.qtd,0) <= 5
ORDER BY v.vendido_90d DESC
LIMIT 30;

-- ===== U06 | Capital em estoque por categoria × vendas 90d ===================
WITH est AS (
  SELECT product_variation_id, SUM(quantity) AS qtd, MAX(avg_cost) AS custo
  FROM public.stock_balances GROUP BY 1
), v AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
)
SELECT COALESCE(cat.name,'(sem categoria)') AS categoria,
       SUM(e.qtd)                           AS pecas_em_estoque,
       ROUND(SUM(e.qtd * e.custo), 2)       AS capital_a_custo,
       COALESCE(SUM(v.vendido_90d),0)       AS vendido_90d,
       ROUND(SUM(e.qtd)::numeric / NULLIF(SUM(v.vendido_90d) / 3.0, 0), 1) AS meses_de_cobertura
FROM est e
JOIN public.product_variations pv ON pv.id = e.product_variation_id
JOIN public.products p ON p.id = pv.product_id
LEFT JOIN public.categories cat ON cat.id = p.category_id
LEFT JOIN v ON v.product_variation_id = e.product_variation_id
WHERE e.qtd > 0
GROUP BY 1 ORDER BY capital_a_custo DESC;

-- ===== U07 | Os lançamentos de marketing de agosto, com autoria e data =======
SELECT id, reference_date, ROUND(amount,2) AS valor, description, payment_status,
       marketing_cost_id, cash_movement_id, paid_at, created_at, created_by, notes
FROM public.finance_entries
WHERE category = 'marketing' AND type = 'expense'
  AND reference_date BETWEEN '2026-08-01' AND '2026-08-31'
ORDER BY id;
