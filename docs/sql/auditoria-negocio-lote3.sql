-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 3 (somente leitura)
-- Foco: onde foram parar ~2.600 peças / ~R$ 29 mil de estoque, origem das vendas
-- e quanto cada categoria foi COMPRADA × VENDIDA.
-- =============================================================================

-- ===== R01 | Razão de movimentos de estoque (por tipo) =======================
SELECT type,
       COUNT(*)                 AS movimentos,
       SUM(quantity)            AS pecas_liquidas,
       SUM(ABS(quantity))       AS pecas_absolutas,
       MIN(created_at)::date    AS desde,
       MAX(created_at)::date    AS ate
FROM public.stock_movements
GROUP BY type
ORDER BY movimentos DESC;

-- ===== R02 | Ledger × tabela stock: a soma dos movimentos fecha com o saldo? ==
SELECT (SELECT SUM(quantity) FROM public.stock_movements) AS pecas_pelo_ledger,
       (SELECT SUM(quantity) FROM public.stock)           AS pecas_na_tabela_stock,
       (SELECT SUM(quantity_original) FROM public.stock_lots) AS pecas_compradas_lotes,
       (SELECT SUM(quantity_remaining) FROM public.stock_lots) AS saldo_nos_lotes,
       (SELECT SUM(quantity) FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
         WHERE s.status NOT IN ('cancelled','returned')) AS pecas_vendidas;

-- ===== R03 | Vendas ligam a lote? (FIFO está funcionando?) ===================
SELECT COUNT(*)                                   AS itens_vendidos,
       COUNT(*) FILTER (WHERE stock_lot_id IS NULL) AS itens_sem_lote,
       COUNT(*) FILTER (WHERE stock_lot_id IS NOT NULL) AS itens_com_lote
FROM public.sale_items;

-- ===== R04 | Estoque negativo ou com custo médio zero ========================
SELECT COUNT(*) FILTER (WHERE quantity < 0)                  AS variacoes_negativas,
       COALESCE(SUM(quantity) FILTER (WHERE quantity < 0),0) AS pecas_negativas,
       COUNT(*) FILTER (WHERE quantity > 0 AND COALESCE(avg_cost,0) = 0) AS com_saldo_e_custo_zero,
       COALESCE(SUM(quantity) FILTER (WHERE quantity > 0 AND COALESCE(avg_cost,0) = 0),0) AS pecas_sem_custo
FROM public.stock;

-- ===== R05 | Origem das vendas (campo sale_origin) ===========================
SELECT COALESCE(sale_origin::text,'(nulo)') AS origem,
       COUNT(*) AS vendas,
       ROUND(SUM(total),2) AS total,
       ROUND(AVG(total),2) AS ticket
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY total DESC;

-- ===== R06 | Comprado × vendido por categoria (onde estou comprando demais) ==
WITH comprado AS (
  SELECT cat.id, SUM(sl.quantity_original) AS pecas_compradas, SUM(sl.total_lot_cost) AS custo_comprado
  FROM public.stock_lots sl
  JOIN public.product_variations pv ON pv.id = sl.product_variation_id
  JOIN public.products p ON p.id = pv.product_id
  JOIN public.categories cat ON cat.id = p.category_id
  GROUP BY cat.id
), vendido AS (
  SELECT cat.id, SUM(si.quantity) AS pecas_vendidas
  FROM public.sale_items si
  JOIN public.sales s ON s.id = si.sale_id
  JOIN public.product_variations pv ON pv.id = si.product_variation_id
  JOIN public.products p ON p.id = pv.product_id
  JOIN public.categories cat ON cat.id = p.category_id
  WHERE s.status NOT IN ('cancelled','returned')
  GROUP BY cat.id
), atual AS (
  SELECT cat.id, SUM(st.quantity) AS pecas_estoque, SUM(st.quantity * st.avg_cost) AS capital
  FROM public.stock st
  JOIN public.product_variations pv ON pv.id = st.product_variation_id
  JOIN public.products p ON p.id = pv.product_id
  JOIN public.categories cat ON cat.id = p.category_id
  GROUP BY cat.id
)
SELECT cat.name AS categoria,
       COALESCE(c.pecas_compradas,0) AS compradas,
       COALESCE(v.pecas_vendidas,0)  AS vendidas,
       COALESCE(a.pecas_estoque,0)   AS em_estoque,
       COALESCE(c.pecas_compradas,0) - COALESCE(v.pecas_vendidas,0) - COALESCE(a.pecas_estoque,0) AS sem_explicacao,
       ROUND(COALESCE(c.custo_comprado,0),2) AS custo_comprado,
       ROUND(COALESCE(a.capital,0),2)        AS capital_estoque
FROM public.categories cat
LEFT JOIN comprado c ON c.id = cat.id
LEFT JOIN vendido  v ON v.id = cat.id
LEFT JOIN atual    a ON a.id = cat.id
WHERE COALESCE(c.pecas_compradas,0) + COALESCE(v.pecas_vendidas,0) + COALESCE(a.pecas_estoque,0) > 0
ORDER BY custo_comprado DESC;

-- ===== R07 | Campeões de venda SEM estoque (ruptura = venda perdida) ==========
WITH v AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
)
SELECT p.name, pv.sku_variation, v.vendido_90d, COALESCE(st.quantity,0) AS estoque_atual
FROM v
JOIN public.product_variations pv ON pv.id = v.product_variation_id
JOIN public.products p ON p.id = pv.product_id
LEFT JOIN public.stock st ON st.product_variation_id = v.product_variation_id
WHERE v.vendido_90d >= 15 AND COALESCE(st.quantity,0) <= 3
ORDER BY v.vendido_90d DESC
LIMIT 30;

-- ===== R08 | Clientes identificados: novos por mês (efeito do marketing) =====
WITH prim AS (
  SELECT customer_id, DATE_TRUNC('month', MIN(sale_date))::date AS mes_primeira
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  GROUP BY customer_id
)
SELECT mes_primeira AS mes, COUNT(*) AS clientes_novos_identificados
FROM prim GROUP BY 1 ORDER BY 1;
