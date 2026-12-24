-- =============================================================================
-- >>> VERSÃO FINAL PARA APLICAR (v_commit = true) — venda SNT-20261116-0015 <<<
-- Gerada a partir de B-correcao.sql (já validado no dry-run em produção). SÓ as linhas
-- de CONFIGURAÇÃO foram preenchidas; o restante é idêntico, byte a byte.
-- Rode o arquivo INTEIRO de uma vez no SQL Editor. Sem erro = COMMIT feito.
-- Qualquer erro "ABORTADO [...]" = NADA foi gravado: execute ROLLBACK; e me envie a mensagem.
-- Depois rode o Script C: a "SITUAÇÃO GERAL" deve ser APLICADA e nenhuma linha FALHA.
-- =============================================================================

-- =============================================================================
-- SCRIPT B — CORREÇÃO — ESCREVE EM PRODUÇÃO (venda SNT-20261116-0015, id 1269)
--
-- Remove 3 camisolas (sale_item 2905/2906/2907, 1 un. cada, R$ 37,99), devolve
-- 1 un. de cada variação (216, 1646, 131) ao Estoque Loja (local 1) e ajusta a
-- venda de R$ 424,31 para R$ 310,34. Os 6 demais itens ficam IDÊNTICOS.
--
-- COMO USAR (nesta ordem — NUNCA pule o passo 2):
--   1. Rode o Script A inteiro. Nenhuma linha FALHA no A-01.
--   2. DRY-RUN: preencha SÓ v_operator e deixe v_commit := false. Execute.
--      Resultado esperado: um ERRO com o texto "DRY-RUN CONCLUÍDO COM SUCESSO"
--      e o resumo. Isso significa que TUDO funcionou e foi DESFEITO. Depois
--      execute:  ROLLBACK;   (encerra a transação aberta)
--      O dry-run é a prova, em produção, de que nenhum trigger grava algo
--      inesperado: o bloco ABORTA e desfaz tudo se qualquer tabela fora da
--      lista esperada for escrita. (Cashback: o trigger de produção é
--      "UPDATE OF status" e este script nunca altera status — ver A-02.)
--      Auditoria: audit_sales/audit_finance gravam em public.audit_log com
--      auth.uid(); o script atribui isso ao operador dentro da transação.
--   3. Confira fisicamente as 3 camisolas, ponha v_physical_confirmed := true e
--      v_commit := true. Execute de novo. Em seguida rode o Script C.
--
-- GARANTIAS: tudo numa transação (BEGIN … COMMIT). Qualquer falha de
-- pré-condição, de invariante ou de "escrita inesperada" levanta exceção e a
-- transação inteira é desfeita. Se aparecer erro, execute  ROLLBACK;  antes de
-- qualquer outra consulta (a transação fica "abortada" até isso).
--
-- NÃO FAZ: não apaga o PIX original, não registra reembolso como pago, não
-- mexe no cashback, na NFC-e/NF-e, no envio 1231 nem nos preços dos 6 itens.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '90s';

DO $correcao$
DECLARE
  -- ══════════════════════ CONFIGURAÇÃO (edite aqui) ══════════════════════
  v_operator                uuid    := '9efbd97a-a8f4-4f66-8b26-39041e3eccbc';   -- OBRIGATÓRIO: public.users.id de um admin/gerente da empresa
  v_commit                  boolean := true;  -- false = DRY-RUN (desfaz tudo e mostra o resumo)
  v_physical_confirmed      boolean := true;  -- true SOMENTE após conferir as 3 camisolas na prateleira
  v_reason                  text    := 'Cliente cancelou 3 camisolas da venda; devolução física conferida; correção manual autorizada pelo proprietário.';
  v_rewrite_pix_row         boolean := true;   -- reduz net/tendered do PIX p/ 310,34 (original fica em metadata+audit). false = a NFC-e/NF-e FICA BLOQUEADA (soma dos pagamentos ≠ total)
  v_register_pending_refund boolean := true;   -- cria lançamento PENDENTE de R$ 113,97 (a pagar). Nunca "pago".
  v_adjust_customer_metrics boolean := false;  -- abate R$ 113,97 de customer_metrics.total_spent
  v_ack_closed_cash_session boolean := false;  -- true só se a sessão de caixa da venda já estiver fechada e você aceita
  -- ═══════════════════════════════════════════════════════════════════════

  -- constantes da operação
  c_sale_id    constant int     := 1269;
  c_sale_no    constant text    := 'SNT-20261116-0015';
  c_marker     constant text    := 'CORRECAO-SNT-20261116-0015';
  c_loc        constant int     := 1;
  c_old_total  constant numeric := 424.31;
  c_new_total  constant numeric := 310.34;
  c_refund     constant numeric := 113.97;
  c_pay_id     constant int     := 1247;
  c_rm_ids     constant int[]   := ARRAY[2905, 2906, 2907];
  c_rm_pv      constant int[]   := ARRAY[216, 1646, 131];

  v_sale       record;
  v_pay        record;
  v_role       text;
  v_op_company int;
  v_n          bigint;
  v_sum        numeric;
  v_has_pt     boolean;
  v_pt_before  numeric;
  v_cash_status text;
  v_today_br   date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;

  v_items_before jsonb;     -- 9 itens antes
  v_kept_before  jsonb;     -- 6 itens mantidos antes
  v_removed      jsonb;     -- 3 itens removidos (snapshot p/ auditoria)
  v_sale_before  jsonb;
  v_pay_before   jsonb;
  v_cb_sale_before jsonb;
  v_cb_total_before bigint;
  v_fin_sale_before jsonb;
  v_trg_state_before text;
  v_cm_before    jsonb;
  v_bal_before   jsonb := '{}'::jsonb;
  v_qty          int;
  v_pv           int;
  v_i            int;
  v_res          jsonb;
  v_note         text;
  v_base         jsonb;
  v_expected     jsonb;
  r              record;
  di bigint; du bigint; dd bigint;
  v_e            jsonb;
  v_summary      text;
  v_after_sale   jsonb;
