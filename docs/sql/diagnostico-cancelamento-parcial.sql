-- =============================================================================
-- DIAGNÓSTICO — CANCELAMENTO PARCIAL DA VENDA SNT-20261116-0015 — SOMENTE LEITURA
--
-- Só SELECT/WITH. Não altera nada. Execute UMA consulta por vez no SQL Editor
-- do Supabase de PRODUÇÃO e cole o resultado com o identificador (P01…).
-- Sem dados pessoais da cliente (apenas ids). Nenhuma migration foi aplicada.
--
-- Objetivo: (1) confirmar as colunas/constraints que as migrations
-- 202611231000/1100 assumem; (2) identificar as camisolas da venda e todo o
-- contexto (pagamentos, NF-e, desconto, estoque, envio) ANTES de qualquer
-- cancelamento. NÃO invente nem presuma valores: cole o resultado real.
-- =============================================================================

-- ===== P01 | Venda: cabeçalho e valores =====
SELECT s.id, s.sale_number, s.status, s.sale_type, s.sales_channel, s.sale_date,
       s.subtotal, s.discount_amount, s.surcharge_amount, s.cashback_used,
       s.shipping_charged, s.total, s.cash_session_id, s.cancelled_at, s.returned_at
FROM public.sales s
WHERE s.sale_number = 'SNT-20261116-0015';

-- ===== P02 | Itens da venda (identifique aqui as camisolas) =====
-- Camisola = produto cujo nome/categoria indica camisola; confirme visualmente.
SELECT si.id AS sale_item_id, si.product_variation_id, pv.sku_variation,
       p.id AS product_id, p.name AS produto, p.product_kind,
       si.quantity, si.unit_price, si.unit_cost, si.discount_amount AS desconto_item,
       si.surcharge_amount, si.total_price,
       (p.name ILIKE '%camisola%') AS parece_camisola,
       EXISTS (SELECT 1 FROM public.sale_item_components c WHERE c.sale_item_id = si.id) AS tem_snapshot_kit
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
JOIN public.products p ON p.id = pv.product_id
WHERE s.sale_number = 'SNT-20261116-0015'
ORDER BY si.id;

-- ===== P03 | Variantes (cor/tamanho) dos itens =====
SELECT si.id AS sale_item_id, pv.sku_variation, vt.name AS tipo, vv.value AS valor
FROM public.sale_items si
JOIN public.sales s ON s.id = si.sale_id
JOIN public.product_variations pv ON pv.id = si.product_variation_id
LEFT JOIN public.product_variation_attributes pva ON pva.product_variation_id = pv.id
LEFT JOIN public.variation_types vt ON vt.id = pva.variation_type_id
LEFT JOIN public.variation_values vv ON vv.id = pva.variation_value_id
WHERE s.sale_number = 'SNT-20261116-0015'
ORDER BY si.id, vt.name;

-- ===== P04 | Pagamentos registrados =====
SELECT sp.id, sp.method, sp.net_amount, sp.amount_tendered, sp.change_amount,
       sp.installments, sp.fee_amount, sp.created_at
FROM public.sale_payments sp JOIN public.sales s ON s.id = sp.sale_id
WHERE s.sale_number = 'SNT-20261116-0015' ORDER BY sp.id;

-- ===== P05 | Documentos fiscais (BLOQUEIO se produção authorized/pending/cancellation_failed) =====
SELECT fd.id, fd.document_type, fd.environment, fd.status, fd.number, fd.series,
       fd.authorized_at, fd.cancelled_at
FROM public.fiscal_documents fd JOIN public.sales s ON s.id = fd.sale_id
WHERE s.sale_number = 'SNT-20261116-0015' ORDER BY fd.id;

-- ===== P06 | Trocas/devoluções já registradas (BLOQUEIO se houver troca completed) =====
SELECT e.id, e.status, e.returned_amount, e.credit_issued, e.created_at
FROM public.exchanges e JOIN public.sales s ON s.id = e.original_sale_id
WHERE s.sale_number = 'SNT-20261116-0015' ORDER BY e.id;

-- ===== P07 | Movimentações de estoque da venda (origem real da baixa) =====
SELECT sm.created_at, sm.product_variation_id, pv.sku_variation, sm.type, sm.movement_type,
       sm.reference_type, sm.quantity, sm.previous_stock, sm.new_stock,
       sm.source_location_id, sl.name AS local
