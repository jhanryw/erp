-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 1 (somente leitura)
-- Rode UMA consulta por vez no SQL Editor do Supabase e cole o resultado.
-- Nenhuma consulta altera dados nem devolve nome/CPF/telefone de cliente.
--
-- Convenções:
--   * "venda válida" = status NOT IN ('cancelled','returned')
--   * Receita líquida = subtotal - discount_amount - cashback_used (mesma da vw_dre_mensal)
--   * CMV = SUM(sale_items.unit_cost * quantity)
--   * Cancelamentos PARCIAIS (sale_adjustments) NÃO estão descontados aqui
--     (migration ainda não aplicada) — o efeito será pequeno, mas existe.
-- =============================================================================


-- ===== N01 | Visão geral: vendas por status (ordem: rode primeiro) ===========
SELECT status,
       COUNT(*)                        AS vendas,
       ROUND(SUM(total), 2)            AS total_faturado,
       MIN(sale_date)::date            AS primeira,
       MAX(sale_date)::date            AS ultima
FROM public.sales
GROUP BY status
ORDER BY vendas DESC;


-- ===== N02 | Evolução mensal: receita, CMV, margem, ticket, clientes =========
WITH cmv AS (
  SELECT sale_id, SUM(COALESCE(unit_cost,0) * COALESCE(quantity,0)) AS cmv
  FROM public.sale_items GROUP BY sale_id
)
SELECT DATE_TRUNC('month', s.sale_date)::date                              AS mes,
       COUNT(*)                                                            AS vendas,
       COUNT(DISTINCT s.customer_id)                                       AS clientes_unicos,
       ROUND(SUM(s.subtotal), 2)                                           AS receita_bruta,
       ROUND(SUM(s.discount_amount + COALESCE(s.cashback_used,0)), 2)      AS descontos,
       ROUND(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0)), 2) AS receita_liquida,
       ROUND(SUM(COALESCE(c.cmv,0)), 2)                                    AS cmv,
       ROUND(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0) - COALESCE(c.cmv,0)), 2) AS lucro_bruto,
       ROUND(100.0 * SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0) - COALESCE(c.cmv,0))
             / NULLIF(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0)),0), 1) AS margem_bruta_pct,
       ROUND(AVG(s.total), 2)                                              AS ticket_medio
FROM public.sales s
LEFT JOIN cmv c ON c.sale_id = s.id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1
ORDER BY 1;


-- ===== N03 | Despesas por mês e categoria (finance_entries, competência) =====
-- Mostra para onde vai o dinheiro. 'scheduled' = ainda não pago.
SELECT DATE_TRUNC('month', reference_date)::date AS mes,
       category,
       type,
       ROUND(SUM(amount), 2) AS valor,
       COUNT(*)              AS lancamentos
FROM public.finance_entries
WHERE type = 'expense'
GROUP BY 1, 2, 3
ORDER BY 1, valor DESC;


-- ===== N04 | Despesas totais por categoria (todo o período) ==================
SELECT category,
       ROUND(SUM(CASE WHEN type='expense' THEN amount ELSE 0 END), 2) AS despesa,
       ROUND(SUM(CASE WHEN type='income'  THEN amount ELSE 0 END), 2) AS entrada,
       COUNT(*) AS lancamentos,
       MIN(reference_date) AS desde,
       MAX(reference_date) AS ate
FROM public.finance_entries
GROUP BY category
ORDER BY despesa DESC;


-- ===== N05 | Varejo × Atacado × Canal: receita, margem, ticket ===============
WITH cmv AS (
  SELECT sale_id, SUM(COALESCE(unit_cost,0) * COALESCE(quantity,0)) AS cmv
  FROM public.sale_items GROUP BY sale_id
)
SELECT COALESCE(s.sale_type,'(nulo)')     AS tipo,
       COALESCE(s.sales_channel,'(nulo)') AS canal,
       COUNT(*)                           AS vendas,
       ROUND(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0)), 2) AS receita_liquida,
       ROUND(100.0 * SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0) - COALESCE(c.cmv,0))
             / NULLIF(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0)),0), 1) AS margem_bruta_pct,
       ROUND(AVG(s.total), 2)             AS ticket_medio,
       ROUND(100.0 * SUM(s.discount_amount) / NULLIF(SUM(s.subtotal),0), 1) AS desconto_pct
FROM public.sales s
LEFT JOIN cmv c ON c.sale_id = s.id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1, 2
ORDER BY receita_liquida DESC;


