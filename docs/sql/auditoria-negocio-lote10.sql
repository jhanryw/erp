-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 10 (somente leitura)
-- Foco: entender as vendas que saem pelo Direct do Instagram.
-- Atenção: depende de a equipe marcar a origem da venda ("instagram") de forma
-- consistente. Nenhuma consulta devolve dados pessoais.
-- =============================================================================

-- ===== Y01 | Série diária por origem desde 15/10 (para ver a data da virada) ==
SELECT sale_date::date AS dia,
       EXTRACT(DOW FROM sale_date)::int AS dia_semana_0dom,
       COUNT(*)                                          AS vendas_total,
       COUNT(*) FILTER (WHERE sale_origin = 'instagram')    AS instagram,
       COUNT(*) FILTER (WHERE sale_origin = 'paid_traffic') AS tráfego_pago,
       COUNT(*) FILTER (WHERE sale_origin = 'store')        AS loja
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
  AND sale_date >= DATE '2026-10-15'
GROUP BY 1,2 ORDER BY 1;

-- ===== Y02 | Perfil das vendas por origem (nov+dez): ticket, cadastro, frete =
WITH prim AS (
  SELECT customer_id, MIN(sale_date)::date AS primeira
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  GROUP BY 1
)
SELECT COALESCE(s.sale_origin::text,'(nulo)') AS origem,
       COUNT(*)                                                             AS vendas,
       ROUND(AVG(s.total),2)                                                AS ticket,
       ROUND(100.0 * COUNT(*) FILTER (WHERE s.customer_id <> 10) / COUNT(*), 1) AS pct_cadastradas,
       ROUND(100.0 * COUNT(*) FILTER (WHERE s.customer_id <> 10 AND p.primeira = s.sale_date::date)
             / NULLIF(COUNT(*) FILTER (WHERE s.customer_id <> 10), 0), 1)    AS pct_cliente_novo,
       COUNT(*) FILTER (WHERE s.shipping_charged > 0)                       AS vendas_com_frete,
       ROUND(100.0 * COUNT(*) FILTER (WHERE s.payment_method = 'pix') / COUNT(*), 1) AS pct_pix
FROM public.sales s
LEFT JOIN prim p ON p.customer_id = s.customer_id
WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= DATE '2026-11-01'
GROUP BY 1 ORDER BY vendas DESC;

-- ===== Y03 | O que cada origem compra (peças por categoria, nov+dez) =========
SELECT COALESCE(cat.name,'(sem categoria)') AS categoria,
       SUM(si.quantity) FILTER (WHERE s.sale_origin = 'instagram')    AS via_instagram,
       SUM(si.quantity) FILTER (WHERE s.sale_origin = 'paid_traffic') AS via_trafego_pago,
       SUM(si.quantity) FILTER (WHERE s.sale_origin = 'store')        AS via_loja
FROM public.sale_items si
JOIN public.sales s               ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
LEFT JOIN public.categories cat   ON cat.id = p.category_id
WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date >= DATE '2026-11-01'
GROUP BY 1
HAVING COALESCE(SUM(si.quantity) FILTER (WHERE s.sale_origin = 'instagram'),0) > 0
ORDER BY via_instagram DESC NULLS LAST;

-- ===== Y04 | Vendas por origem e semana (desde setembro) =====================
SELECT DATE_TRUNC('week', sale_date)::date AS semana,
       COUNT(*) FILTER (WHERE sale_origin = 'instagram')    AS instagram,
       COUNT(*) FILTER (WHERE sale_origin = 'paid_traffic') AS tráfego_pago,
       COUNT(*) FILTER (WHERE sale_origin = 'store')        AS loja,
       COUNT(*)                                             AS total
FROM public.sales
WHERE status NOT IN ('cancelled','returned') AND sale_date >= DATE '2026-09-01'
GROUP BY 1 ORDER BY 1;
