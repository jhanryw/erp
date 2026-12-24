-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 12 (somente leitura)
-- Foco: separar o efeito do Instagram do efeito da promoção de pijamas
-- (13 a 19/11) e ver se a promoção trouxe cliente novo e recompra.
-- Nenhuma consulta devolve dados pessoais.
-- =============================================================================

-- ===== AA01 | Origem × período: vendas, desconto e ticket =====================
SELECT CASE
         WHEN s.sale_date::date BETWEEN '2026-10-15' AND '2026-11-08' THEN '1) 15/out-08/nov'
         WHEN s.sale_date::date BETWEEN '2026-11-09' AND '2026-11-12' THEN '2) 09-12/nov'
         WHEN s.sale_date::date BETWEEN '2026-11-13' AND '2026-11-19' THEN '3) 13-19/nov (promo pijama)'
         WHEN s.sale_date::date BETWEEN '2026-11-20' AND '2026-11-30' THEN '4) 20-30/nov'
         ELSE '5) dezembro'
       END AS periodo,
       COALESCE(s.sale_origin::text, '(nulo)') AS origem,
       COUNT(*)                                                              AS vendas,
       ROUND(100.0 * SUM(s.discount_amount) / NULLIF(SUM(s.subtotal),0), 1) AS desconto_pct,
       ROUND(AVG(s.total), 2)                                                AS ticket
FROM public.sales s
WHERE s.status NOT IN ('cancelled','returned') AND s.sale_date::date >= DATE '2026-10-15'
GROUP BY 1, 2
ORDER BY 1, vendas DESC;

-- ===== AA02 | A promoção trouxe cliente novo? Eles voltaram? ================
WITH prim AS (
  SELECT customer_id, MIN(sale_date)::date AS primeira
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  GROUP BY 1
), promo AS (
  SELECT DISTINCT customer_id
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
    AND sale_date::date BETWEEN '2026-11-13' AND '2026-11-19'
), depois AS (
  SELECT DISTINCT customer_id
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
    AND sale_date::date >= '2026-11-20'
)
SELECT (SELECT COUNT(*) FROM promo)                                            AS clientes_cadastrados_na_promo,
       (SELECT COUNT(*) FROM promo p JOIN prim r USING (customer_id)
         WHERE r.primeira BETWEEN '2026-11-13' AND '2026-11-19')               AS eram_clientes_novos,
       (SELECT COUNT(*) FROM promo p JOIN depois d USING (customer_id))        AS voltaram_depois_de_20_nov;

-- ===== AA03 | Quanto de desconto foi dado por semana em novembro (R$) ========
SELECT DATE_TRUNC('week', sale_date)::date AS semana,
       ROUND(SUM(subtotal), 0)                    AS receita_bruta,
       ROUND(SUM(discount_amount), 0)             AS desconto_dado,
       ROUND(100.0 * SUM(discount_amount) / NULLIF(SUM(subtotal),0), 1) AS desconto_pct
FROM public.sales
WHERE status NOT IN ('cancelled','returned') AND sale_date >= DATE '2026-10-26'
GROUP BY 1 ORDER BY 1;