BEGIN
  -- ───────────────────────── 0. Configuração ─────────────────────────────
  IF v_operator IS NULL THEN
    RAISE EXCEPTION 'ABORTADO [config]: preencha v_operator (public.users.id de admin/gerente).';
  END IF;
  SELECT company_id, role::text INTO v_op_company, v_role FROM public.users WHERE id = v_operator;
  IF v_op_company IS NULL OR v_role NOT IN ('admin', 'gerente') THEN
    RAISE EXCEPTION 'ABORTADO [config]: v_operator inválido (precisa existir em public.users com role admin/gerente).';
  END IF;
  IF v_commit AND NOT v_physical_confirmed THEN
    RAISE EXCEPTION 'ABORTADO [fisico]: v_commit=true exige v_physical_confirmed=true (conferência física das 3 camisolas, fora do pacote da retirada 1231).';
  END IF;

  -- Triggers de auditoria de produção (audit_sales/audit_finance) gravam em public.audit_log com auth.uid().
  -- No SQL Editor auth.uid() é NULL; atribuímos a auditoria ao operador (só vale nesta transação).
  PERFORM set_config('request.jwt.claim.sub', v_operator::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_operator::text, 'role', 'authenticated')::text, true);
  -- audit_log.user_id é NULLABLE (A-09): se auth.uid() não refletir o operador, a trilha automática fica sem autor,
  -- mas as 4 linhas explícitas em audit_logs (abaixo) SEMPRE levam o operador. Por isso só avisa, não aborta.
  IF to_regprocedure('auth.uid()') IS NOT NULL AND (SELECT auth.uid()) IS DISTINCT FROM v_operator THEN
    RAISE NOTICE 'Aviso [auditoria]: auth.uid() não refletiu o operador; audit_log.user_id ficará nulo (audit_logs explícito mantém o autor).';
  END IF;

  -- Cashback: o trigger de produção é "AFTER INSERT OR UPDATE OF status" e só age com status = paid.
  -- Este script NUNCA altera sales.status. Se alguém mudar o trigger para disparar em qualquer UPDATE, aborta.
  FOR r IN SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger WHERE tgname = 'trg_generate_cashback' AND NOT tgisinternal LOOP
    IF r.def ILIKE '%UPDATE%' AND r.def NOT ILIKE '%UPDATE OF status%' THEN
      RAISE EXCEPTION 'ABORTADO [cashback]: trg_generate_cashback dispara em QUALQUER UPDATE de sales (%). Leia o corpo e revise antes.', r.def;
    END IF;
  END LOOP;

  -- ───────────────────────── 1. Travas e pré-condições ───────────────────
  SELECT * INTO v_sale FROM public.sales WHERE id = c_sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.sale_number <> c_sale_no THEN
    RAISE EXCEPTION 'ABORTADO [venda]: venda % não encontrada ou número diferente de %.', c_sale_id, c_sale_no;
  END IF;
  IF v_sale.company_id IS DISTINCT FROM v_op_company THEN
    RAISE EXCEPTION 'ABORTADO [tenant]: operador de outra empresa.';
  END IF;
  IF v_sale.status::text <> 'paid' THEN
    RAISE EXCEPTION 'ABORTADO [venda]: status é "%", esperado "paid".', v_sale.status;
  END IF;
  IF v_sale.subtotal <> c_old_total OR v_sale.total <> c_old_total
     OR COALESCE(v_sale.discount_amount,0) <> 0 OR COALESCE(v_sale.surcharge_amount,0) <> 0
     OR COALESCE(v_sale.shipping_charged,0) <> 0 OR COALESCE(v_sale.cashback_used,0) <> 0 THEN
    RAISE EXCEPTION 'ABORTADO [venda]: valores da venda diferem do esperado (subtotal/total %, sem desconto/acréscimo/frete/cashback).', c_old_total;
  END IF;
  IF date_trunc('month', v_sale.sale_date) <> date_trunc('month', v_today_br) THEN
    RAISE EXCEPTION 'ABORTADO [competencia]: a venda é de outro mês (%) — alterar in-place mudaria um mês já reportado na DRE.', v_sale.sale_date;
  END IF;

  -- itens: 9 no total, 6 mantidos exatamente como esperado, 3 a remover exatamente como esperado
  PERFORM 1 FROM public.sale_items WHERE sale_id = c_sale_id ORDER BY id FOR UPDATE;
  SELECT count(*) INTO v_n FROM public.sale_items WHERE sale_id = c_sale_id;
  IF v_n <> 9 THEN RAISE EXCEPTION 'ABORTADO [itens]: a venda tem % itens, esperado 9.', v_n; END IF;

  SELECT count(*) INTO v_n
  FROM (VALUES (2900,1840,87.99),(2901,1712,74.39),(2902,683,19.99),(2903,682,19.99),(2904,684,19.99),(2908,1669,87.99)) e(id,pv,p)
  JOIN public.sale_items si ON si.id = e.id AND si.sale_id = c_sale_id AND si.product_variation_id = e.pv
   AND si.quantity = 1 AND si.unit_price = e.p AND si.total_price = e.p
   AND si.discount_amount = 0 AND COALESCE(si.surcharge_amount,0) = 0;
  IF v_n <> 6 THEN RAISE EXCEPTION 'ABORTADO [itens]: os 6 itens mantidos não conferem (ids/variações/quantidade/preço). Conferidos: %.', v_n; END IF;

  SELECT count(*) INTO v_n
  FROM (VALUES (2905,216),(2906,1646),(2907,131)) e(id,pv)
  JOIN public.sale_items si ON si.id = e.id AND si.sale_id = c_sale_id AND si.product_variation_id = e.pv
   AND si.quantity = 1 AND si.unit_price = 37.99 AND si.total_price = 37.99
   AND si.discount_amount = 0 AND COALESCE(si.surcharge_amount,0) = 0;
  IF v_n <> 3 THEN RAISE EXCEPTION 'ABORTADO [itens]: os 3 itens a remover não conferem. Conferidos: %.', v_n; END IF;

  SELECT COALESCE(sum(total_price),0) INTO v_sum FROM public.sale_items WHERE sale_id = c_sale_id AND id <> ALL (c_rm_ids);
  IF v_sum <> c_new_total THEN RAISE EXCEPTION 'ABORTADO [itens]: soma dos mantidos é %, esperado %.', v_sum, c_new_total; END IF;

  -- dependências do DELETE: nenhuma FK pode apontar para os 3 itens
  FOR r IN
    SELECT conrelid::regclass::text AS tbl,
           (SELECT attname FROM pg_attribute WHERE attrelid = conrelid AND attnum = conkey[1]) AS col,
           array_length(conkey, 1) AS ncols
    FROM pg_constraint
    WHERE contype = 'f' AND confrelid = 'public.sale_items'::regclass
  LOOP
    IF r.ncols <> 1 THEN
      RAISE EXCEPTION 'ABORTADO [fk]: FK composta em % — verificação não suportada.', r.tbl;
    END IF;
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = ANY ($1)', r.tbl, r.col) INTO v_n USING c_rm_ids;
    IF v_n > 0 THEN
      RAISE EXCEPTION 'ABORTADO [fk]: % linha(s) em %.% referenciam os itens a remover.', v_n, r.tbl, r.col;
    END IF;
  END LOOP;

  -- pagamento: exatamente 1, PIX 424,31
  SELECT count(*) INTO v_n FROM public.sale_payments WHERE sale_id = c_sale_id;
  IF v_n <> 1 THEN RAISE EXCEPTION 'ABORTADO [pagamento]: a venda tem % pagamentos, esperado 1.', v_n; END IF;
  SELECT * INTO v_pay FROM public.sale_payments WHERE id = c_pay_id AND sale_id = c_sale_id FOR UPDATE;
  IF NOT FOUND OR v_pay.method::text <> 'pix' OR v_pay.net_amount <> c_old_total OR v_pay.amount_tendered <> c_old_total
     OR COALESCE(v_pay.change_amount,0) <> 0 OR COALESCE(v_pay.fee_amount,0) <> 0 OR v_pay.installments <> 1 THEN
    RAISE EXCEPTION 'ABORTADO [pagamento]: pagamento 1247 não é o PIX de % sem troco/taxa.', c_old_total;
  END IF;

  -- fiscal / trocas / estoque
  SELECT count(*) INTO v_n FROM public.fiscal_documents WHERE sale_id = c_sale_id;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTADO [fiscal]: existem % documento(s) fiscal(is) para a venda (qualquer status/ambiente). Defina o procedimento fiscal antes.', v_n; END IF;
  SELECT count(*) INTO v_n FROM public.exchanges WHERE original_sale_id = c_sale_id;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTADO [troca]: a venda tem % troca(s).', v_n; END IF;

  SELECT count(*) INTO v_n FROM public.stock_movements
  WHERE reference_id = c_sale_id::text AND type = 'sale' AND quantity = -1 AND source_location_id = c_loc
    AND product_variation_id IN (1840,1712,683,682,684,216,1646,131,1669);
  IF v_n <> 9 THEN RAISE EXCEPTION 'ABORTADO [estoque]: baixas da venda no local % = %, esperado 9.', c_loc, v_n; END IF;
  SELECT count(*) INTO v_n FROM public.stock_movements
  WHERE reference_id = c_sale_id::text AND type = 'return' AND product_variation_id = ANY (c_rm_pv);
  IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTADO [estoque]: já existe devolução de estoque dessas variações nesta venda.'; END IF;
  SELECT count(*) INTO v_n FROM public.stock_movements WHERE reference_id = c_marker;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTADO [idempotencia]: esta correção já foi aplicada (marcador %).', c_marker; END IF;

  IF to_regprocedure('public.rpc_stock_adjust(integer,integer,text,text,uuid,integer)') IS NULL THEN
    RAISE EXCEPTION 'ABORTADO [estoque]: rpc_stock_adjust(int,int,text,text,uuid,int) não existe.';
  END IF;
  PERFORM 1 FROM public.stock_locations WHERE id = c_loc AND company_id = v_sale.company_id AND active = true AND is_main_store = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'ABORTADO [estoque]: local % não é o Estoque Loja ativo da empresa.', c_loc; END IF;

  -- envio: a mercadoria não pode já ter saído
  SELECT count(*) INTO v_n FROM public.shipments WHERE order_id = c_sale_id AND status IN ('saiu_entrega','entregue','retirado','nao_entregue');
  IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTADO [envio]: o pedido já saiu (status de saída/entrega) — as camisolas não podem voltar ao saldo vendável.'; END IF;

  -- caixa
  IF v_sale.cash_session_id IS NOT NULL THEN
    SELECT status::text INTO v_cash_status FROM public.cash_register_sessions WHERE id = v_sale.cash_session_id;
    IF v_cash_status IS DISTINCT FROM 'open' AND NOT v_ack_closed_cash_session THEN
      RAISE EXCEPTION 'ABORTADO [caixa]: a sessão de caixa % está "%" — o fechamento já registrado não reflete esta correção. Defina v_ack_closed_cash_session := true se aceitar.', v_sale.cash_session_id, COALESCE(v_cash_status,'inexistente');
    END IF;
  END IF;

  -- ───────────────────────── 2. Fotografia "antes" ───────────────────────
  v_has_pt := EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'products_total');
  IF v_has_pt THEN
    EXECUTE 'SELECT products_total FROM public.sales WHERE id = $1' INTO v_pt_before USING c_sale_id;
    IF v_pt_before IS NOT NULL AND v_pt_before <> c_old_total THEN
      RAISE EXCEPTION 'ABORTADO [venda]: products_total é %, esperado % ou NULL.', v_pt_before, c_old_total;
    END IF;
  END IF;

  v_sale_before  := to_jsonb(v_sale);
  v_pay_before   := to_jsonb(v_pay);
  SELECT jsonb_agg(to_jsonb(si) ORDER BY si.id) INTO v_items_before FROM public.sale_items si WHERE si.sale_id = c_sale_id;
  SELECT jsonb_agg(to_jsonb(si) ORDER BY si.id) INTO v_kept_before  FROM public.sale_items si WHERE si.sale_id = c_sale_id AND si.id <> ALL (c_rm_ids);
  SELECT jsonb_agg(to_jsonb(si) ORDER BY si.id) INTO v_removed      FROM public.sale_items si WHERE si.id = ANY (c_rm_ids);
  SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) INTO v_cb_sale_before FROM public.cashback_transactions c WHERE c.sale_id = c_sale_id;
  SELECT count(*) INTO v_cb_total_before FROM public.cashback_transactions;
  SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) INTO v_fin_sale_before FROM public.finance_entries f WHERE f.sale_id = c_sale_id;
  SELECT string_agg(tgenabled::text, ',') INTO v_trg_state_before FROM pg_trigger WHERE tgname = 'trg_generate_cashback' AND NOT tgisinternal;
  SELECT to_jsonb(cm) INTO v_cm_before FROM public.customer_metrics cm WHERE cm.customer_id = v_sale.customer_id;
  IF v_adjust_customer_metrics AND v_cm_before IS NULL THEN
    RAISE EXCEPTION 'ABORTADO [metricas]: cliente sem linha em customer_metrics.';
  END IF;

  -- trava e lê o saldo atual das 3 variações (mesma ordem do rpc: determinística)
  FOREACH v_pv IN ARRAY (SELECT array_agg(x ORDER BY x) FROM unnest(c_rm_pv) x) LOOP
    v_qty := NULL;
    SELECT quantity INTO v_qty FROM public.stock_balances
    WHERE product_variation_id = v_pv AND stock_location_id = c_loc FOR UPDATE;
    v_bal_before := v_bal_before || jsonb_build_object(v_pv::text, COALESCE(v_qty, 0));
  END LOOP;

  -- baseline do "livro de escritas" da transação (pg_stat_xact_user_tables)
  SELECT jsonb_object_agg(schemaname || '.' || relname, jsonb_build_array(n_tup_ins, n_tup_upd, n_tup_del))
  INTO v_base FROM pg_stat_xact_user_tables;

  -- ───────────────────────── 3. Escritas ─────────────────────────────────
  -- 3a. Estoque: +1 em cada variação, pela função oficial (trava, ledger 'adjust', bypass controlado do trigger de proteção)
  FOR v_i IN 1 .. array_length(c_rm_pv, 1) LOOP
    v_pv   := c_rm_pv[v_i];
    v_note := format('%s | venda %s (id %s) | item %s | var %s | +1 un. ao Estoque Loja: camisola cancelada pela cliente, devolução física conferida | %s',
                     c_marker, c_sale_no, c_sale_id, c_rm_ids[v_i], v_pv, v_reason);
    v_res := public.rpc_stock_adjust(v_pv, 1, c_marker, v_note, v_operator, c_loc);
    IF (v_res ->> 'delta')::int <> 1
       OR (v_res ->> 'previous_quantity')::int <> (v_bal_before ->> v_pv::text)::int
       OR (v_res ->> 'new_quantity')::int      <> (v_bal_before ->> v_pv::text)::int + 1
       OR (v_res ->> 'location_id')::int <> c_loc THEN
      RAISE EXCEPTION 'ABORTADO [estoque]: retorno inesperado de rpc_stock_adjust para a variação %: %', v_pv, v_res;
    END IF;
  END LOOP;

  -- 3b. Remove os 3 itens (histórico: snapshot completo vai para audit_logs abaixo)
  DELETE FROM public.sale_items WHERE sale_id = c_sale_id AND id = ANY (c_rm_ids);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 3 THEN RAISE EXCEPTION 'ABORTADO [itens]: DELETE removeu % linhas, esperado 3.', v_n; END IF;

  -- 3c. Totais da venda (preços dos 6 itens não são tocados)
  EXECUTE format($u$
    UPDATE public.sales
       SET subtotal = %1$L::numeric, total = %1$L::numeric %2$s,
           notes = COALESCE(notes || E'\n', '') || %3$L
     WHERE id = %4$L::int AND subtotal = %5$L::numeric AND total = %5$L::numeric
  $u$, c_new_total,
       CASE WHEN v_has_pt THEN format(', products_total = CASE WHEN products_total IS NULL THEN NULL ELSE %L::numeric END', c_new_total) ELSE '' END,
       format('[CORREÇÃO MANUAL %s] 3 camisolas (itens 2905/2906/2907) removidas a pedido da cliente; total R$ 424,31 → R$ 310,34; reembolso PIX de R$ 113,97 PENDENTE. Motivo: %s', v_today_br, v_reason),
       c_sale_id, c_old_total);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN RAISE EXCEPTION 'ABORTADO [venda]: UPDATE de sales afetou % linhas, esperado 1.', v_n; END IF;

  -- 3d. Pagamento: original preservado em metadata + audit_logs; net/tendered passam a refletir o líquido
  IF v_rewrite_pix_row THEN
    UPDATE public.sale_payments
       SET net_amount = c_new_total, amount_tendered = c_new_total,
           metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('correcao_venda_1269', jsonb_build_object(
             'original_net_amount', c_old_total, 'original_amount_tendered', c_old_total,
             'refund_due', c_refund, 'refund_status', 'pending',
             'motivo', v_reason, 'corrigido_em', now(), 'por', v_operator))
     WHERE id = c_pay_id AND sale_id = c_sale_id AND net_amount = c_old_total AND amount_tendered = c_old_total;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN RAISE EXCEPTION 'ABORTADO [pagamento]: UPDATE afetou % linhas, esperado 1.', v_n; END IF;
  END IF;

  -- 3e. Reembolso devido: PENDENTE (a pagar). Descrição "Devolução —" para a DRE não somar como despesa (a receita já caiu)
  IF v_register_pending_refund THEN
    INSERT INTO public.finance_entries (type, category, description, amount, reference_date, company_id, sale_id, notes, created_by, payment_status)
    VALUES ('expense', 'other_expense',
            'Devolução — reembolso PIX pendente (3 camisolas) — venda ' || c_sale_no,
            c_refund, v_today_br, v_sale.company_id, c_sale_id,
            c_marker || ' | ' || v_reason, v_operator, 'pending');
  END IF;

  -- 3f. (opcional) métricas da cliente: abate o valor líquido cancelado em dinheiro (cashback não participa: não foi usado)
  IF v_adjust_customer_metrics THEN
    UPDATE public.customer_metrics
       SET total_spent = GREATEST(total_spent - c_refund, 0),
           avg_ticket  = CASE WHEN order_count > 0 THEN GREATEST(total_spent - c_refund, 0) / order_count ELSE avg_ticket END,
           updated_at  = now()
     WHERE customer_id = v_sale.customer_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN RAISE EXCEPTION 'ABORTADO [metricas]: UPDATE afetou % linhas.', v_n; END IF;
  END IF;

  -- 3g. Auditoria (motivo, antes/depois) — dentro da mesma transação
  FOR r IN SELECT value AS item FROM jsonb_array_elements(v_removed) LOOP
    INSERT INTO public.audit_logs (user_id, user_role, action, resource, resource_id, before_data, after_data, detail, reason)
    VALUES (v_operator, v_role, 'delete', 'sale_item', (r.item ->> 'id'), r.item, NULL,
            c_marker || ' | item removido da venda ' || c_sale_no, v_reason);
  END LOOP;
  INSERT INTO public.audit_logs (user_id, user_role, action, resource, resource_id, before_data, after_data, detail, reason)
  VALUES (v_operator, v_role, 'adjust', 'sale', c_sale_id::text,
          jsonb_build_object('sale', v_sale_before, 'payment', v_pay_before, 'balances_local_1', v_bal_before, 'items_removed', v_removed),
          jsonb_build_object('total', c_new_total, 'subtotal', c_new_total, 'refund_due', c_refund, 'refund_status', 'pending',
                             'pix_row_rewritten', v_rewrite_pix_row, 'pending_refund_entry', v_register_pending_refund,
                             'customer_metrics_adjusted', v_adjust_customer_metrics),
          c_marker || ' | correção manual via SQL da venda ' || c_sale_no, v_reason);

  -- ───────────────────────── 4. Livro de escritas: nada além do esperado ─
  v_expected := jsonb_build_object(
    'public.sale_items',                 jsonb_build_array(0,0,0,0,3,3),
    'public.sales',                      jsonb_build_array(0,0,1,1,0,0),
    'public.stock_balances',             jsonb_build_array(0,3,0,3,0,0),
    'public.stock_movements',            jsonb_build_array(3,3,0,0,0,0),
    'public.stock_availability_changes', jsonb_build_array(0,100,0,100,0,0),   -- fila de sincronização de estoque p/ canais (trigger legítimo)
    'public.audit_logs',                 jsonb_build_array(4,4,0,0,0,0),            -- só as 4 linhas explícitas deste script
    'public.audit_log',                  jsonb_build_array(1,3,0,0,0,0));           -- triggers audit_sales (1) e audit_finance (0-1)
  IF v_rewrite_pix_row THEN v_expected := v_expected || jsonb_build_object('public.sale_payments', jsonb_build_array(0,0,1,1,0,0)); END IF;
  IF v_register_pending_refund THEN v_expected := v_expected || jsonb_build_object('public.finance_entries', jsonb_build_array(1,1,0,0,0,0)); END IF;
  IF v_adjust_customer_metrics THEN v_expected := v_expected || jsonb_build_object('public.customer_metrics', jsonb_build_array(0,0,1,1,0,0)); END IF;

  FOR r IN SELECT schemaname || '.' || relname AS t, n_tup_ins AS i, n_tup_upd AS u, n_tup_del AS d FROM pg_stat_xact_user_tables LOOP
    di := r.i - COALESCE((v_base -> r.t ->> 0)::bigint, 0);
    du := r.u - COALESCE((v_base -> r.t ->> 1)::bigint, 0);
    dd := r.d - COALESCE((v_base -> r.t ->> 2)::bigint, 0);
    IF di + du + dd = 0 THEN CONTINUE; END IF;
    v_e := v_expected -> r.t;
    IF v_e IS NULL THEN
      RAISE EXCEPTION 'ABORTADO [escrita inesperada]: a transação gravou em % (ins=%, upd=%, del=%) — provável trigger/dependência não previsto. NADA foi aplicado.', r.t, di, du, dd;
    END IF;
    IF di NOT BETWEEN (v_e->>0)::bigint AND (v_e->>1)::bigint
       OR du NOT BETWEEN (v_e->>2)::bigint AND (v_e->>3)::bigint
       OR dd NOT BETWEEN (v_e->>4)::bigint AND (v_e->>5)::bigint THEN
      RAISE EXCEPTION 'ABORTADO [escrita inesperada]: % fora do esperado (ins=% upd=% del=%; esperado faixa %). NADA foi aplicado.', r.t, di, du, dd, v_e;
    END IF;
  END LOOP;
  -- tabelas que PRECISAVAM ser escritas
  FOR r IN SELECT key AS t, value AS e FROM jsonb_each(v_expected) LOOP
    SELECT COALESCE(n_tup_ins,0) - COALESCE((v_base -> r.t ->> 0)::bigint,0),
           COALESCE(n_tup_upd,0) - COALESCE((v_base -> r.t ->> 1)::bigint,0),
           COALESCE(n_tup_del,0) - COALESCE((v_base -> r.t ->> 2)::bigint,0)
      INTO di, du, dd FROM pg_stat_xact_user_tables WHERE schemaname || '.' || relname = r.t;
    IF di < (r.e->>0)::bigint OR du < (r.e->>2)::bigint OR dd < (r.e->>4)::bigint THEN
      RAISE EXCEPTION 'ABORTADO [escrita ausente]: % deveria ter ins>=% upd>=% del>=% mas teve ins=% upd=% del=%.', r.t, r.e->>0, r.e->>2, r.e->>4, di, du, dd;
    END IF;
  END LOOP;
  -- stock_balances: exatamente 3 linhas tocadas (ins+upd)
  SELECT (n_tup_ins + n_tup_upd) - COALESCE((v_base -> 'public.stock_balances' ->> 0)::bigint,0) - COALESCE((v_base -> 'public.stock_balances' ->> 1)::bigint,0)
    INTO v_n FROM pg_stat_xact_user_tables WHERE schemaname = 'public' AND relname = 'stock_balances';
  IF v_n <> 3 THEN RAISE EXCEPTION 'ABORTADO [estoque]: stock_balances teve % escritas, esperado 3.', v_n; END IF;

  -- ───────────────────────── 5. Invariantes do estado final ──────────────
  -- itens: só os 6, idênticos linha a linha
  IF (SELECT jsonb_agg(to_jsonb(si) ORDER BY si.id) FROM public.sale_items si WHERE si.sale_id = c_sale_id) IS DISTINCT FROM v_kept_before THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: os 6 itens mantidos mudaram (ou há item a mais/menos).';
  END IF;
  -- venda: só subtotal/total/products_total/notes/updated_at podem diferir
  SELECT to_jsonb(s) INTO v_after_sale FROM public.sales s WHERE s.id = c_sale_id;
  IF (v_after_sale - ARRAY['subtotal','total','products_total','notes','updated_at'])
     IS DISTINCT FROM (v_sale_before - ARRAY['subtotal','total','products_total','notes','updated_at']) THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: algum outro campo de sales foi alterado (trigger?).';
  END IF;
  IF (v_after_sale ->> 'total')::numeric <> c_new_total OR (v_after_sale ->> 'subtotal')::numeric <> c_new_total THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: total/subtotal finais ≠ %.', c_new_total;
  END IF;
  -- pagamento: soma = total; demais campos intactos
  IF v_rewrite_pix_row THEN
    IF (SELECT sum(net_amount) FROM public.sale_payments WHERE sale_id = c_sale_id) <> c_new_total THEN
      RAISE EXCEPTION 'ABORTADO [invariante]: soma dos pagamentos ≠ total.';
    END IF;
    IF (SELECT to_jsonb(p) - ARRAY['net_amount','amount_tendered','metadata'] FROM public.sale_payments p WHERE p.id = c_pay_id)
       IS DISTINCT FROM (v_pay_before - ARRAY['net_amount','amount_tendered','metadata']) THEN
      RAISE EXCEPTION 'ABORTADO [invariante]: outros campos do pagamento foram alterados.';
    END IF;
  ELSIF (SELECT to_jsonb(p) FROM public.sale_payments p WHERE p.id = c_pay_id) IS DISTINCT FROM v_pay_before THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: pagamento foi alterado.';
  END IF;
  -- estoque: +1 exato por variação e 3 movimentos 'adjust' do marcador
  FOREACH v_pv IN ARRAY c_rm_pv LOOP
    SELECT quantity INTO v_qty FROM public.stock_balances WHERE product_variation_id = v_pv AND stock_location_id = c_loc;
    IF v_qty IS DISTINCT FROM (v_bal_before ->> v_pv::text)::int + 1 THEN
      RAISE EXCEPTION 'ABORTADO [invariante]: saldo da variação % = %, esperado %.', v_pv, v_qty, (v_bal_before ->> v_pv::text)::int + 1;
    END IF;
  END LOOP;
  SELECT count(*) INTO v_n FROM public.stock_movements
  WHERE reference_id = c_marker AND type = 'adjust' AND quantity = 1 AND source_location_id = c_loc
    AND new_stock = previous_stock + 1 AND product_variation_id = ANY (c_rm_pv);
  IF v_n <> 3 THEN RAISE EXCEPTION 'ABORTADO [invariante]: movimentos de ajuste = %, esperado 3.', v_n; END IF;
  -- cashback intacto + trigger no mesmo estado
  IF (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public.cashback_transactions c WHERE c.sale_id = c_sale_id) IS DISTINCT FROM v_cb_sale_before
     OR (SELECT count(*) FROM public.cashback_transactions) <> v_cb_total_before THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: cashback_transactions foi alterado.';
  END IF;
  IF (SELECT string_agg(tgenabled::text, ',') FROM pg_trigger WHERE tgname = 'trg_generate_cashback' AND NOT tgisinternal) IS DISTINCT FROM v_trg_state_before THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: o estado do trigger trg_generate_cashback mudou.';
  END IF;
  -- lançamentos financeiros pré-existentes da venda (ex.: receita 3222) intactos
  IF (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.finance_entries f
       WHERE f.sale_id = c_sale_id
         AND f.id IN (SELECT (x ->> 'id')::int FROM jsonb_array_elements(COALESCE(v_fin_sale_before, '[]'::jsonb)) x))
     IS DISTINCT FROM v_fin_sale_before THEN
    RAISE EXCEPTION 'ABORTADO [invariante]: lançamentos financeiros pré-existentes da venda foram alterados.';
  END IF;
  SELECT count(*) INTO v_n FROM public.fiscal_documents WHERE sale_id = c_sale_id;
  IF v_n <> 0 THEN RAISE EXCEPTION 'ABORTADO [invariante]: surgiu documento fiscal durante a transação.'; END IF;

  v_summary := format('venda %s: itens 9→6, total %s→%s | saldo local %s: 216 %s→%s, 1646 %s→%s, 131 %s→%s | reembolso PENDENTE %s | PIX reescrito=%s | métricas ajustadas=%s | cashback intacto (%s linhas na venda)',
    c_sale_no, c_old_total, c_new_total, c_loc,
    v_bal_before ->> '216',  (v_bal_before ->> '216')::int + 1,
    v_bal_before ->> '1646', (v_bal_before ->> '1646')::int + 1,
    v_bal_before ->> '131',  (v_bal_before ->> '131')::int + 1,
    c_refund, v_rewrite_pix_row, v_adjust_customer_metrics, jsonb_array_length(COALESCE(v_cb_sale_before, '[]'::jsonb)));

  IF NOT v_commit THEN
    RAISE EXCEPTION 'DRY-RUN CONCLUÍDO COM SUCESSO — nada foi gravado (a transação será desfeita). Execute ROLLBACK; agora. Resumo: %', v_summary;
  END IF;

  RAISE NOTICE 'OK: %', v_summary;
END
$correcao$;

-- Chega aqui SOMENTE se o bloco acima terminou sem erro e com v_commit = true.
COMMIT;
