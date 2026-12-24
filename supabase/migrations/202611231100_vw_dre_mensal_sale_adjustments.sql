-- =============================================================================
-- 202611231100_vw_dre_mensal_sale_adjustments.sql
--
-- DRE: reconhece a reversão dos CANCELAMENTOS PARCIAIS (sale_adjustments).
--
-- *** NÃO APLICADA EM PRODUÇÃO. Depende de 202611231000. ***
--
-- Corpo IDÊNTICO ao vigente (202609261100, seção 9). Único acréscimo: as CTEs
-- ajustes_receita / ajustes_cmv / ajustes e a CTE `vendas` passa a subtrair os
-- ajustes de `vendas_base` (o antigo `vendas`). Mesmas colunas de saída.
--
--   - receita: revertida no mês do AJUSTE; o mês da venda original NÃO é
--     reescrito (mesma filosofia de vendas_reversao).
--   - cmv: revertido só quando a mercadoria volta ao saldo (cmv_reversed_at).
--
-- Sem nenhum ajuste cadastrado o resultado é idêntico ao da view anterior.
-- ROLLBACK: reaplicar a seção 9 de 202609261100_channel_orders_foundation.sql.
-- =============================================================================

DROP VIEW IF EXISTS public.vw_dre_mensal;

CREATE VIEW public.vw_dre_mensal AS
WITH cmv_por_venda AS (
  -- Agrega CMV por venda — evita fan-out no JOIN com sales (inalterado)
  SELECT
    sale_id,
    SUM(COALESCE(unit_cost, 0) * COALESCE(quantity, 0)) AS cmv
  FROM public.sale_items
  GROUP BY sale_id
),
vendas_original AS (
  -- Reconhecimento original: TODA venda, por mês de sale_date, sem filtro
  -- de status. Um mês, uma vez reportado, não é reescrito por um
  -- cancelamento/devolução posterior de uma venda daquele mês.
  SELECT
    DATE_TRUNC('month', s.sale_date)::DATE AS mes,
    s.company_id,
    SUM(s.subtotal)                                                    AS receita_bruta,
    SUM(s.discount_amount + COALESCE(s.cashback_used, 0))              AS descontos,
    SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used, 0)) AS receita_liquida,
    SUM(COALESCE(c.cmv, 0))                                            AS cmv
  FROM public.sales s
  LEFT JOIN cmv_por_venda c ON c.sale_id = s.id
  GROUP BY DATE_TRUNC('month', s.sale_date), s.company_id
),
vendas_reversao AS (
  -- Reversão: data determinada pelo status da venda, nunca por COALESCE
  -- entre os dois campos — evita usar a data errada se uma linha
  -- inconsistente tiver os dois timestamps preenchidos.
  SELECT
    DATE_TRUNC(
      'month',
      CASE
        WHEN s.status = 'cancelled' THEN s.cancelled_at
        WHEN s.status = 'returned'  THEN s.returned_at
      END
    )::DATE AS mes,
    s.company_id,
    SUM(s.subtotal)                                                    AS receita_bruta,
    SUM(s.discount_amount + COALESCE(s.cashback_used, 0))              AS descontos,
    SUM(s.subtotal - s.discount_amount - COALESCE(s.cashback_used, 0)) AS receita_liquida,
    SUM(COALESCE(c.cmv, 0))                                            AS cmv
  FROM public.sales s
  LEFT JOIN cmv_por_venda c ON c.sale_id = s.id
  WHERE (s.status = 'cancelled' AND s.cancelled_at IS NOT NULL)
     OR (s.status = 'returned'  AND s.returned_at  IS NOT NULL)
  GROUP BY 1, s.company_id
),
vendas_base AS (
  -- Líquido: original menos reversão, por mês/empresa. FULL OUTER JOIN
  -- garante que um mês só com reversão (sem venda nova) não desaparece.
  SELECT
    COALESCE(o.mes, r.mes)                 AS mes,
    COALESCE(o.company_id, r.company_id)   AS company_id,
    COALESCE(o.receita_bruta, 0)   - COALESCE(r.receita_bruta, 0)   AS receita_bruta,
    COALESCE(o.descontos, 0)       - COALESCE(r.descontos, 0)       AS descontos,
    COALESCE(o.receita_liquida, 0) - COALESCE(r.receita_liquida, 0) AS receita_liquida,
    COALESCE(o.cmv, 0)             - COALESCE(r.cmv, 0)             AS cmv
  FROM vendas_original o
  FULL OUTER JOIN vendas_reversao r ON r.mes = o.mes AND r.company_id = o.company_id
),
ajustes_receita AS (
  -- Cancelamento parcial (sale_adjustments): reverte receita no mês do
  -- AJUSTE (adjustment_date) — o mês original da venda não é reescrito.
  -- Mesma convenção da view: descontos incluem cashback restituído;
  -- acréscimo (surcharge) não entra na receita desta view.
  SELECT
    DATE_TRUNC('month', a.adjustment_date)::DATE AS mes,
    a.company_id,
    SUM(a.cancelled_gross)                                   AS receita_bruta,
    SUM(a.cancelled_discount + a.cashback_restored)          AS descontos,
    SUM(a.cancelled_gross - a.cancelled_discount - a.cashback_restored) AS receita_liquida
  FROM public.sale_adjustments a
  GROUP BY 1, a.company_id
),
ajustes_cmv AS (
  -- CMV só é revertido quando a mercadoria VOLTA ao saldo (cmv_reversed_at);
  -- item aguardando recebimento ou descartado não reverte CMV.
  SELECT
    DATE_TRUNC('month', i.cmv_reversed_at)::DATE AS mes,
    i.company_id,
    SUM(i.cmv_amount) AS cmv
  FROM public.sale_adjustment_items i
  WHERE i.cmv_reversed_at IS NOT NULL
  GROUP BY 1, i.company_id
),
ajustes AS (
  SELECT
    COALESCE(r.mes, c.mes)                 AS mes,
    COALESCE(r.company_id, c.company_id)   AS company_id,
    COALESCE(r.receita_bruta, 0)           AS receita_bruta,
    COALESCE(r.descontos, 0)               AS descontos,
    COALESCE(r.receita_liquida, 0)         AS receita_liquida,
    COALESCE(c.cmv, 0)                     AS cmv
  FROM ajustes_receita r
  FULL OUTER JOIN ajustes_cmv c ON c.mes = r.mes AND c.company_id = r.company_id
),
vendas AS (
  SELECT
    COALESCE(v.mes, a.mes)                 AS mes,
    COALESCE(v.company_id, a.company_id)   AS company_id,
    COALESCE(v.receita_bruta, 0)   - COALESCE(a.receita_bruta, 0)   AS receita_bruta,
    COALESCE(v.descontos, 0)       - COALESCE(a.descontos, 0)       AS descontos,
    COALESCE(v.receita_liquida, 0) - COALESCE(a.receita_liquida, 0) AS receita_liquida,
    COALESCE(v.cmv, 0)             - COALESCE(a.cmv, 0)             AS cmv
  FROM vendas_base v
  FULL OUTER JOIN ajustes a ON a.mes = v.mes AND a.company_id = v.company_id
),
lancamentos AS (
  -- Despesas operacionais e saída de caixa para estoque, por mês/empresa.
  -- outras_despesas exclui as 15 finance_entries automáticas de
  -- cancelamento/devolução sem evidência de reembolso (ver migration
  -- 20260724) — todas as outras categorias permanecem exatamente iguais.
  SELECT
    DATE_TRUNC('month', reference_date)::DATE AS mes,
    company_id,
    SUM(CASE WHEN category = 'other_income'  AND type = 'income'  THEN amount ELSE 0 END) AS outras_receitas,
    SUM(CASE WHEN category = 'marketing'     AND type = 'expense' THEN amount ELSE 0 END) AS marketing,
    SUM(CASE WHEN category = 'rent'          AND type = 'expense' THEN amount ELSE 0 END) AS aluguel,
    SUM(CASE WHEN category = 'salaries'      AND type = 'expense' THEN amount ELSE 0 END) AS salarios,
    SUM(CASE WHEN category = 'operational'   AND type = 'expense' THEN amount ELSE 0 END) AS operacional,
    SUM(CASE WHEN category = 'taxes'         AND type = 'expense' THEN amount ELSE 0 END) AS impostos,
    -- Frete e tarifas de marketplace LÍQUIDOS de estornos (lançamento
    -- inverso 'income' da mesma categoria ao cancelar um pedido de canal).
    SUM(CASE WHEN category = 'freight_cost'  AND type = 'expense' THEN amount
             WHEN category = 'freight_cost'  AND type = 'income'  THEN -amount ELSE 0 END) AS frete,
    SUM(CASE WHEN category = 'marketplace_fee' AND type = 'expense' THEN amount
             WHEN category = 'marketplace_fee' AND type = 'income'  THEN -amount ELSE 0 END) AS tarifas_marketplace,
    SUM(
      CASE
        WHEN category = 'other_expense' AND type = 'expense'
         AND NOT (
           sale_id IS NOT NULL
           AND (description LIKE 'Cancelamento —%' OR description LIKE 'Devolução —%')
         )
        THEN amount ELSE 0
      END
    ) AS outras_despesas,
    SUM(CASE WHEN category = 'stock_purchase' AND type = 'expense' THEN amount ELSE 0 END) AS saida_caixa_estoque
  FROM public.finance_entries
  GROUP BY DATE_TRUNC('month', reference_date), company_id
),
base AS (
  SELECT
    COALESCE(v.mes,        l.mes)        AS mes,
    COALESCE(v.company_id, l.company_id) AS company_id,
    COALESCE(v.receita_bruta,   0)       AS receita_bruta,
    COALESCE(v.descontos,       0)       AS descontos,
    COALESCE(v.receita_liquida, 0)       AS receita_liquida,
    COALESCE(v.cmv,             0)       AS cmv,
    COALESCE(l.outras_receitas, 0)       AS outras_receitas,
    COALESCE(l.marketing,       0)       AS marketing,
    COALESCE(l.aluguel,         0)       AS aluguel,
    COALESCE(l.salarios,        0)       AS salarios,
    COALESCE(l.operacional,     0)       AS operacional,
    COALESCE(l.impostos,        0)       AS impostos,
    COALESCE(l.frete,           0)       AS frete,
    COALESCE(l.tarifas_marketplace, 0)   AS tarifas_marketplace,
    COALESCE(l.outras_despesas, 0)       AS outras_despesas,
    COALESCE(l.saida_caixa_estoque, 0)   AS saida_caixa_estoque
  FROM vendas v
  FULL OUTER JOIN lancamentos l ON l.mes = v.mes AND l.company_id = v.company_id
),
calculado AS (
  SELECT
    mes, company_id, receita_bruta, descontos, receita_liquida, cmv,
    receita_liquida - cmv AS lucro_bruto,
    outras_receitas,
    marketing, aluguel, salarios, operacional, impostos, frete, outras_despesas, tarifas_marketplace,
    marketing + aluguel + salarios + operacional + impostos + frete + outras_despesas + tarifas_marketplace AS total_opex,
    saida_caixa_estoque
  FROM base
)
SELECT
  mes,
  company_id,
  receita_bruta,
  descontos,
  receita_liquida,
  cmv,
  lucro_bruto,
  ROUND(CASE WHEN receita_liquida > 0 THEN lucro_bruto / receita_liquida * 100 ELSE 0 END, 2) AS margem_bruta_pct,
  marketing, aluguel, salarios, operacional, impostos, frete, outras_despesas,
  total_opex,
  lucro_bruto - total_opex AS resultado_operacional,
  ROUND(
    CASE WHEN receita_liquida > 0
      THEN (lucro_bruto - total_opex) / receita_liquida * 100
      ELSE 0
    END, 2
  ) AS margem_operacional_pct,
  outras_receitas,
  lucro_bruto - total_opex + outras_receitas AS lucro_liquido_gerencial,
  ROUND(
    CASE WHEN receita_liquida > 0
      THEN (lucro_bruto - total_opex + outras_receitas) / receita_liquida * 100
      ELSE 0
    END, 2
  ) AS margem_liquida_pct,
  saida_caixa_estoque,
  -- Fase 3 (2026-09-26): despesa VARIÁVEL de marketplace (tarifas reais do
  -- canal), já incluída em total_opex. Coluna nova no fim — consumidores
  -- existentes não mudam.
  tarifas_marketplace
