-- =============================================================================
-- SCRIPT A — PRÉ-VALIDAÇÃO — SOMENTE LEITURA
-- Venda SNT-20261116-0015 (id 1269): remoção de 3 camisolas (itens 2905/2906/2907)
--
-- Só SELECT. Não altera nada. Rode IMEDIATAMENTE antes do Script B, uma consulta
-- por vez (o editor mostra só o resultado da última). Se qualquer linha do A-01
-- vier com FALHA, NÃO execute o Script B.
-- =============================================================================


-- ===== A-01 | Checklist de pré-condições (mesmas verificações que o Script B repete) =====
-- Status: OK = bateu | FALHA = não executar B | INFO = apenas para você conferir.
WITH s AS (SELECT * FROM public.sales WHERE id = 1269),
rem AS (
  SELECT e.id FROM (VALUES
    (2900,1840,87.99),(2901,1712,74.39),(2902,683,19.99),
    (2903,682,19.99),(2904,684,19.99),(2908,1669,87.99)) e(id,pv,p)
  JOIN public.sale_items si ON si.id=e.id AND si.sale_id=1269 AND si.product_variation_id=e.pv
   AND si.quantity=1 AND si.unit_price=e.p AND si.total_price=e.p
   AND si.discount_amount=0 AND COALESCE(si.surcharge_amount,0)=0
),
rm AS (
  SELECT e.id FROM (VALUES (2905,216),(2906,1646),(2907,131)) e(id,pv)
  JOIN public.sale_items si ON si.id=e.id AND si.sale_id=1269 AND si.product_variation_id=e.pv
   AND si.quantity=1 AND si.unit_price=37.99 AND si.total_price=37.99
   AND si.discount_amount=0 AND COALESCE(si.surcharge_amount,0)=0
),
chk(o,v,e,a) AS (
  SELECT 1,'Venda 1269 = SNT-20261116-0015','sim',
         CASE WHEN EXISTS(SELECT 1 FROM s WHERE sale_number='SNT-20261116-0015') THEN 'sim' ELSE 'não' END
  UNION ALL SELECT 2,'Status da venda','paid',(SELECT status::text FROM s)
  UNION ALL SELECT 3,'subtotal','424.31',(SELECT subtotal::numeric(10,2)::text FROM s)
  UNION ALL SELECT 4,'total','424.31',(SELECT total::numeric(10,2)::text FROM s)
  UNION ALL SELECT 5,'desconto+acréscimo+frete+cashback usado','0.00',
         (SELECT (COALESCE(discount_amount,0)+COALESCE(surcharge_amount,0)+COALESCE(shipping_charged,0)+COALESCE(cashback_used,0))::numeric(10,2)::text FROM s)
  UNION ALL SELECT 6,'Venda e correção no MESMO mês (competência da DRE preservada)','sim',
         CASE WHEN date_trunc('month',(SELECT sale_date FROM s)) = date_trunc('month',(now() AT TIME ZONE 'America/Sao_Paulo')::date) THEN 'sim' ELSE 'não' END
  UNION ALL SELECT 7,'Qtd. de itens da venda','9',(SELECT count(*)::text FROM public.sale_items WHERE sale_id=1269)
  UNION ALL SELECT 8,'Itens a MANTER (6) idênticos ao esperado','6',(SELECT count(*)::text FROM rem)
  UNION ALL SELECT 9,'Itens a REMOVER (3) idênticos ao esperado','3',(SELECT count(*)::text FROM rm)
  UNION ALL SELECT 10,'Soma dos 6 itens mantidos','310.34',(SELECT COALESCE(sum(total_price),0)::numeric(10,2)::text FROM public.sale_items WHERE sale_id=1269 AND id NOT IN (2905,2906,2907))
  UNION ALL SELECT 11,'Pagamentos da venda','1',(SELECT count(*)::text FROM public.sale_payments WHERE sale_id=1269)
  UNION ALL SELECT 12,'Pagamento 1247 = PIX 424.31 sem troco/taxa/parcela','sim',
         CASE WHEN EXISTS(SELECT 1 FROM public.sale_payments WHERE id=1247 AND sale_id=1269 AND method::text='pix'
              AND net_amount=424.31 AND amount_tendered=424.31 AND change_amount=0 AND COALESCE(fee_amount,0)=0 AND installments=1) THEN 'sim' ELSE 'não' END
  UNION ALL SELECT 13,'Documentos fiscais (QUALQUER status/ambiente)','0',(SELECT count(*)::text FROM public.fiscal_documents WHERE sale_id=1269)
  UNION ALL SELECT 14,'Trocas registradas','0',(SELECT count(*)::text FROM public.exchanges WHERE original_sale_id=1269)
  UNION ALL SELECT 15,'Baixas de estoque desta venda (9 variações, -1, local 1)','9',
         (SELECT count(*)::text FROM public.stock_movements WHERE reference_id='1269' AND type='sale' AND quantity=-1 AND source_location_id=1
            AND product_variation_id IN (1840,1712,683,682,684,216,1646,131,1669))
  UNION ALL SELECT 16,'Devoluções de estoque já feitas p/ as 3 variações nesta venda','0',
         (SELECT count(*)::text FROM public.stock_movements WHERE reference_id='1269' AND type='return' AND product_variation_id IN (216,1646,131))
  UNION ALL SELECT 17,'Correção já aplicada antes? (marcador)','0',
         (SELECT count(*)::text FROM public.stock_movements WHERE reference_id='CORRECAO-SNT-20261116-0015')
  UNION ALL SELECT 18,'Envio 1231 ainda não saiu (sem saiu_entrega/entregue/retirado/nao_entregue)','não saiu',
         CASE WHEN EXISTS(SELECT 1 FROM public.shipments WHERE order_id=1269 AND status IN ('saiu_entrega','entregue','retirado','nao_entregue')) THEN 'saiu' ELSE 'não saiu' END
  UNION ALL SELECT 19,'Status do envio (INFO — separe fisicamente as 3 camisolas do pacote de retirada)',NULL,
         (SELECT COALESCE(string_agg(id||':'||status,', '),'sem envio') FROM public.shipments WHERE order_id=1269)
  UNION ALL SELECT 20,'Sessão de caixa da venda deve estar ABERTA (senão exige confirmação no B)','open',
         (SELECT COALESCE(cr.status::text,'sem sessão') FROM s LEFT JOIN public.cash_register_sessions cr ON cr.id = s.cash_session_id)
  UNION ALL SELECT 21,'rpc_stock_adjust(int,int,text,text,uuid,int) existe','sim',
         CASE WHEN to_regprocedure('public.rpc_stock_adjust(integer,integer,text,text,uuid,integer)') IS NOT NULL THEN 'sim' ELSE 'não' END
  UNION ALL SELECT 22,'Saldo atual (INFO) var 216 / 1646 / 131 no local 1',NULL,
         (SELECT string_agg(product_variation_id||'='||quantity,' | ' ORDER BY product_variation_id) FROM public.stock_balances WHERE stock_location_id=1 AND product_variation_id IN (216,1646,131))
  UNION ALL SELECT 23,'Cashback já gerado nesta venda (INFO — NÃO será alterado)',NULL,
         (SELECT COALESCE(string_agg(id||':'||amount||':'||status::text,' | ' ORDER BY id),'nenhum') FROM public.cashback_transactions WHERE sale_id=1269)
  UNION ALL SELECT 24,'Trigger trg_generate_cashback habilitado (O = habilitado)',NULL,
         (SELECT COALESCE(string_agg(tgenabled::text,','),'inexistente') FROM pg_trigger WHERE tgname='trg_generate_cashback' AND NOT tgisinternal)
)
SELECT o AS n, v AS verificacao, e AS esperado, a AS atual,
       CASE WHEN e IS NULL THEN 'INFO' WHEN e = a THEN 'OK' ELSE 'FALHA' END AS status