-- ===== N06 | Forma de pagamento =============================================
SELECT s.payment_method,
       COUNT(*)                 AS vendas,
       ROUND(SUM(s.total), 2)   AS total,
       ROUND(AVG(s.total), 2)   AS ticket_medio
FROM public.sales s
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1
ORDER BY total DESC;


-- ===== N07 | Categoria de produto: receita, qtd, margem =====================
SELECT COALESCE(cat.name,'(sem categoria)') AS categoria,
       SUM(si.quantity)                      AS pecas,
       ROUND(SUM(si.total_price), 2)         AS receita,
       ROUND(SUM(si.unit_cost * si.quantity), 2) AS cmv,
       ROUND(100.0 * (SUM(si.total_price) - SUM(si.unit_cost * si.quantity))
             / NULLIF(SUM(si.total_price),0), 1) AS margem_pct,
       ROUND(SUM(si.total_price) / NULLIF(SUM(si.quantity),0), 2) AS preco_medio_peca
FROM public.sale_items si
JOIN public.sales s              ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
LEFT JOIN public.categories cat   ON cat.id = p.category_id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1
ORDER BY receita DESC;


-- ===== N08 | Top 30 produtos por LUCRO bruto ================================
SELECT p.sku, p.name,
       SUM(si.quantity)                          AS pecas,
       ROUND(SUM(si.total_price), 2)             AS receita,
       ROUND(SUM(si.total_price - si.unit_cost * si.quantity), 2) AS lucro_bruto,
       ROUND(100.0 * SUM(si.total_price - si.unit_cost * si.quantity)
             / NULLIF(SUM(si.total_price),0), 1) AS margem_pct
FROM public.sale_items si
JOIN public.sales s               ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY p.id, p.sku, p.name
ORDER BY lucro_bruto DESC
LIMIT 30;


-- ===== N09 | Produtos que vendem mas dão pouco/nenhum lucro (margem < 30%) ===
SELECT p.sku, p.name,
       SUM(si.quantity)                          AS pecas,
       ROUND(SUM(si.total_price), 2)             AS receita,
       ROUND(SUM(si.total_price - si.unit_cost * si.quantity), 2) AS lucro_bruto,
       ROUND(100.0 * SUM(si.total_price - si.unit_cost * si.quantity)
             / NULLIF(SUM(si.total_price),0), 1) AS margem_pct
FROM public.sale_items si
JOIN public.sales s               ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p            ON p.id = pv.product_id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY p.id, p.sku, p.name
HAVING SUM(si.total_price) > 0
   AND 100.0 * SUM(si.total_price - si.unit_cost * si.quantity) / SUM(si.total_price) < 30
ORDER BY receita DESC
LIMIT 40;


-- ===== N10 | Descontos por mês (quanto da margem é entregue em desconto) =====
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       ROUND(SUM(subtotal), 2)               AS receita_bruta,
       ROUND(SUM(discount_amount), 2)        AS desconto,
       ROUND(SUM(COALESCE(cashback_used,0)), 2) AS cashback_usado,
       ROUND(100.0 * SUM(discount_amount) / NULLIF(SUM(subtotal),0), 1) AS desconto_pct,
       COUNT(*) FILTER (WHERE discount_amount > 0) AS vendas_com_desconto,
       COUNT(*)                                    AS vendas
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1
ORDER BY 1;


-- ===== N11 | Recorrência de clientes (quantas compras cada um fez) ===========
WITH por_cliente AS (
  SELECT customer_id, COUNT(*) AS compras, SUM(total) AS gasto
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned')
  GROUP BY customer_id
)
SELECT CASE WHEN compras >= 5 THEN '5+' ELSE compras::text END AS compras,
       COUNT(*)                      AS clientes,
       ROUND(SUM(gasto), 2)          AS receita,
       ROUND(100.0 * SUM(gasto) / SUM(SUM(gasto)) OVER (), 1) AS pct_receita
FROM por_cliente
GROUP BY 1
ORDER BY 1;


-- ===== N12 | Concentração: top 10 clientes (sem identificar: só id) ==========
SELECT customer_id,
       COUNT(*)                  AS compras,
       ROUND(SUM(total), 2)      AS gasto,
       MIN(sale_date)::date      AS primeira,
       MAX(sale_date)::date      AS ultima
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY customer_id
ORDER BY gasto DESC
LIMIT 10;