FROM public.stock_movements sm
JOIN public.sales s ON sm.reference_id = s.id::text
LEFT JOIN public.product_variations pv ON pv.id = sm.product_variation_id
LEFT JOIN public.stock_locations sl ON sl.id = sm.source_location_id
WHERE s.sale_number = 'SNT-20261116-0015'
ORDER BY sm.created_at, sm.product_variation_id;

-- ===== P08 | Saldo ATUAL de estoque das variações da venda, por local =====
SELECT sb.product_variation_id, pv.sku_variation, sl.id AS local_id, sl.name AS local, sb.quantity
FROM public.stock_balances sb
JOIN public.stock_locations sl ON sl.id = sb.stock_location_id
JOIN public.product_variations pv ON pv.id = sb.product_variation_id
WHERE sb.product_variation_id IN (
  SELECT si.product_variation_id FROM public.sale_items si
  JOIN public.sales s ON s.id = si.sale_id WHERE s.sale_number = 'SNT-20261116-0015')
ORDER BY sb.product_variation_id, sl.id;

-- ===== P09 | Envio (a mercadoria já saiu? bloqueia "retornar agora") =====
SELECT sh.id, sh.status, sh.delivery_mode
FROM public.shipments sh JOIN public.sales s ON s.id = sh.order_id
WHERE s.sale_number = 'SNT-20261116-0015';

-- ===== P10 | Lançamentos financeiros e cashback ligados à venda =====
SELECT 'finance_entries' AS origem, fe.id, fe.type::text AS tipo, fe.category::text AS categoria,
       fe.amount, fe.payment_status::text AS situacao
FROM public.finance_entries fe JOIN public.sales s ON s.id = fe.sale_id
WHERE s.sale_number = 'SNT-20261116-0015'
UNION ALL
SELECT 'cashback_transactions', ct.id, ct.type::text, ct.status::text, ct.amount, ct.reverse_reason
FROM public.cashback_transactions ct JOIN public.sales s ON s.id = ct.sale_id
WHERE s.sale_number = 'SNT-20261116-0015';

-- ===== P11 | Já existe cancelamento parcial? (só roda se a migration já foi aplicada) =====
-- Se der "relation does not exist", é o esperado: a migration ainda não foi aplicada.
SELECT a.id, a.created_at, a.cancelled_effective, a.refund_due
FROM public.sale_adjustments a JOIN public.sales s ON s.id = a.sale_id
WHERE s.sale_number = 'SNT-20261116-0015';

-- =============================================================================
-- PRÉ-REQUISITOS DAS MIGRATIONS (confirmam o schema real de produção)
-- =============================================================================

-- ===== P20 | Colunas que as RPCs usam (esperado: todas listadas) =====
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND (table_name, column_name) IN (
    ('sales','sales_channel'), ('sales','cancelled_at'), ('sales','returned_at'),
    ('sale_items','total_price'), ('sale_items','surcharge_amount'), ('sale_items','unit_cost'),
    ('sale_payments','net_amount'), ('products','product_kind'),
    ('stock_movements','source_location_id'), ('stock_movements','movement_type'),
    ('stock_movements','reference_type'), ('stock_movements','notes'), ('stock_movements','created_by'),
    ('cashback_transactions','exchange_id'), ('cashback_transactions','reverse_reason'),
    ('audit_logs','authorized_by'), ('audit_logs','reason'),
    ('fiscal_documents','environment'), ('shipments','order_id'), ('shipments','status'),
    ('stock_locations','name'), ('users','role'))
ORDER BY table_name, column_name;
-- Esperado: 22 linhas. Se faltar alguma, a migration precisa de ajuste ANTES de aplicar.

-- ===== P21 | Constraint de stock_movements.type (precisa aceitar 'return') =====
SELECT conname, pg_get_constraintdef(oid) AS definicao
FROM pg_constraint
WHERE conrelid = 'public.stock_movements'::regclass AND contype = 'c';

-- ===== P22 | Funções que a migration usa/depende (esperado: 3 linhas) =====
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND proname IN ('fn_main_store_id', 'rpc_cancel_sale', 'rpc_process_exchange');

-- ===== P23 | Triggers atuais de sales e exchanges (a migration adiciona 2) =====
SELECT c.relname AS tabela, t.tgname AS trigger
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal AND c.relname IN ('sales', 'exchanges', 'stock_balances')
ORDER BY c.relname, t.tgname;