FROM chk ORDER BY o;


-- ===== A-02 | TODOS os triggers das tabelas afetadas (inclui os que o repositório não conhece) =====
SELECT c.relname AS tabela, t.tgname AS trigger,
       CASE t.tgenabled WHEN 'O' THEN 'habilitado' WHEN 'D' THEN 'DESABILITADO' ELSE t.tgenabled::text END AS estado,
       pg_get_triggerdef(t.oid) AS definicao
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname = 'public'
  AND c.relname IN ('sales','sale_items','sale_payments','stock_balances','stock_movements','finance_entries',
                    'cashback_transactions','customer_metrics','audit_logs','shipments','stock_availability_changes')
ORDER BY c.relname, t.tgname;


-- ===== A-03 | Corpo das funções desses triggers (é aqui que se confirma o cashback) =====
SELECT DISTINCT p.proname AS funcao, pg_get_functiondef(p.oid) AS definicao
FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE NOT t.tgisinternal AND n.nspname = 'public'
  AND c.relname IN ('sales','sale_items','sale_payments','stock_balances','stock_movements','finance_entries',
                    'cashback_transactions','customer_metrics','audit_logs','shipments')
ORDER BY p.proname;


-- ===== A-04 | Chaves estrangeiras que apontam para sale_items (e quantas linhas apontam p/ 2905-2907) =====
-- linhas_apontando precisa ser 0 em TODAS. (DELETE em sale_items com dependente
-- falharia ou, se ON DELETE CASCADE, apagaria o dependente.)
SELECT conrelid::regclass::text AS tabela_dependente, conname,
       pg_get_constraintdef(oid) AS definicao,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %s where %I in (2905,2906,2907)',
          conrelid::regclass, (SELECT attname FROM pg_attribute WHERE attrelid = conrelid AND attnum = conkey[1])), false, true, '')))[1]::text AS linhas_apontando
