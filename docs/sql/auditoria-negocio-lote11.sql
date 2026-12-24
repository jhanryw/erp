-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 11 (somente leitura)
-- Pergunta: o pico de 9 a 19/11 veio de desconto (ex.: promoção de pijamas
-- divulgada no Instagram) ou de demanda "cheia"?
-- Nenhuma consulta devolve dados pessoais.
-- =============================================================================

-- ===== Z01 | Dia a dia (15/10 a hoje): desconto, vendas com desconto, pijamas =
WITH pij AS (
  SELECT si.sale_id,
         SUM(si.quantity) FILTER (WHERE cat.name IN ('Camisola','Pijama Americano','Pijama Rendado','Pijama')) AS pecas_pijama
  FROM public.sale_items si
  JOIN public.product_variations pv ON pv.id = si.product_variation_id
  JOIN public.products p            ON p.id = pv.product_id
  LEFT JOIN public.categories cat   ON cat.id = p.category_id
  GROUP BY si.sale_id
)
SELECT s.sale_date::date AS dia,
       EXTRACT(DOW FROM s.sale_date)::int AS dia_semana_0dom,
       COUNT(*)                                                          AS vendas,
       ROUND(SUM(s.total), 0)                                            AS faturamento,
       ROUND(100.0 * SUM(s.discount_amount) / NULLIF(SUM(s.subtotal),0), 1) AS desconto_pct,
       COUNT(*) FILTER (WHERE s.discount_amount > 0)                     AS vendas_com_desconto,
       COUNT(*) FILTER (WHERE s.discount_amount > 0.15 * s.subtotal)     AS vendas_desc_acima_15pct,
       COALESCE(SUM(pj.pecas_pijama), 0)                                 AS pecas_pijama_camisola
FROM public.sales s
LEFT JOIN pij pj ON pj.sale_id = s.id
WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= DATE '2026-10-15'
GROUP BY 1,2 ORDER BY 1;

-- ===== Z02 | Comparação de períodos: ritmo, desconto e LUCRO BRUTO por dia ====
WITH cmv AS (
  SELECT sale_id, SUM(COALESCE(unit_cost,0) * quantity) AS cmv, SUM(quantity) AS pecas
  FROM public.sale_items GROUP BY sale_id
), pij AS (
  SELECT si.sale_id,
         SUM(si.quantity) FILTER (WHERE cat.name IN ('Camisola','Pijama Americano','Pijama Rendado','Pijama')) AS pecas_pijama
  FROM public.sale_items si
  JOIN public.product_variations pv ON pv.id = si.product_variation_id
  JOIN public.products p            ON p.id = pv.product_id
  LEFT JOIN public.categories cat   ON cat.id = p.category_id
  GROUP BY si.sale_id
)
SELECT CASE
         WHEN s.sale_date::date BETWEEN '2026-10-15' AND '2026-10-31' THEN '1) 15-31/out'
         WHEN s.sale_date::date BETWEEN '2026-11-01' AND '2026-11-08' THEN '2) 01-08/nov'
         WHEN s.sale_date::date BETWEEN '2026-11-09' AND '2026-11-19' THEN '3) 09-19/nov'
         WHEN s.sale_date::date BETWEEN '2026-11-20' AND '2026-11-30' THEN '4) 20-30/nov'
         ELSE '5) dezembro'
       END AS periodo,
       COUNT(DISTINCT s.sale_date::date)                                   AS dias_com_venda,
       COUNT(*)                                                            AS vendas,
       ROUND(COUNT(*)::numeric / COUNT(DISTINCT s.sale_date::date), 1)     AS vendas_por_dia,
       ROUND(SUM(s.total) / COUNT(DISTINCT s.sale_date::date), 0)          AS faturamento_por_dia,
       ROUND(100.0 * SUM(s.discount_amount) / NULLIF(SUM(s.subtotal),0), 1) AS desconto_pct,
       ROUND(AVG(s.total), 2)                                              AS ticket,
       ROUND(SUM(c.pecas)::numeric / COUNT(*), 2)                          AS pecas_por_venda,
       COALESCE(SUM(pj.pecas_pijama), 0)                                   AS pecas_pijama_camisola,
       ROUND(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0) - COALESCE(c.cmv,0))
             / COUNT(DISTINCT s.sale_date::date), 0)                       AS lucro_bruto_por_dia
FROM public.sales s
LEFT JOIN cmv c ON c.sale_id = s.id
LEFT JOIN pij pj ON pj.sale_id = s.id
WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date::date >= DATE '2026-10-15'
GROUP BY 1 ORDER BY 1;

-- ===== Z03 | Pijamas e camisolas: preço de tabela × preço praticado ==========
SELECT p.name,
       SUM(si.quantity) FILTER (WHERE s.sale_date::date BETWEEN '2026-10-01' AND '2026-10-31') AS pecas_out,
       SUM(si.quantity) FILTER (WHERE s.sale_date::date BETWEEN '2026-11-09' AND '2026-11-19') AS pecas_9_19_nov,
       SUM(si.quantity) FILTER (WHERE s.sale_date::date >= '2026-11-20')                       AS pecas_20nov_em_diante,
       ROUND(AVG(COALESCE(pv.price_override, p.base_price)), 2)                                AS preco_tabela,
       ROUND(SUM(si.total_price) / NULLIF(SUM(si.quantity),0), 2)                              AS preco_praticado,
       ROUND(100.0 * (1 - (SUM(si.total_price) / NULLIF(SUM(si.quantity),0))
             / NULLIF(AVG(COALESCE(pv.price_override, p.base_price)),0)), 1)                   AS desconto_medio_pct
FROM public.sale_items si
JOIN public.sales s               ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
LEFT JOIN public.categories cat   ON cat.id = p.category_id
WHERE s.status NOT IN ('cancelled','returned')
  AND s.sale_date::date >= DATE '2026-10-01'
  AND cat.name IN ('Camisola','Pijama Americano','Pijama Rendado','Pijama')
GROUP BY p.id, p.name
ORDER BY SUM(si.quantity) DESC
LIMIT 25;