-- ===== P24 | Kits aplicados? (sale_item_components existe) =====
SELECT to_regclass('public.sale_item_components') IS NOT NULL AS kits_aplicados,
       to_regclass('public.sale_adjustments')      IS NOT NULL AS ajustes_ja_aplicados,
       to_regclass('public.vw_dre_mensal')         IS NOT NULL AS dre_existe;

-- =============================================================================
-- CASHBACK EM DUPLICIDADE (achado no P10: duas linhas 'earn' de 21,22 na venda)
-- =============================================================================

-- ===== P30 | Quantas vendas têm mais de uma linha 'earn' de cashback (é sistêmico?) =====
SELECT count(*) AS vendas_com_earn_duplicado
FROM (
  SELECT ct.sale_id
  FROM public.cashback_transactions ct
  WHERE ct.type = 'earn' AND ct.sale_id IS NOT NULL AND ct.exchange_id IS NULL
  GROUP BY ct.sale_id HAVING count(*) > 1
) d;

-- ===== P31 | Quem gera cashback ao inserir venda: trigger e/ou RPC (nome e função, sem corpo) =====
SELECT t.tgname AS trigger, c.relname AS tabela, p.proname AS funcao, t.tgenabled AS habilitado
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal AND t.tgname = 'trg_generate_cashback';

-- ===== P32 | As duas linhas da venda 1269 (ids, datas, status) =====
SELECT ct.id, ct.type::text, ct.status::text, ct.amount, ct.created_at, ct.release_date, ct.expiry_date
FROM public.cashback_transactions ct
WHERE ct.sale_id = 1269 ORDER BY ct.id;

-- =============================================================================
-- COMPLEMENTO (24/11) — CAUSA E ALCANCE DO CASHBACK EM DUPLICIDADE — SOMENTE LEITURA
-- Nada aqui corrige dados. Cole os resultados antes de qualquer decisão.
-- =============================================================================

-- ===== P33 | Definição COMPLETA do trigger (inclui cláusula WHEN, se houver) =====
SELECT pg_get_triggerdef(t.oid) AS definicao
FROM pg_trigger t WHERE t.tgname = 'trg_generate_cashback' AND NOT t.tgisinternal;

-- ===== P34 | Corpo da função do trigger e da função auxiliar =====
SELECT p.proname, pg_get_functiondef(p.oid) AS definicao
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('trigger_generate_cashback', 'generate_cashback_for_sale');

-- ===== P35 | MESMA transação ou momentos diferentes? (created_at das duas linhas da venda 1269) =====
-- created_at idêntico = geradas juntas no INSERT da venda (RPC + trigger).
-- created_at diferente = algo as gerou depois (ex.: um UPDATE em sales).
SELECT ct.id, ct.created_at, ct.amount, ct.status::text, ct.release_date, ct.expiry_date,
       (SELECT s.created_at FROM public.sales s WHERE s.id = ct.sale_id) AS venda_criada_em
FROM public.cashback_transactions ct
WHERE ct.sale_id = 1269 AND ct.type = 'earn' ORDER BY ct.id;

-- ===== P36 | Alcance por mês: quantas vendas têm earn duplicado e quanto cashback a mais existe =====
WITH d AS (
  SELECT ct.sale_id, count(*) AS n, sum(ct.amount) AS total, min(ct.amount) AS uma_linha,
         min(ct.created_at) AS primeira, max(ct.created_at) AS ultima,
         bool_or(ct.created_at <> (SELECT min(x.created_at) FROM public.cashback_transactions x
                                   WHERE x.sale_id = ct.sale_id AND x.type = 'earn')) AS momentos_diferentes
  FROM public.cashback_transactions ct
  WHERE ct.type = 'earn' AND ct.sale_id IS NOT NULL AND ct.exchange_id IS NULL AND ct.reverse_reason IS NULL
  GROUP BY ct.sale_id HAVING count(*) > 1
)
SELECT date_trunc('month', primeira)::date AS mes, count(*) AS vendas_duplicadas,
       sum(n - 1) AS linhas_extras, round(sum(total - uma_linha), 2) AS cashback_a_mais,
       count(*) FILTER (WHERE momentos_diferentes) AS geradas_em_momentos_diferentes
FROM d GROUP BY 1 ORDER BY 1;

