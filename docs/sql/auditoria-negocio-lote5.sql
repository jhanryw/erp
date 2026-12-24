-- =============================================================================
-- AUDITORIA DE NEGÓCIO — SANTTORINI — LOTE 5 (somente leitura)
-- Foco: (1) o razão de estoque diz 4.289 peças e a tabela stock diz 1.620 —
-- qual está certo e onde está a diferença; (2) localizar o lançamento de
-- marketing duplicado SEM apagar nada; (3) retorno por origem de cliente.
-- T03 pode trazer colunas livres (notas): confira antes de colar.
-- =============================================================================

-- ===== T01 | Diferença razão × tabela stock, por categoria (valor a custo) ===
WITH m AS (
  SELECT product_variation_id, SUM(quantity) AS ledger
  FROM public.stock_movements GROUP BY 1
), d AS (
  SELECT p.category_id,
         COALESCE(m.ledger,0) - COALESCE(st.quantity,0)            AS dif,
         COALESCE(NULLIF(pv.cost_override,0), p.base_cost, 0)      AS custo
  FROM public.product_variations pv
  JOIN public.products p      ON p.id = pv.product_id
  LEFT JOIN m                 ON m.product_variation_id = pv.id
  LEFT JOIN public.stock st   ON st.product_variation_id = pv.id
)
SELECT COALESCE(cat.name,'(sem categoria)') AS categoria,
       COUNT(*) FILTER (WHERE dif <> 0)     AS variacoes_com_diferenca,
       SUM(dif)                             AS pecas_diferenca,
       ROUND(SUM(dif * custo), 2)           AS valor_a_custo
FROM d LEFT JOIN public.categories cat ON cat.id = d.category_id
GROUP BY 1
HAVING SUM(dif) <> 0
ORDER BY ABS(SUM(dif * custo)) DESC;

-- ===== T02 | As 40 maiores diferenças, variação a variação ===================
WITH m AS (
  SELECT product_variation_id, SUM(quantity) AS ledger
  FROM public.stock_movements GROUP BY 1
)
SELECT p.name, pv.sku_variation,
       COALESCE(m.ledger,0)                         AS pelo_razao,
       COALESCE(st.quantity,0)                      AS na_tabela_stock,
       COALESCE(m.ledger,0) - COALESCE(st.quantity,0) AS diferenca,
       st.last_updated::date                        AS stock_atualizado_em
FROM public.product_variations pv
JOIN public.products p      ON p.id = pv.product_id
LEFT JOIN m                 ON m.product_variation_id = pv.id
LEFT JOIN public.stock st   ON st.product_variation_id = pv.id
WHERE COALESCE(m.ledger,0) <> COALESCE(st.quantity,0)
ORDER BY ABS(COALESCE(m.ledger,0) - COALESCE(st.quantity,0)) DESC
LIMIT 40;

-- ===== T03 | Os 15 maiores ajustes manuais de estoque (type = 'adjust') ======
SELECT to_jsonb(sm) AS movimento
FROM public.stock_movements sm
WHERE sm.type = 'adjust'
ORDER BY ABS(sm.quantity) DESC
LIMIT 15;

-- ===== T04 | Ajustes por mês (322 ajustes, −915 peças líquidas) ==============
SELECT DATE_TRUNC('month', created_at)::date AS mes,
       COUNT(*)                         AS ajustes,
       SUM(quantity)                    AS pecas_liquidas,
       SUM(quantity) FILTER (WHERE quantity < 0) AS baixas,
       SUM(quantity) FILTER (WHERE quantity > 0) AS entradas
FROM public.stock_movements
WHERE type = 'adjust'
GROUP BY 1 ORDER BY 1;

-- ===== T05 | Lançamentos de marketing SEM vínculo em marketing_costs =========
-- É aqui que aparecem o "Tráfego Pago 08/26" (R$ 3.950,65) e os outros dois.
-- Mostra os ids: o cancelamento deve ser feito pela tela do ERP, não por SQL.
SELECT id, reference_date, category, ROUND(amount,2) AS valor, description,
       payment_status, marketing_cost_id, cash_movement_id
FROM public.finance_entries
WHERE category = 'marketing' AND type = 'expense' AND marketing_cost_id IS NULL
ORDER BY reference_date;

-- ===== T06 | Vendas por origem e mês (acompanhar o tráfego pago) =============
SELECT DATE_TRUNC('month', sale_date)::date AS mes,
       COUNT(*) FILTER (WHERE sale_origin = 'paid_traffic') AS paid_traffic,
       COUNT(*) FILTER (WHERE sale_origin = 'referral')     AS indicacao,
       COUNT(*) FILTER (WHERE sale_origin = 'instagram')    AS instagram,
       COUNT(*) FILTER (WHERE sale_origin = 'store')        AS loja,
       COUNT(*) FILTER (WHERE sale_origin IS NULL)          AS sem_origem
FROM public.sales
WHERE status NOT IN ('cancelled','returned')
GROUP BY 1 ORDER BY 1;

-- ===== T07 | Recompra e gasto por ORIGEM da 1ª compra (sem cliente avulso) ===
WITH f AS (
  SELECT DISTINCT ON (customer_id) customer_id, sale_origin
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  ORDER BY customer_id, sale_date, id
), c AS (
  SELECT customer_id, COUNT(*) AS compras, SUM(total) AS gasto
  FROM public.sales
  WHERE status NOT IN ('cancelled','returned') AND customer_id <> 10
  GROUP BY customer_id
)
SELECT COALESCE(f.sale_origin::text,'(nulo)') AS origem_primeira_compra,
       COUNT(*)                                AS clientes,
       ROUND(100.0 * COUNT(*) FILTER (WHERE c.compras >= 2) / COUNT(*), 1) AS recompra_pct,
       ROUND(AVG(c.gasto), 2)                  AS gasto_medio
FROM f JOIN c USING (customer_id)
GROUP BY 1 ORDER BY clientes DESC;