FROM pg_constraint
WHERE contype = 'f' AND confrelid = 'public.sale_items'::regclass AND array_length(conkey,1) = 1
ORDER BY 1;


-- ===== A-05 | A função de reposição de estoque que o Script B usa =====
SELECT p.oid::regprocedure::text AS assinatura, p.prosecdef AS security_definer,
       pg_get_functiondef(p.oid) AS definicao
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'rpc_stock_adjust';


-- ===== A-06 | CHECKs de sale_payments, sales e finance_entries (o B respeita todos) =====
SELECT conrelid::regclass::text AS tabela, conname, pg_get_constraintdef(oid) AS definicao
FROM pg_constraint
WHERE contype = 'c' AND conrelid IN ('public.sale_payments'::regclass, 'public.sales'::regclass, 'public.finance_entries'::regclass)
ORDER BY 1, 2;


-- ===== A-07 | Estado financeiro/clientes que o B NÃO altera (ou só altera com flag) =====
SELECT 'finance_entries' AS origem, fe.id::text AS id, fe.type::text AS tipo, fe.category::text AS categoria,
       fe.amount::text AS valor, fe.payment_status::text AS situacao
FROM public.finance_entries fe WHERE fe.sale_id = 1269
UNION ALL
SELECT 'customer_metrics', cm.customer_id::text, 'total_spent', 'order_count='||cm.order_count, cm.total_spent::text, 'ticket='||cm.avg_ticket
FROM public.customer_metrics cm WHERE cm.customer_id = (SELECT customer_id FROM public.sales WHERE id = 1269);


-- ===== A-08 | Últimas movimentações das 3 variações (confira que o saldo bate com o que você vê na prateleira) =====
SELECT sm.created_at, sm.product_variation_id, pv.sku_variation, sm.type, sm.movement_type, sm.quantity,
       sm.previous_stock, sm.new_stock, sm.source_location_id, sm.reference_id
FROM public.stock_movements sm JOIN public.product_variations pv ON pv.id = sm.product_variation_id
WHERE sm.product_variation_id IN (216,1646,131)
ORDER BY sm.created_at DESC LIMIT 15;


-- ===== A-09 | Tabela de auditoria dos triggers audit_sales/audit_finance (public.audit_log) =====
-- user_id NOT NULL + auth.uid() nulo no SQL Editor derrubaria o UPDATE de sales. O B atribui
-- auth.uid() ao operador; confira aqui a nulabilidade e se há alguma restrição extra.
SELECT column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'audit_log' ORDER BY ordinal_position;


-- ===== A-10 | generate_cashback_for_sale (chamada pelo trigger de INSERT: explica o cashback duplicado) =====
SELECT p.oid::regprocedure::text AS assinatura, pg_get_functiondef(p.oid) AS definicao
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN ('generate_cashback_for_sale', 'fn_enqueue_availability_change');


-- ===== A-11 | Linhas COMPLETAS do cashback da venda 1269 + configuração ativa (para provar de qual via veio cada linha) =====
-- Compara colunas (company_id, available_at/expires_at, release_date…) entre 1677 e 1678: a linha criada pelo
-- trigger (generate_cashback_for_sale) tem colunas diferentes da criada inline pelo rpc_create_sale.
SELECT to_jsonb(ct) AS linha FROM public.cashback_transactions ct WHERE ct.id IN (1677, 1678) ORDER BY ct.id;
SELECT company_id, rate_pct, min_order_value, release_days, expiry_days, active FROM public.cashback_config WHERE active = true;


-- =============================================================================
-- CHECKLIST FÍSICO (o SQL não consegue verificar — responsabilidade humana)
--   [ ] As 3 camisolas (0503020226 M Branco/Preto, 050321022623 M Pink,
--       0503050226 M Rosa/Branco) estão FISICAMENTE na prateleira da loja,
--       fora do pacote da retirada 1231, em condição de venda.
--   [ ] A cliente concorda com o cancelamento e com o reembolso PIX de R$ 113,97.
--   [ ] Ninguém está vendendo essas variações neste exato momento (o B trava as linhas).
-- Só então altere v_physical_confirmed := true no Script B.
-- =============================================================================
