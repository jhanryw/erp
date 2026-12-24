-- =============================================================================
-- SCRIPT C — PÓS-VALIDAÇÃO — SOMENTE LEITURA
-- Venda SNT-20261116-0015 (id 1269), depois do Script B com v_commit = true.
-- Rode uma consulta por vez. Todas as linhas do C-01 devem ficar OK.
-- =============================================================================


-- ===== C-01 | Checklist do estado final =====
WITH s AS (SELECT * FROM public.sales WHERE id = 1269),
mv AS (
  SELECT * FROM public.stock_movements
  WHERE reference_id = 'CORRECAO-SNT-20261116-0015' AND type = 'adjust'
),
chk(o,v,e,a) AS (
  -- Linha 0: leitura rápida do estado. NÃO APLICADA = a venda está exatamente como antes (os FALHA abaixo são esperados).
  -- PARCIAL/INCONSISTENTE nunca deveria ocorrer (o Script B é atômico): se aparecer, PARE e me envie este resultado.
  SELECT 0,'SITUAÇÃO GERAL da correção',NULL,
         CASE
           WHEN (SELECT count(*) FROM public.sale_items WHERE sale_id=1269)=6
            AND (SELECT count(*) FROM mv)=3 AND (SELECT total FROM s)=310.34 THEN 'APLICADA'
           WHEN (SELECT count(*) FROM public.sale_items WHERE sale_id=1269)=9
            AND (SELECT count(*) FROM mv)=0 AND (SELECT total FROM s)=424.31
            AND (SELECT net_amount FROM public.sale_payments WHERE id=1247)=424.31 THEN 'NÃO APLICADA (venda, estoque e pagamento no estado original)'
           ELSE 'PARCIAL/INCONSISTENTE — PARE'
         END
  UNION ALL SELECT 1,'Itens da venda','6',(SELECT count(*)::text FROM public.sale_items WHERE sale_id=1269)
  UNION ALL SELECT 2,'Itens mantidos presentes (2900,2901,2902,2903,2904,2908)','6',
         (SELECT count(*)::text FROM public.sale_items WHERE sale_id=1269 AND id IN (2900,2901,2902,2903,2904,2908))
  UNION ALL SELECT 3,'Itens removidos ausentes (2905,2906,2907)','0',(SELECT count(*)::text FROM public.sale_items WHERE id IN (2905,2906,2907))
  UNION ALL SELECT 4,'Soma dos itens','310.34',(SELECT COALESCE(sum(total_price),0)::numeric(10,2)::text FROM public.sale_items WHERE sale_id=1269)
  UNION ALL SELECT 5,'sales.subtotal','310.34',(SELECT subtotal::numeric(10,2)::text FROM s)
  UNION ALL SELECT 6,'sales.total','310.34',(SELECT total::numeric(10,2)::text FROM s)
  UNION ALL SELECT 7,'status da venda','paid',(SELECT status::text FROM s)
  UNION ALL SELECT 8,'Preço/valor dos 6 itens mantidos inalterados','sim',
         CASE WHEN (SELECT count(*) FROM (VALUES (2900,87.99),(2901,74.39),(2902,19.99),(2903,19.99),(2904,19.99),(2908,87.99)) e(id,p)
                    JOIN public.sale_items si ON si.id=e.id AND si.unit_price=e.p AND si.total_price=e.p AND si.quantity=1) = 6 THEN 'sim' ELSE 'não' END
  UNION ALL SELECT 9,'Soma dos pagamentos = total da venda','sim',
         CASE WHEN (SELECT COALESCE(sum(net_amount),0) FROM public.sale_payments WHERE sale_id=1269) = (SELECT total FROM s) THEN 'sim' ELSE 'não' END
  UNION ALL SELECT 10,'Pagamento 1247 (PIX): net / tendered / troco','310.34/310.34/0.00',
         (SELECT net_amount::numeric(10,2)||'/'||amount_tendered::numeric(10,2)||'/'||change_amount::numeric(10,2) FROM public.sale_payments WHERE id=1247)
  UNION ALL SELECT 11,'Valor ORIGINAL do PIX preservado em metadata','424.31',
         (SELECT (metadata -> 'correcao_venda_1269' ->> 'original_net_amount') FROM public.sale_payments WHERE id=1247)
  UNION ALL SELECT 12,'Documentos fiscais da venda','0',(SELECT count(*)::text FROM public.fiscal_documents WHERE sale_id=1269)
  UNION ALL SELECT 13,'Movimentos de estoque da correção (ajuste +1, local 1)','3',
         (SELECT count(*)::text FROM mv WHERE quantity=1 AND source_location_id=1 AND new_stock=previous_stock+1 AND product_variation_id IN (216,1646,131))
  UNION ALL SELECT 14,'Variações cobertas pelos movimentos (216,1646,131)','131,216,1646',
         (SELECT string_agg(product_variation_id::text, ',' ORDER BY product_variation_id) FROM mv)
  UNION ALL SELECT 15,'Baixas ORIGINAIS da venda preservadas (histórico)','9',
         (SELECT count(*)::text FROM public.stock_movements WHERE reference_id='1269' AND type='sale' AND quantity=-1)
  UNION ALL SELECT 16,'Reembolso pendente registrado (113.97, pending)','1',
         (SELECT count(*)::text FROM public.finance_entries WHERE sale_id=1269 AND amount=113.97 AND payment_status='pending' AND paid_at IS NULL AND payment_method IS NULL)
  UNION ALL SELECT 17,'Receita original da venda (finance_entries 3222) intacta','424.31',
         (SELECT amount::numeric(10,2)::text FROM public.finance_entries WHERE id=3222)
  UNION ALL SELECT 18,'Cashback da venda inalterado (2 linhas de 21.22)','2/42.44',
         (SELECT count(*)||'/'||COALESCE(sum(amount),0) FROM public.cashback_transactions WHERE sale_id=1269)
  UNION ALL SELECT 19,'Nenhum cashback criado depois da correção','0',
         (SELECT count(*)::text FROM public.cashback_transactions ct WHERE ct.sale_id=1269 AND ct.created_at >= (SELECT min(created_at) FROM mv))
  UNION ALL SELECT 20,'Trigger trg_generate_cashback habilitado (O)','O',
         (SELECT COALESCE(string_agg(tgenabled::text,','),'inexistente') FROM pg_trigger WHERE tgname='trg_generate_cashback' AND NOT tgisinternal)
  UNION ALL SELECT 21,'Auditoria da correção (audit_logs com o marcador)','>=4',
         CASE WHEN (SELECT count(*) FROM public.audit_logs WHERE detail LIKE '%CORRECAO-SNT-20261116-0015%') >= 4 THEN '>=4' ELSE (SELECT count(*)::text FROM public.audit_logs WHERE detail LIKE '%CORRECAO-SNT-20261116-0015%') END
  UNION ALL SELECT 25,'Auditoria automática do UPDATE em sales (public.audit_log, trigger audit_sales)','1',
         (SELECT count(*)::text FROM public.audit_log WHERE table_name='sales' AND record_id='1269' AND created_at >= (SELECT min(created_at) FROM mv))
  UNION ALL SELECT 22,'Envio 1231 (INFO — não é alterado pelo script)',NULL,
         (SELECT COALESCE(string_agg(id||':'||status,', '),'sem envio') FROM public.shipments WHERE order_id=1269)
  UNION ALL SELECT 23,'Saldo atual 216 / 1646 / 131 no local 1 (INFO)',NULL,
         (SELECT string_agg(product_variation_id||'='||quantity,' | ' ORDER BY product_variation_id) FROM public.stock_balances WHERE stock_location_id=1 AND product_variation_id IN (216,1646,131))
  UNION ALL SELECT 24,'customer_metrics da cliente (INFO)',NULL,
         (SELECT 'total_spent='||total_spent||' pedidos='||order_count||' ticket='||avg_ticket FROM public.customer_metrics WHERE customer_id=(SELECT customer_id FROM s))
)
SELECT o AS n, v AS verificacao, e AS esperado, a AS atual,
       CASE WHEN e IS NULL THEN 'INFO' WHEN e = a THEN 'OK' ELSE 'FALHA' END AS status