-- ===== N13 | Cancelamentos e devoluções por mês ==============================
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       COUNT(*) FILTER (WHERE status='cancelled') AS canceladas,
       COUNT(*) FILTER (WHERE status='returned')  AS devolvidas,
       COUNT(*)                                   AS total_vendas,
       ROUND(100.0 * COUNT(*) FILTER (WHERE status IN ('cancelled','returned')) / COUNT(*), 1) AS pct_perdido,
       ROUND(SUM(total) FILTER (WHERE status IN ('cancelled','returned')), 2) AS valor_perdido
FROM public.sales
GROUP BY 1
ORDER BY 1;


-- ===== N14 | Estoque: capital parado e cobertura ============================
-- Valor a custo médio, peças, e o que NÃO vendeu nos últimos 90 dias.
WITH vendas90 AS (
  SELECT si.product_variation_id, SUM(si.quantity) AS vendido_90d
  FROM public.sale_items si
  JOIN public.sales s ON s.id = si.sale_id
  WHERE s.status NOT IN ('cancelled','returned')
    AND s.sale_date >= NOW() - INTERVAL '90 days'
  GROUP BY 1
)
SELECT CASE WHEN COALESCE(v.vendido_90d,0) = 0 THEN 'sem venda em 90d'
            WHEN st.quantity / NULLIF(v.vendido_90d / 3.0,0) > 6 THEN 'cobertura > 6 meses'
            WHEN st.quantity / NULLIF(v.vendido_90d / 3.0,0) > 3 THEN 'cobertura 3-6 meses'
            ELSE 'cobertura <= 3 meses' END AS situacao,
       COUNT(*)                                       AS variacoes,
       SUM(st.quantity)                               AS pecas,
       ROUND(SUM(st.quantity * st.avg_cost), 2)       AS capital_a_custo
FROM public.stock st
LEFT JOIN vendas90 v ON v.product_variation_id = st.product_variation_id
WHERE st.quantity > 0
GROUP BY 1
ORDER BY capital_a_custo DESC;


-- ===== N15 | Frete: cobrado do cliente × custo real ==========================
SELECT DATE_TRUNC('month', s.sale_date)::date AS mes,
       ROUND(SUM(s.shipping_charged), 2)      AS frete_cobrado,
       (SELECT ROUND(SUM(fe.amount),2) FROM public.finance_entries fe
         WHERE fe.category='freight_cost' AND fe.type='expense'
           AND DATE_TRUNC('month', fe.reference_date) = DATE_TRUNC('month', s.sale_date)) AS frete_custo_lancado
FROM public.sales s
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY 1
ORDER BY 1;


-- ===== N16 | Vendedores (por id; ticket e margem) ============================
WITH cmv AS (
  SELECT sale_id, SUM(COALESCE(unit_cost,0) * COALESCE(quantity,0)) AS cmv
  FROM public.sale_items GROUP BY sale_id
)
SELECT s.seller_id,
       COUNT(*)                     AS vendas,
       ROUND(SUM(s.total), 2)       AS total,
       ROUND(AVG(s.total), 2)       AS ticket_medio,
       ROUND(100.0 * SUM(s.discount_amount) / NULLIF(SUM(s.subtotal),0), 1) AS desconto_pct,
       ROUND(100.0 * SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0) - COALESCE(c.cmv,0))
             / NULLIF(SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used,0)),0), 1) AS margem_pct
FROM public.sales s
LEFT JOIN cmv c ON c.sale_id = s.id
WHERE s.status NOT IN ('cancelled','returned')
GROUP BY s.seller_id
ORDER BY total DESC;


-- ===== N17 | Qualidade dos dados (afeta a confiança de todo o resto) =========
SELECT 'itens com custo zero ou nulo'  AS checagem, COUNT(*)::bigint AS qtd
FROM public.sale_items WHERE COALESCE(unit_cost,0) = 0
UNION ALL
SELECT 'vendas válidas sem itens', COUNT(*)
FROM public.sales s
WHERE s.status NOT IN ('cancelled','returned')
  AND NOT EXISTS (SELECT 1 FROM public.sale_items si WHERE si.sale_id = s.id)
UNION ALL
SELECT 'itens vendidos abaixo do custo', COUNT(*)
FROM public.sale_items WHERE unit_price < unit_cost AND unit_cost > 0
UNION ALL
SELECT 'vendas sem canal (sales_channel nulo)', COUNT(*)
FROM public.sales WHERE sales_channel IS NULL;
