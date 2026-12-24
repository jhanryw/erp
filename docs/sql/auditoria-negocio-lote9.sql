-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 9 (somente leitura)
-- Base do plano de desova 2027: X01 explica a queda de calcinhas por venda;
-- X02 dimensiona o "pool de desova" por categoria e pisos de preço;
-- X03 é a lista completa (exportar em CSV) com sugestão de canal.
-- Usa stock_balances (fonte real do saldo).
-- =============================================================================

-- ===== X01 | Calcinhas por venda, % de vendas com calcinha, preço por mês ====
WITH base AS (
  SELECT s.id AS sale_id,
         DATE_TRUNC('month', s.sale_date)::date AS mes,
         SUM(si.quantity)    FILTER (WHERE cat.name = 'Calcinha') AS q_calc,
         SUM(si.total_price) FILTER (WHERE cat.name = 'Calcinha') AS v_calc
  FROM public.sales s
  JOIN public.sale_items si         ON si.sale_id = s.id
  JOIN public.product_variations pv ON pv.id = si.product_variation_id
  JOIN public.products p            ON p.id = pv.product_id
  LEFT JOIN public.categories cat   ON cat.id = p.category_id
  WHERE s.status NOT IN ('cancelled','returned')
  GROUP BY s.id, 2
)
SELECT mes,
       COUNT(*)                                                         AS vendas,
       COALESCE(SUM(q_calc),0)                                          AS calcinhas,
       ROUND(COALESCE(SUM(q_calc),0)::numeric / COUNT(*), 2)            AS calcinhas_por_venda,
       ROUND(100.0 * COUNT(*) FILTER (WHERE q_calc > 0) / COUNT(*), 1)  AS pct_vendas_com_calcinha,
       ROUND(SUM(v_calc) / NULLIF(SUM(q_calc),0), 2)                    AS preco_medio_calcinha
FROM base GROUP BY mes ORDER BY mes;

-- ===== X02 | Pool de desova por categoria: capital, preço de tabela, pisos ====
-- pool = sem venda em 90d OU cobertura > 6 meses.
-- piso_varejo = custo / 0,75 (25% de margem mínima); piso_atacado = custo x 1,40.
WITH v AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
), e AS (
  SELECT product_variation_id, SUM(quantity) AS qtd, MAX(avg_cost) AS custo
  FROM public.stock_balances GROUP BY 1
), pool AS (
  SELECT e.*, p.category_id,
         COALESCE(pv.price_override, p.base_price) AS preco,
         COALESCE(v.vendido_90d,0) AS vendido_90d
  FROM e
  JOIN public.product_variations pv ON pv.id = e.product_variation_id
  JOIN public.products p ON p.id = pv.product_id
  LEFT JOIN v ON v.product_variation_id = e.product_variation_id
  WHERE e.qtd > 0
    AND (COALESCE(v.vendido_90d,0) = 0 OR e.qtd / (v.vendido_90d / 3.0) > 6)
)
SELECT COALESCE(cat.name,'(sem categoria)')       AS categoria,
       SUM(qtd)                                    AS pecas,
       ROUND(SUM(qtd * custo), 2)                  AS capital_a_custo,
       ROUND(SUM(qtd * preco), 2)                  AS valor_a_preco_de_tabela,
       ROUND(SUM(qtd * custo) / 0.75, 2)           AS piso_varejo,
       ROUND(SUM(qtd * custo) * 1.40, 2)           AS piso_atacado
FROM pool LEFT JOIN public.categories cat ON cat.id = pool.category_id
GROUP BY 1 ORDER BY capital_a_custo DESC;

-- ===== X03 | Lista completa do pool, com canal sugerido (exportar CSV) =======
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
SELECT cat.name AS categoria, p.name, pv.sku_variation,
       e.qtd AS pecas,
       ROUND(e.custo,2) AS custo_un,
       ROUND(COALESCE(pv.price_override, p.base_price),2) AS preco_tabela,
       ROUND(e.custo / 0.75, 2) AS piso_varejo_un,
       ROUND(e.custo * 1.40, 2) AS piso_atacado_un,
       COALESCE(v.vendido_90d,0) AS vendido_90d,
       v.ultima_venda,
       CASE
         WHEN cat.name IN ('Calcinha','Sem Costura','Rendada','Básica') THEN 'kit loja + atacado'
         WHEN cat.name IN ('Shorts') THEN 'kit loja + atacado + marketplace'
         WHEN cat.name IN ('Conjunto','Renda','Camisola','Pijama Americano','Pijama Rendado','Pijama','Robe','Body') THEN 'campanha de data (loja/CRM)'
         WHEN cat.name IN ('Sutiã com Bojo','Sutiã sem Bojo','Modeladora','Amamentação','Gestante') THEN 'loja + CRM'
         ELSE 'brinde / mesa de queima'
       END AS canal_sugerido
FROM e
JOIN public.product_variations pv ON pv.id = e.product_variation_id
JOIN public.products p ON p.id = pv.product_id
LEFT JOIN public.categories cat ON cat.id = p.category_id
LEFT JOIN v ON v.product_variation_id = e.product_variation_id
WHERE e.qtd > 0
  AND (COALESCE(v.vendido_90d,0) = 0 OR e.qtd / (v.vendido_90d / 3.0) > 6)
ORDER BY (e.qtd * e.custo) DESC;