FROM calculado
ORDER BY mes DESC;

COMMENT ON VIEW public.vw_dre_mensal IS
  'DRE gerencial mensal por regime de competência (v3 — revenue reversal). '
  'receita_bruta/descontos/receita_liquida/cmv reconhecidos por sale_date e '
  'revertidos por cancelled_at/returned_at (nunca por finance_entries). '
  'Esta view impede a reescrita retroativa de um mês causada por mudança de '
  'status ou cancelamento/devolução tardios de uma venda antiga — mas sales/'
  'sale_items continuam sendo a fonte dos fatos comerciais, e uma edição '
  'direta nesses dados ainda pode alterar o resultado de um mês já reportado. '
  'outras_despesas exclui as finance_entries automáticas de cancelamento/'
  'devolução sem evidência de reembolso real (other_expense, sale_id '
  'preenchido, descrição padrão) — os registros permanecem intactos na '
  'tabela, só não entram mais no Opex desta view. margem_bruta_pct, '
  'margem_operacional_pct e margem_liquida_pct são as únicas fontes de '
  'percentual da DRE — a página não recalcula nenhum. Atualizado em 20260725; tarifas_marketplace (despesa variável de marketplace, líquida de estornos) e frete líquido de estornos em 20260926.';

-- Só o servidor lê a DRE (ver 202612231100): a recriação não pode reabrir o acesso.
REVOKE ALL ON public.vw_dre_mensal FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vw_dre_mensal TO service_role;