FROM chk ORDER BY o;


-- ===== C-02 | O que a emissão fiscal (NFC-e de retirada em PDV) vai ler agora =====
-- itens (sale_items) -> det/prod ; formas_pagamento[] -> valor_pagamento = amount_tendered.
SELECT 'ITEM' AS tipo, si.id::text AS ref, pv.sku_variation AS descricao, si.quantity::text AS qtd,
       si.unit_price::text AS valor_unit, si.total_price::text AS valor_total
FROM public.sale_items si JOIN public.product_variations pv ON pv.id = si.product_variation_id
WHERE si.sale_id = 1269
UNION ALL
SELECT 'PAGAMENTO', sp.id::text, sp.method::text, '1', sp.amount_tendered::text, sp.net_amount::text
FROM public.sale_payments sp WHERE sp.sale_id = 1269
UNION ALL
SELECT 'TOTAL DA VENDA', s.id::text, s.sale_number, '', s.subtotal::text, s.total::text
FROM public.sales s WHERE s.id = 1269
ORDER BY 1, 2;


-- ===== C-03 | Movimentos da correção (histórico completo, inclusive o motivo) =====
SELECT sm.created_at, sm.product_variation_id, pv.sku_variation, sm.type, sm.movement_type, sm.quantity,
       sm.previous_stock, sm.new_stock, sm.source_location_id, sm.reference_id, sm.notes
FROM public.stock_movements sm JOIN public.product_variations pv ON pv.id = sm.product_variation_id
WHERE sm.reference_id IN ('1269', 'CORRECAO-SNT-20261116-0015') AND sm.product_variation_id IN (216,1646,131)
ORDER BY sm.created_at, sm.product_variation_id;


-- ===== C-04 | Auditoria gravada (antes/depois e motivo) =====
SELECT id, ts, action, resource, resource_id, detail, reason
FROM public.audit_logs
WHERE detail LIKE '%CORRECAO-SNT-20261116-0015%' OR (resource = 'sale' AND resource_id = '1269' AND ts >= now() - interval '1 day')
ORDER BY id;