-- ===== P37 | Proporção: vendas COM earn no período vs. com duplicidade (é sistêmico ou pontual?) =====
SELECT date_trunc('month', s.sale_date)::date AS mes,
       count(*) AS vendas,
       count(*) FILTER (WHERE (SELECT count(*) FROM public.cashback_transactions ct
                               WHERE ct.sale_id = s.id AND ct.type = 'earn'
                                 AND ct.exchange_id IS NULL AND ct.reverse_reason IS NULL) = 0) AS sem_earn,
       count(*) FILTER (WHERE (SELECT count(*) FROM public.cashback_transactions ct
                               WHERE ct.sale_id = s.id AND ct.type = 'earn'
                                 AND ct.exchange_id IS NULL AND ct.reverse_reason IS NULL) = 1) AS um_earn,
       count(*) FILTER (WHERE (SELECT count(*) FROM public.cashback_transactions ct
                               WHERE ct.sale_id = s.id AND ct.type = 'earn'
                                 AND ct.exchange_id IS NULL AND ct.reverse_reason IS NULL) > 1) AS earn_duplicado
FROM public.sales s
WHERE s.status NOT IN ('cancelled', 'returned') AND s.sale_date >= (current_date - interval '120 days')
GROUP BY 1 ORDER BY 1;

-- ===== P38 | Esse cashback a mais já foi GASTO? (clientes afetados que já usaram saldo) =====
SELECT count(DISTINCT d.customer_id) AS clientes_afetados,
       count(DISTINCT d.customer_id) FILTER (WHERE EXISTS (
         SELECT 1 FROM public.cashback_transactions u
         WHERE u.customer_id = d.customer_id AND u.type = 'use' AND u.created_at >= d.primeira)) AS ja_usaram_saldo_depois
FROM (
  SELECT ct.sale_id, ct.customer_id, min(ct.created_at) AS primeira
  FROM public.cashback_transactions ct
  WHERE ct.type = 'earn' AND ct.sale_id IS NOT NULL AND ct.exchange_id IS NULL AND ct.reverse_reason IS NULL
  GROUP BY ct.sale_id, ct.customer_id HAVING count(*) > 1
) d;

-- ===== P39 | Constraints/índices de cashback_transactions (existe unicidade por venda?) =====
SELECT 'constraint' AS tipo, conname AS nome, pg_get_constraintdef(oid) AS definicao
FROM pg_constraint WHERE conrelid = 'public.cashback_transactions'::regclass
UNION ALL
SELECT 'indice', indexname, indexdef FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'cashback_transactions';

-- ===== P40 | Configuração ativa de cashback (taxa, mínimo, liberação) =====
SELECT company_id, rate_pct, min_order_value, release_days, expiry_days, active
FROM public.cashback_config WHERE active = true;

-- =============================================================================
-- COMPLEMENTO — FISCAL E RETIRADA DA VENDA 1269
-- =============================================================================

-- ===== P41 | Vendas de PDV dos últimos 30 dias: quantas têm NFC-e/NF-e AUTORIZADA em produção =====
-- Responde: a venda 1269 sem documento fiscal é exceção ou o normal da operação?
SELECT count(*) AS vendas_pdv,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.fiscal_documents f
                                      WHERE f.sale_id = s.id AND f.environment = 'producao' AND f.status = 'authorized')) AS com_doc_producao,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public.fiscal_documents f WHERE f.sale_id = s.id)) AS com_algum_doc,
       count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM public.fiscal_documents f WHERE f.sale_id = s.id)) AS sem_nenhum_doc
FROM public.sales s
WHERE s.sales_channel = 'pos' AND s.status NOT IN ('cancelled', 'returned')
  AND s.sale_date >= (current_date - interval '30 days');

-- ===== P42 | Política fiscal vigente por tipo de operação (a emissão é automática no PDV?) =====
SELECT company_id, operation_type, fiscal_enabled, document_mode, auto_issue, auto_print
FROM public.fiscal_operation_policies ORDER BY company_id, operation_type LIMIT 30;

-- ===== P43 | Retirada 1231: todas as colunas do pedido de retirada (notas, datas) =====
SELECT sh.id, sh.order_id, sh.status, sh.delivery_mode, sh.notes
FROM public.shipments sh WHERE sh.id = 1231;

-- ===== P44 | customer_metrics da cliente da venda 1269 (valores agregados, sem dados pessoais) =====
SELECT cm.total_spent, cm.order_count, cm.avg_ticket, cm.last_purchase_date
FROM public.customer_metrics cm
WHERE cm.customer_id = (SELECT customer_id FROM public.sales WHERE id = 1269);

-- ===== P45 | Ambiente fiscal vigente (homologação x produção) — sem credenciais =====
SELECT company_id, nfe_environment, nfce_environment
FROM public.company_fiscal_settings;
