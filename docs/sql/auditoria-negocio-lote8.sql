-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 8 (somente leitura)
-- Pergunta: o movimento CAIU de verdade, ou só mudou de composição?
-- =============================================================================

-- ===== W01 | Vendas e faturamento por DIA aberto (normaliza dias do mês) =====
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       COUNT(DISTINCT sale_date::date)                                  AS dias_com_venda,
       COUNT(*)                                                         AS vendas,
       ROUND(COUNT(*)::numeric / COUNT(DISTINCT sale_date::date), 1)    AS vendas_por_dia,
       ROUND(SUM(total) / COUNT(DISTINCT sale_date::date), 0)           AS faturamento_por_dia
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== W02 | Início de mês (dias 1–2 e 1–7) mês a mês — efeito pagamento =====
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       COUNT(*) FILTER (WHERE EXTRACT(DAY FROM sale_date) <= 2) AS vendas_dias_1_2,
       COUNT(*) FILTER (WHERE EXTRACT(DAY FROM sale_date) <= 7) AS vendas_dias_1_7,
       ROUND(SUM(total) FILTER (WHERE EXTRACT(DAY FROM sale_date) <= 7), 0) AS faturamento_dias_1_7
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== W03 | Série diária dos últimos 45 dias ================================
SELECT sale_date::date AS dia,
       EXTRACT(DOW FROM sale_date)::int AS dia_semana_0dom,
       COUNT(*) AS vendas, ROUND(SUM(total),0) AS faturamento
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
  AND sale_date >= NOW() - INTERVAL '45 days'
GROUP BY 1,2 ORDER BY 1;

-- ===== W04 | Peças vendidas por grupo de produto e mês =======================
SELECT DATE_TRUNC('month', s.sale_date)::date AS mes,
       SUM(si.quantity) FILTER (WHERE cat.name = 'Calcinha')                              AS calcinhas,
       SUM(si.quantity) FILTER (WHERE cat.name IN ('Conjunto'))                           AS conjuntos,
       SUM(si.quantity) FILTER (WHERE cat.name IN ('Camisola','Pijama Americano','Pijama Rendado','Pijama')) AS camisola_pijama,
       SUM(si.quantity) FILTER (WHERE cat.name = 'Shorts')                                AS shorts,
       SUM(si.quantity) FILTER (WHERE cat.name NOT IN ('Calcinha','Conjunto','Camisola','Pijama Americano','Pijama Rendado','Pijama','Shorts')) AS outros
FROM public.sale_items si
JOIN public.sales s               ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
LEFT JOIN public.categories cat   ON cat.id = p.category_id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== W05 | Clientes cadastrados: novos × recorrentes por mês ===============
WITH prim AS (
  SELECT customer_id, MIN(sale_date) AS primeira
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  GROUP BY 1
)
SELECT DATE_TRUNC('month', s.sale_date)::date AS mes,
       COUNT(DISTINCT s.customer_id) FILTER (WHERE DATE_TRUNC('month', p.primeira) =  DATE_TRUNC('month', s.sale_date)) AS novos,
       COUNT(DISTINCT s.customer_id) FILTER (WHERE DATE_TRUNC('month', p.primeira) <  DATE_TRUNC('month', s.sale_date)) AS recorrentes
FROM public.sales s JOIN prim p USING (customer_id)
WHERE s.status NOT IN ('cancelled','returned') AND s.customer_id <> 10
GROUP BY 1 ORDER BY 1;
