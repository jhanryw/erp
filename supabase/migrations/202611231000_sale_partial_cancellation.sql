-- =============================================================================
-- 202611231000_sale_partial_cancellation.sql
--
-- CANCELAMENTO PARCIAL DE ITENS DE UMA VENDA (ajuste imutável, auditável).
--
-- *** NÃO APLICADA EM PRODUÇÃO. Aplicar somente com autorização, depois de
-- *** rodar docs/sql/diagnostico-cancelamento-parcial.sql e revisar. ***
--
-- Arquitetura (auditoria de 23/11/2026):
--   - A venda original NUNCA é mutada: sales / sale_items / sale_payments
--     ficam intactos. O cancelamento parcial é um DOCUMENTO DE AJUSTE
--     (sale_adjustments + sale_adjustment_items), imutável após criado.
--   - Estoque: cada item escolhe uma disposição explícita.
--       restock_now   → operador CONFIRMA que a mercadoria nunca saiu / está
--                       fisicamente disponível; volta ao(s) local(is) de ORIGEM
--                       da baixa (lido do ledger stock_movements), nunca
--                       assume Estoque Loja quando a origem é conhecida.
--       await_receipt → NÃO toca em stock_balances. Fica "aguardando
--                       recebimento" até rpc_resolve_sale_adjustment_item.
--       discard       → perda/danificado: não volta ao saldo.
--   - Financeiro: valor cancelado, reembolso devido (sale_refunds, status
--     pending) e reembolso efetivado (rpc_settle_sale_refund) são fatos
--     SEPARADOS. sale_payments nunca é alterado; nenhum reembolso é
--     inventado — nasce "pendente" e só vira "refunded" por ação explícita.
--   - Valores: rateio de desconto/acréscimo/cashback do pedido por item pelo
--     método do maior resto (centavos exatos) e proporcionalização
--     CUMULATIVA por quantidade (vários ajustes somam exatamente o valor do
--     item). Preview e execução usam a MESMA função (_partial_cancel_compute).
--   - Segurança/concorrência: lock em sales (FOR UPDATE) antes de tudo,
--     chave de idempotência UNIQUE por empresa + hash do pedido, limite
--     acumulado por item, tudo numa transação; auditoria gravada DENTRO dela.
--   - Bloqueios (V1): documento fiscal em produção (authorized/pending/
--     cancellation_failed), troca já registrada, kit, canal externo
--     (mercadolivre/shopee/nuvemshop), venda cancelada/devolvida.
--   - Triggers impedem cancelar/devolver/trocar a venda INTEIRA depois de um
--     ajuste (duplicaria a devolução de estoque). Evolução futura.
--
-- Estrutura puramente ADITIVA: nenhuma função/tabela/view existente é
-- alterada nesta migration (a DRE é estendida na migration seguinte).
-- =============================================================================


-- ─── 1. Tabelas ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.sale_adjustments (
  id                      BIGSERIAL     PRIMARY KEY,
  company_id              INT           NOT NULL REFERENCES public.companies(id),
  sale_id                 INT           NOT NULL REFERENCES public.sales(id),
  adjustment_type         TEXT          NOT NULL DEFAULT 'partial_cancel'
                            CHECK (adjustment_type IN ('partial_cancel')),
  status                  TEXT          NOT NULL DEFAULT 'completed'
                            CHECK (status IN ('completed')),
  reason                  TEXT          NOT NULL CHECK (length(btrim(reason)) >= 3),
  idempotency_key         TEXT          NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  request_hash            TEXT          NOT NULL,
  created_by              UUID          NOT NULL REFERENCES public.users(id),
  authorized_by           UUID,
  authorization_token_id  UUID,
  -- Competência do ajuste (America/Sao_Paulo) — nunca a sale_date original.
  adjustment_date         DATE          NOT NULL,
  cancelled_gross         NUMERIC(12,2) NOT NULL CHECK (cancelled_gross    >= 0),
  cancelled_discount      NUMERIC(12,2) NOT NULL CHECK (cancelled_discount >= 0),
  cancelled_surcharge     NUMERIC(12,2) NOT NULL CHECK (cancelled_surcharge >= 0),
  cancelled_effective     NUMERIC(12,2) NOT NULL CHECK (cancelled_effective >= 0),
  cashback_restored       NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (cashback_restored >= 0),
  refund_due              NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (refund_due >= 0),
  impact                  JSONB         NOT NULL,
  created_at              TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_sale_adjustments_idem UNIQUE (company_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_sale_adjustments_sale ON public.sale_adjustments (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_adjustments_company_date ON public.sale_adjustments (company_id, adjustment_date);

CREATE TABLE IF NOT EXISTS public.sale_adjustment_items (
  id                    BIGSERIAL     PRIMARY KEY,
  adjustment_id         BIGINT        NOT NULL REFERENCES public.sale_adjustments(id),
  company_id            INT           NOT NULL REFERENCES public.companies(id),
  sale_id               INT           NOT NULL REFERENCES public.sales(id),
  sale_item_id          INT           NOT NULL REFERENCES public.sale_items(id),
  product_variation_id  INT           NOT NULL REFERENCES public.product_variations(id),
  quantity              INT           NOT NULL CHECK (quantity > 0),
  unit_price            NUMERIC(10,2) NOT NULL,
  line_net              NUMERIC(12,2) NOT NULL,   -- parcela do total_price do item
  discount_share        NUMERIC(12,2) NOT NULL,   -- desconto GLOBAL do pedido rateado
  surcharge_share       NUMERIC(12,2) NOT NULL,   -- acréscimo GLOBAL do pedido rateado
  cashback_share        NUMERIC(12,2) NOT NULL,   -- cashback usado rateado (a restituir)
  effective_amount      NUMERIC(12,2) NOT NULL,   -- line_net - discount_share + surcharge_share
  unit_cost             NUMERIC(10,4) NOT NULL,
  cmv_amount            NUMERIC(12,2) NOT NULL,
  disposition           TEXT          NOT NULL
                          CHECK (disposition IN ('restock_now', 'await_receipt', 'discard')),
  stock_status          TEXT          NOT NULL
                          CHECK (stock_status IN ('restocked', 'awaiting_receipt', 'discarded')),
  condition_notes       TEXT,
  resolved_at           TIMESTAMPTZ,
  resolved_by           UUID,
  -- Competência da REVERSÃO do CMV: só quando a mercadoria volta ao saldo.
  cmv_reversed_at       DATE,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sale_adj_items_adjustment ON public.sale_adjustment_items (adjustment_id);
CREATE INDEX IF NOT EXISTS idx_sale_adj_items_sale_item  ON public.sale_adjustment_items (sale_item_id);
CREATE INDEX IF NOT EXISTS idx_sale_adj_items_awaiting
  ON public.sale_adjustment_items (company_id) WHERE stock_status = 'awaiting_receipt';

CREATE TABLE IF NOT EXISTS public.sale_adjustment_stock_moves (
  id                    BIGSERIAL     PRIMARY KEY,
  adjustment_item_id    BIGINT        NOT NULL REFERENCES public.sale_adjustment_items(id),
  stock_location_id     INT           NOT NULL REFERENCES public.stock_locations(id),
  quantity              INT           NOT NULL CHECK (quantity > 0),
  stock_movement_id     UUID,
  origin_known          BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at            TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sale_adj_moves_item ON public.sale_adjustment_stock_moves (adjustment_item_id);

CREATE TABLE IF NOT EXISTS public.sale_refunds (
  id             BIGSERIAL     PRIMARY KEY,
  company_id     INT           NOT NULL REFERENCES public.companies(id),
  sale_id        INT           NOT NULL REFERENCES public.sales(id),
  adjustment_id  BIGINT        NOT NULL REFERENCES public.sale_adjustments(id),
  amount         NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  status         TEXT          NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'refunded')),
  method         TEXT          CHECK (method IN ('pix', 'cash', 'card_reversal', 'store_credit', 'other')),
  refunded_at    TIMESTAMPTZ,
  refunded_by    UUID,
  notes          TEXT,
  created_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_sale_refunds_adjustment UNIQUE (adjustment_id),
  CONSTRAINT sale_refunds_settled_complete
    CHECK (status = 'pending' OR (method IS NOT NULL AND refunded_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_sale_refunds_sale ON public.sale_refunds (sale_id);
CREATE INDEX IF NOT EXISTS idx_sale_refunds_pending ON public.sale_refunds (company_id) WHERE status = 'pending';

-- Acesso só pelo backend (service_role), como authorization_tokens/fiscal_documents.
ALTER TABLE public.sale_adjustments           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_adjustment_items      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_adjustment_stock_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_refunds               ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sale_adjustments, public.sale_adjustment_items,
              public.sale_adjustment_stock_moves, public.sale_refunds
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.sale_adjustments, public.sale_adjustment_items,
             public.sale_adjustment_stock_moves, public.sale_refunds TO service_role;
GRANT USAGE, SELECT ON SEQUENCE
  public.sale_adjustments_id_seq, public.sale_adjustment_items_id_seq,
  public.sale_adjustment_stock_moves_id_seq, public.sale_refunds_id_seq TO service_role;


-- ─── 2. Imutabilidade (sem apagar / sem reescrever histórico) ───────────────

CREATE OR REPLACE FUNCTION public.fn_sale_adjustments_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Ajustes de venda são imutáveis: % não pode ser apagado.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_TABLE_NAME = 'sale_adjustments' THEN
    -- Única escrita permitida: preencher `impact` UMA vez (placeholder '{}'
    -- gravado no INSERT; o resultado final só é conhecido ao fim da RPC).
    IF OLD.impact = '{}'::jsonb
       AND (to_jsonb(NEW) - 'impact') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'impact') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Ajustes de venda são imutáveis: % não pode ser alterado.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_TABLE_NAME = 'sale_adjustment_stock_moves' THEN
    RAISE EXCEPTION 'Ajustes de venda são imutáveis: % não pode ser alterado.', TG_TABLE_NAME
      USING ERRCODE = 'P0001';
  END IF;

  IF TG_TABLE_NAME = 'sale_adjustment_items' THEN
    IF (to_jsonb(NEW) - ARRAY['stock_status','resolved_at','resolved_by','condition_notes','cmv_reversed_at'])
       IS DISTINCT FROM
       (to_jsonb(OLD) - ARRAY['stock_status','resolved_at','resolved_by','condition_notes','cmv_reversed_at']) THEN
      RAISE EXCEPTION 'Item de ajuste: só o desfecho do estoque pode ser atualizado.' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.stock_status IS DISTINCT FROM OLD.stock_status AND OLD.stock_status <> 'awaiting_receipt' THEN
      RAISE EXCEPTION 'Item de ajuste já resolvido (%) — não pode mudar de estado.', OLD.stock_status
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'sale_refunds' THEN
    IF NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.sale_id IS DISTINCT FROM OLD.sale_id
       OR NEW.adjustment_id IS DISTINCT FROM OLD.adjustment_id
       OR NEW.company_id IS DISTINCT FROM OLD.company_id THEN
      RAISE EXCEPTION 'Reembolso: valor e vínculos são imutáveis.' USING ERRCODE = 'P0001';
    END IF;
    IF OLD.status = 'refunded' THEN
      RAISE EXCEPTION 'Reembolso já efetivado — não pode ser alterado.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sale_adjustments_immutable ON public.sale_adjustments;
CREATE TRIGGER trg_sale_adjustments_immutable
  BEFORE UPDATE OR DELETE ON public.sale_adjustments
  FOR EACH ROW EXECUTE FUNCTION public.fn_sale_adjustments_immutable();

DROP TRIGGER IF EXISTS trg_sale_adjustment_items_immutable ON public.sale_adjustment_items;
CREATE TRIGGER trg_sale_adjustment_items_immutable
  BEFORE UPDATE OR DELETE ON public.sale_adjustment_items
  FOR EACH ROW EXECUTE FUNCTION public.fn_sale_adjustments_immutable();

DROP TRIGGER IF EXISTS trg_sale_adjustment_moves_immutable ON public.sale_adjustment_stock_moves;
CREATE TRIGGER trg_sale_adjustment_moves_immutable
  BEFORE UPDATE OR DELETE ON public.sale_adjustment_stock_moves
  FOR EACH ROW EXECUTE FUNCTION public.fn_sale_adjustments_immutable();

DROP TRIGGER IF EXISTS trg_sale_refunds_immutable ON public.sale_refunds;
CREATE TRIGGER trg_sale_refunds_immutable
  BEFORE UPDATE OR DELETE ON public.sale_refunds
  FOR EACH ROW EXECUTE FUNCTION public.fn_sale_adjustments_immutable();


-- ─── 3. Proteção da venda inteira após um ajuste (evita devolver 2x) ────────
-- rpc_cancel_sale / rpc_return_sale / rpc_process_exchange restauram TODAS as
-- unidades de sale_items. Depois de um cancelamento parcial isso duplicaria
-- o estoque. Triggers (em vez de reescrever 3 RPCs grandes) barram a operação.

CREATE OR REPLACE FUNCTION public.fn_block_sale_ops_after_adjustment()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_sale_id int;
BEGIN
  IF TG_TABLE_NAME = 'sales' THEN
    IF NEW.status IN ('cancelled', 'returned') AND OLD.status IS DISTINCT FROM NEW.status THEN
      v_sale_id := NEW.id;
    ELSE
      RETURN NEW;
    END IF;
  ELSE
    v_sale_id := NEW.original_sale_id;
  END IF;

  IF EXISTS (SELECT 1 FROM sale_adjustments WHERE sale_id = v_sale_id) THEN
    RAISE EXCEPTION 'Venda #% possui cancelamento parcial registrado — cancelamento, devolução ou troca da venda inteira não é permitido (duplicaria a devolução de estoque).', v_sale_id
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_sale_status_after_adjustment ON public.sales;
CREATE TRIGGER trg_block_sale_status_after_adjustment
  BEFORE UPDATE OF status ON public.sales
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_sale_ops_after_adjustment();

DROP TRIGGER IF EXISTS trg_block_exchange_after_adjustment ON public.exchanges;
CREATE TRIGGER trg_block_exchange_after_adjustment
  BEFORE INSERT ON public.exchanges
  FOR EACH ROW EXECUTE FUNCTION public.fn_block_sale_ops_after_adjustment();


-- ─── 4. Helpers puros ───────────────────────────────────────────────────────

-- Rateio proporcional em CENTAVOS pelo método do maior resto (Hare-Niemeyer):
-- a soma dos valores devolvidos é SEMPRE exatamente p_total. Pesos todos zero
-- → partes iguais. p_total deve ser >= 0.
CREATE OR REPLACE FUNCTION public.fn_alloc_proportional(
  p_total   numeric,
  p_ids     bigint[],
  p_weights numeric[]
)
RETURNS TABLE (item_id bigint, amount numeric)
LANGUAGE plpgsql IMMUTABLE SET search_path = public AS $$
DECLARE
  v_cents bigint;
  v_wsum  numeric;
BEGIN
  IF COALESCE(array_length(p_ids, 1), 0) = 0 THEN
    RETURN;
  END IF;
  v_cents := ROUND(COALESCE(p_total, 0) * 100)::bigint;
  SELECT COALESCE(SUM(w), 0) INTO v_wsum FROM unnest(p_weights) AS w;

  RETURN QUERY
  WITH src AS (
    SELECT t.i AS iid, CASE WHEN v_wsum > 0 THEN t.w ELSE 1 END AS w, t.ord
    FROM unnest(p_ids, p_weights) WITH ORDINALITY AS t(i, w, ord)
  ),
  tot AS (SELECT SUM(w) AS tw FROM src),
  raw AS (
    SELECT s.iid, s.ord, (v_cents * s.w / t.tw) AS r FROM src s, tot t
  ),
  fl AS (SELECT iid, ord, FLOOR(r) AS f, r - FLOOR(r) AS frac FROM raw),
  lft AS (SELECT v_cents - SUM(f) AS n FROM fl),
  ranked AS (
    SELECT iid, ord, f, ROW_NUMBER() OVER (ORDER BY frac DESC, ord ASC) AS rk FROM fl
  )
  SELECT ranked.iid,
         ((ranked.f + CASE WHEN ranked.rk <= (SELECT n FROM lft) THEN 1 ELSE 0 END) / 100.0)::numeric
  FROM ranked
  ORDER BY ranked.ord;
END;
$$;

-- Parcela acumulada proporcional por quantidade (2 casas). Diferença entre
-- dois pontos acumulados = valor do ajuste → vários ajustes somam exato.
CREATE OR REPLACE FUNCTION public.fn_pc_cum(p_value numeric, p_qty int, p_total_qty int)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT ROUND(COALESCE(p_value, 0) * p_qty / NULLIF(p_total_qty, 0), 2)
$$;


-- ─── 5. Plano de retorno ao estoque (origem real da baixa) ──────────────────
-- Lê o ledger: quanto saiu de cada local naquela venda para a variação,
-- menos o que já voltou por ajustes anteriores, menos o já "reservado" no
-- mesmo cálculo (p_used). Excedente/sem ledger → Estoque Loja (origin=false).

CREATE OR REPLACE FUNCTION public._pc_plan_restock(
  p_company_id int,
  p_sale_id    int,
  p_pvid       int,
  p_qty        int,
  p_used       jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_row    record;
  v_left   int := p_qty;
  v_take   int;
  v_plan   jsonb := '[]'::jsonb;
  v_main   int;
BEGIN
  FOR v_row IN
    SELECT o.loc, o.sold - COALESCE(rs.q, 0) - COALESCE((p_used ->> o.loc::text)::int, 0) AS rem
    FROM (
      SELECT sm.source_location_id AS loc, SUM(-sm.quantity)::int AS sold
      FROM stock_movements sm
      WHERE sm.reference_id = p_sale_id::text
        AND sm.product_variation_id = p_pvid
        AND sm.type = 'sale'
        AND sm.source_location_id IS NOT NULL
      GROUP BY sm.source_location_id
    ) o
    LEFT JOIN (
      SELECT m.stock_location_id AS loc, SUM(m.quantity)::int AS q
      FROM sale_adjustment_stock_moves m
      JOIN sale_adjustment_items i ON i.id = m.adjustment_item_id
      WHERE i.sale_id = p_sale_id AND i.product_variation_id = p_pvid
      GROUP BY m.stock_location_id
    ) rs ON rs.loc = o.loc
    ORDER BY o.loc
  LOOP
    EXIT WHEN v_left <= 0;
    v_take := LEAST(v_left, GREATEST(v_row.rem, 0));
    IF v_take > 0 THEN
      v_plan := v_plan || jsonb_build_object(
        'location_id', v_row.loc,
        'location_name', (SELECT name FROM stock_locations WHERE id = v_row.loc),
        'quantity', v_take, 'origin', true);
      v_left := v_left - v_take;
    END IF;
  END LOOP;

  IF v_left > 0 THEN
    v_main := public.fn_main_store_id(p_company_id);
    v_plan := v_plan || jsonb_build_object(
      'location_id', v_main,
      'location_name', (SELECT name FROM stock_locations WHERE id = v_main),
      'quantity', v_left, 'origin', false);
  END IF;
  RETURN v_plan;
END;
$$;


-- ─── 6. Cálculo único (preview == execução) ─────────────────────────────────

CREATE OR REPLACE FUNCTION public._partial_cancel_compute(
  p_sale_id int,
  p_items   jsonb
)
RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_sale        record;
  v_blockers    jsonb := '[]'::jsonb;
  v_warnings    jsonb := '[]'::jsonb;
  v_lines       jsonb := '[]'::jsonb;
  v_cb_eff      numeric;
  v_l           record;
  v_used        jsonb := '{}'::jsonb;
  v_plan        jsonb;
  v_prev_used   jsonb;
  v_a           jsonb;
  v_has_ship_left boolean;
  v_doc         record;
  v_fiscal_hml  int;
  v_pay_sum     numeric;
  v_pay_rows    int;
  v_earned      numeric;
  v_n_items     int;
  v_bad         int;
  v_dup         int;

  -- por linha
  n_net numeric; n_disc numeric; n_sur numeric; n_eff numeric; n_cb numeric; n_cmv numeric;
  c_eff_new numeric; c_eff_prev numeric; c_cb_new numeric; c_cb_prev numeric;
  kept_eff numeric; cb_cum_total numeric;

  -- totais
  t_gross numeric := 0; t_disc numeric := 0; t_sur numeric := 0; t_eff numeric := 0;
  t_cb numeric := 0; t_cmv numeric := 0; t_units int := 0;
  u_now int := 0; u_wait int := 0; u_disc int := 0;
  k_products numeric := 0; k_cb_cum numeric := 0;
  v_refund numeric := 0; v_new_net numeric; v_remaining_units int := 0;
  v_ship_open text;
BEGIN
  SELECT s.id, s.sale_number, s.status, s.company_id, s.customer_id, s.subtotal,
         COALESCE(s.discount_amount, 0) AS discount_amount,
         COALESCE(s.surcharge_amount, 0) AS surcharge_amount,
         COALESCE(s.shipping_charged, 0) AS shipping_charged,
         s.total, s.sales_channel
  INTO v_sale FROM sales s WHERE s.id = p_sale_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('blockers',
      jsonb_build_array(jsonb_build_object('code','sale_not_found','message','Venda não encontrada.')),
      'warnings','[]'::jsonb,'lines','[]'::jsonb,'totals','{}'::jsonb);
  END IF;

  -- ── Bloqueios da venda ──────────────────────────────────────────────────
  IF v_sale.status IN ('cancelled', 'returned') THEN
    v_blockers := v_blockers || jsonb_build_object('code','sale_terminal',
      'message','Venda ' || v_sale.sale_number || ' está ' ||
        CASE WHEN v_sale.status = 'cancelled' THEN 'cancelada' ELSE 'devolvida' END || '.');
  END IF;

  IF v_sale.sales_channel IN ('mercadolivre', 'shopee', 'nuvemshop') THEN
    v_blockers := v_blockers || jsonb_build_object('code','external_channel',
      'message','Venda de canal externo (' || v_sale.sales_channel || ') — o cancelamento parcial deve ser tratado no canal.');
  END IF;

  IF EXISTS (SELECT 1 FROM exchanges WHERE original_sale_id = p_sale_id AND status = 'completed') THEN
    v_blockers := v_blockers || jsonb_build_object('code','has_exchange',
      'message','A venda já teve itens trocados — cancelamento parcial não é permitido junto com troca (V1).');
  END IF;

  FOR v_doc IN
    SELECT document_type, number, series, status
    FROM fiscal_documents
    WHERE sale_id = p_sale_id AND environment = 'producao'
      AND status IN ('authorized', 'pending', 'cancellation_failed')
  LOOP
    v_blockers := v_blockers || jsonb_build_object('code','fiscal_document_active',
      'message', 'Existe ' || CASE WHEN v_doc.document_type = 'nfce' THEN 'NFC-e' ELSE 'NF-e' END ||
        ' (' || v_doc.status || ')' ||
        CASE WHEN v_doc.number IS NOT NULL THEN ' nº ' || v_doc.number || '/' || COALESCE(v_doc.series,'') ELSE '' END ||
        ' em produção. Defina o procedimento fiscal (cancelamento dentro do prazo, devolução/nota de entrada) com o contador ANTES de cancelar itens. Nada foi alterado.');
  END LOOP;

  SELECT COUNT(*) INTO v_fiscal_hml FROM fiscal_documents
  WHERE sale_id = p_sale_id AND environment = 'homologacao' AND status = 'authorized';
  IF v_fiscal_hml > 0 THEN
    v_warnings := v_warnings || jsonb_build_object('code','fiscal_homologacao',
      'message','Há documento fiscal autorizado em HOMOLOGAÇÃO (sem valor fiscal). Não bloqueia.');
  END IF;

  IF v_sale.status = 'pending' THEN
    v_warnings := v_warnings || jsonb_build_object('code','sale_pending_no_refund',
      'message','Venda pendente: não há pagamento confirmado, nenhum reembolso será gerado.');
  END IF;

  -- ── Payload ─────────────────────────────────────────────────────────────
  SELECT COUNT(*) INTO v_n_items FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb));
  IF v_n_items = 0 THEN
    v_blockers := v_blockers || jsonb_build_object('code','no_items','message','Selecione ao menos um item.');
  END IF;

  SELECT COUNT(*) INTO v_bad
  FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) e
  WHERE NOT EXISTS (SELECT 1 FROM sale_items si WHERE si.id = (e ->> 'sale_item_id')::int AND si.sale_id = p_sale_id);
  IF v_bad > 0 THEN
    v_blockers := v_blockers || jsonb_build_object('code','item_not_in_sale','message','Item informado não pertence à venda.');
  END IF;

  SELECT COUNT(*) INTO v_dup FROM (
    SELECT (e ->> 'sale_item_id') FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) e
    GROUP BY 1 HAVING COUNT(*) > 1) d;
  IF v_dup > 0 THEN
    v_blockers := v_blockers || jsonb_build_object('code','duplicate_item','message','Item repetido na seleção.');
  END IF;

  -- cashback efetivo = bruto - total (robusto a sales.cashback_used bruto)
  v_cb_eff := GREATEST(ROUND(
    COALESCE(v_sale.subtotal,0) - v_sale.discount_amount + v_sale.surcharge_amount
    + v_sale.shipping_charged - v_sale.total, 2), 0);

  -- ── Linhas (todas as linhas da venda: rateios dependem do conjunto) ─────
  FOR v_l IN
    WITH li AS (
      SELECT si.id, si.product_variation_id AS pvid, si.quantity AS qty, si.unit_price,
             COALESCE(si.unit_cost, 0) AS unit_cost, si.total_price
      FROM sale_items si WHERE si.sale_id = p_sale_id
    ),
    agg AS (
      SELECT array_agg(id::bigint ORDER BY id) AS ids, array_agg(total_price ORDER BY id) AS ws FROM li
    ),
    d AS (SELECT a.item_id, a.amount FROM agg, public.fn_alloc_proportional(v_sale.discount_amount,  agg.ids, agg.ws) a),
    s AS (SELECT a.item_id, a.amount FROM agg, public.fn_alloc_proportional(v_sale.surcharge_amount, agg.ids, agg.ws) a),
    c AS (SELECT a.item_id, a.amount FROM agg, public.fn_alloc_proportional(v_cb_eff,                agg.ids, agg.ws) a)
    SELECT li.*, d.amount AS dsh, s.amount AS ssh, c.amount AS csh,
           COALESCE(pa.q, 0)::int AS qprev,
           COALESCE(sel.q, 0)::int AS qsel,
           sel.disp, p.name AS product_name, pv.sku_variation,
           (p.product_kind = 'kit'
            OR EXISTS (SELECT 1 FROM sale_item_components sic WHERE sic.sale_item_id = li.id)) AS is_kit
    FROM li
    JOIN d ON d.item_id = li.id
    JOIN s ON s.item_id = li.id
    JOIN c ON c.item_id = li.id
    LEFT JOIN (SELECT sale_item_id, SUM(quantity) AS q FROM sale_adjustment_items
               WHERE sale_id = p_sale_id GROUP BY sale_item_id) pa ON pa.sale_item_id = li.id
    LEFT JOIN (SELECT (e ->> 'sale_item_id')::int AS id,
                      SUM((e ->> 'quantity')::int) AS q, MAX(e ->> 'disposition') AS disp
               FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) e GROUP BY 1) sel ON sel.id = li.id
    JOIN product_variations pv ON pv.id = li.pvid
    JOIN products p ON p.id = pv.product_id
    ORDER BY li.id
  LOOP
    -- validações por linha selecionada
    IF v_l.qsel > 0 THEN
      IF v_l.disp IS NULL OR v_l.disp NOT IN ('restock_now','await_receipt','discard') THEN
        v_blockers := v_blockers || jsonb_build_object('code','invalid_disposition',
          'message','Informe o destino do estoque (retornar agora / aguardar recebimento / descartar) para o item ' || v_l.sku_variation || '.');
      END IF;
      IF v_l.is_kit THEN
        v_blockers := v_blockers || jsonb_build_object('code','kit_not_supported',
          'message','Item de kit (' || v_l.sku_variation || ') não é suportado no cancelamento parcial (V1).');
      END IF;
      IF v_l.qsel > v_l.qty - v_l.qprev THEN
        v_blockers := v_blockers || jsonb_build_object('code','quantity_exceeds',
          'message','Quantidade (' || v_l.qsel || ') excede o disponível para cancelar (' || (v_l.qty - v_l.qprev) || ') no item ' || v_l.sku_variation || '.');
      END IF;
    END IF;

    -- valores acumulados (antes / depois deste ajuste)
    n_net  := fn_pc_cum(v_l.total_price, v_l.qprev + v_l.qsel, v_l.qty) - fn_pc_cum(v_l.total_price, v_l.qprev, v_l.qty);
    n_disc := fn_pc_cum(v_l.dsh,         v_l.qprev + v_l.qsel, v_l.qty) - fn_pc_cum(v_l.dsh,         v_l.qprev, v_l.qty);
    n_sur  := fn_pc_cum(v_l.ssh,         v_l.qprev + v_l.qsel, v_l.qty) - fn_pc_cum(v_l.ssh,         v_l.qprev, v_l.qty);
    c_eff_new  := fn_pc_cum(v_l.total_price, v_l.qprev + v_l.qsel, v_l.qty) - fn_pc_cum(v_l.dsh, v_l.qprev + v_l.qsel, v_l.qty) + fn_pc_cum(v_l.ssh, v_l.qprev + v_l.qsel, v_l.qty);
    c_eff_prev := fn_pc_cum(v_l.total_price, v_l.qprev, v_l.qty)             - fn_pc_cum(v_l.dsh, v_l.qprev, v_l.qty)             + fn_pc_cum(v_l.ssh, v_l.qprev, v_l.qty);
    n_eff  := c_eff_new - c_eff_prev;
    c_cb_new  := LEAST(fn_pc_cum(v_l.csh, v_l.qprev + v_l.qsel, v_l.qty), c_eff_new);
    c_cb_prev := LEAST(fn_pc_cum(v_l.csh, v_l.qprev,            v_l.qty), c_eff_prev);
    n_cb   := c_cb_new - c_cb_prev;
    n_cmv  := ROUND(v_l.unit_cost * v_l.qsel, 2);
    kept_eff := (v_l.total_price - v_l.dsh + v_l.ssh) - c_eff_new;
    cb_cum_total := c_cb_new;

    t_gross := t_gross + n_net; t_disc := t_disc + n_disc; t_sur := t_sur + n_sur;
    t_eff := t_eff + n_eff; t_cb := t_cb + n_cb; t_cmv := t_cmv + n_cmv; t_units := t_units + v_l.qsel;
    k_products := k_products + kept_eff; k_cb_cum := k_cb_cum + cb_cum_total;
    v_remaining_units := v_remaining_units + (v_l.qty - v_l.qprev - v_l.qsel);

    -- destino do estoque
    v_plan := '[]'::jsonb;
    IF v_l.qsel > 0 THEN
      IF v_l.disp = 'restock_now' THEN
        u_now := u_now + v_l.qsel;
        SELECT COUNT(*) > 0 INTO v_has_ship_left FROM shipments sh
        WHERE sh.order_id = p_sale_id AND sh.status IN ('saiu_entrega','entregue','nao_entregue','retirado');
        IF v_has_ship_left THEN
          v_blockers := v_blockers || jsonb_build_object('code','restock_goods_left',
            'message','A mercadoria já saiu (envio em andamento/entregue/retirado) — não confirme "retornar agora"; use "aguardar recebimento".');
        END IF;
        v_prev_used := COALESCE(v_used -> v_l.pvid::text, '{}'::jsonb);
        v_plan := public._pc_plan_restock(v_sale.company_id, p_sale_id, v_l.pvid, v_l.qsel, v_prev_used);
        FOR v_a IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
          IF (v_a ->> 'location_id') IS NULL THEN
            v_blockers := v_blockers || jsonb_build_object('code','no_main_store','message','Empresa sem local de estoque principal configurado.');
          ELSE
            v_prev_used := jsonb_set(v_prev_used, ARRAY[v_a ->> 'location_id'],
              to_jsonb(COALESCE((v_prev_used ->> (v_a ->> 'location_id'))::int, 0) + (v_a ->> 'quantity')::int));
            IF NOT (v_a ->> 'origin')::boolean THEN
              v_warnings := v_warnings || jsonb_build_object('code','origin_unknown',
                'message','Origem da baixa não identificada para ' || v_l.sku_variation || ' — retorno ao Estoque Loja.');
            END IF;
          END IF;
        END LOOP;
        v_used := jsonb_set(v_used, ARRAY[v_l.pvid::text], v_prev_used, true);
      ELSIF v_l.disp = 'await_receipt' THEN
        u_wait := u_wait + v_l.qsel;
      ELSIF v_l.disp = 'discard' THEN
        u_disc := u_disc + v_l.qsel;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_object(
      'sale_item_id', v_l.id, 'product_variation_id', v_l.pvid,
      'sku', v_l.sku_variation, 'product_name', v_l.product_name,
      'quantity_sold', v_l.qty, 'quantity_already_cancelled', v_l.qprev,
      'quantity_cancel', v_l.qsel,
      'quantity_remaining_after', v_l.qty - v_l.qprev - v_l.qsel,
      'unit_price', v_l.unit_price, 'unit_cost', v_l.unit_cost,
      'line_net_cancel', n_net, 'discount_share_cancel', n_disc, 'surcharge_share_cancel', n_sur,
      'effective_cancel', n_eff, 'cashback_cancel', n_cb, 'cmv_cancel', n_cmv,
      'kept_effective', kept_eff,
      'disposition', v_l.disp, 'restock_plan', v_plan, 'is_kit', v_l.is_kit);
  END LOOP;

  IF v_n_items > 0 AND t_units = 0 AND v_bad = 0 THEN
    v_blockers := v_blockers || jsonb_build_object('code','no_quantity','message','Informe quantidade maior que zero.');
  END IF;

  IF t_units > 0 AND v_remaining_units = 0 THEN
    v_blockers := v_blockers || jsonb_build_object('code','cancels_everything',
      'message','Isto cancelaria TODAS as unidades restantes. Use o cancelamento da venda inteira (se não houver ajuste anterior) — o cancelamento parcial deve manter ao menos uma unidade.');
  END IF;

  -- ── Financeiro ──────────────────────────────────────────────────────────
  IF v_sale.status <> 'pending' THEN
    v_refund := GREATEST(t_eff - t_cb, 0);
  END IF;
  v_new_net := ROUND(k_products + v_sale.shipping_charged - (v_cb_eff - k_cb_cum), 2);

  SELECT COALESCE(SUM(net_amount), 0), COUNT(*) INTO v_pay_sum, v_pay_rows
  FROM sale_payments WHERE sale_id = p_sale_id;
  IF v_sale.status <> 'pending' THEN
    IF v_pay_rows = 0 THEN
      v_warnings := v_warnings || jsonb_build_object('code','no_payment_rows',
        'message','Nenhum pagamento detalhado (sale_payments) registrado nesta venda — confirme manualmente o que foi pago antes de reembolsar.');
    ELSIF ABS(v_pay_sum - v_sale.total) > 0.01 THEN
      v_warnings := v_warnings || jsonb_build_object('code','payments_total_mismatch',
        'message','Soma dos pagamentos (R$ ' || v_pay_sum || ') difere do total da venda (R$ ' || v_sale.total || ').');
    END IF;
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_earned FROM cashback_transactions
  WHERE sale_id = p_sale_id AND type = 'earn' AND status IN ('pending', 'available') AND exchange_id IS NULL
    AND reverse_reason IS NULL;
  IF v_earned > 0 AND t_units > 0 THEN
    v_warnings := v_warnings || jsonb_build_object('code','cashback_earned_review',
      'message','A venda gerou R$ ' || v_earned || ' de cashback. O cashback ganho NÃO é ajustado automaticamente — revise manualmente.');
  END IF;

  -- Envio/retirada em aberto: o ERP NÃO altera `shipments`; os itens mantidos
  -- continuam a ser entregues/retirados, o operador deve conferir o romaneio.
  IF t_units > 0 THEN
    SELECT string_agg(DISTINCT sh.status, ', ') INTO v_ship_open FROM shipments sh
    WHERE sh.order_id = p_sale_id AND sh.status NOT IN ('entregue', 'retirado', 'cancelado', 'nao_entregue');
    IF v_ship_open IS NOT NULL THEN
      v_warnings := v_warnings || jsonb_build_object('code','shipment_open',
        'message','Há envio/retirada em aberto (' || v_ship_open || '). O envio NÃO é alterado pelo ERP: confira se o pacote/retirada separado ainda contém os itens cancelados.');
    END IF;
  END IF;

  IF v_refund > 0 THEN
    v_warnings := v_warnings || jsonb_build_object('code','refund_pending',
      'message','Reembolso de R$ ' || v_refund || ' ficará PENDENTE até a baixa manual (forma de devolução). O pagamento original permanece registrado.');
  END IF;
  IF u_wait > 0 THEN
    v_warnings := v_warnings || jsonb_build_object('code','awaiting_receipt',
      'message', u_wait || ' unidade(s) aguardam recebimento: só voltam ao estoque após confirmação da condição física.');
  END IF;

  RETURN jsonb_build_object(
    'sale', jsonb_build_object('id', v_sale.id, 'sale_number', v_sale.sale_number, 'status', v_sale.status,
      'company_id', v_sale.company_id, 'customer_id', v_sale.customer_id,
      'total', v_sale.total, 'shipping_charged', v_sale.shipping_charged),
    'lines', v_lines,
    'totals', jsonb_build_object(
      'units_cancelled', t_units,
      'units_restock_now', u_now, 'units_await_receipt', u_wait, 'units_discard', u_disc,
      'cancelled_gross', t_gross, 'cancelled_discount', t_disc, 'cancelled_surcharge', t_sur,
      'cancelled_effective', t_eff, 'cashback_restored', t_cb, 'refund_due', v_refund,
      'cmv_cancelled', t_cmv,
      'kept_products_effective', ROUND(k_products, 2),
      'original_total', v_sale.total, 'new_net_total', v_new_net,
      'remaining_units', v_remaining_units),
    'blockers', v_blockers,
    'warnings', v_warnings,
    'can_execute', (jsonb_array_length(v_blockers) = 0));
END;
$$;


-- ─── 7. Preview (somente leitura) ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.rpc_preview_partial_cancel(
  p_sale_id int,
  p_user_id uuid,
  p_items   jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_company int;
  v_sale_company int;
BEGIN
  SELECT company_id INTO v_company FROM users WHERE id = p_user_id;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a uma empresa.' USING ERRCODE = 'P0001';
  END IF;
  SELECT company_id INTO v_sale_company FROM sales WHERE id = p_sale_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Venda #% não encontrada.', p_sale_id USING ERRCODE = 'P0001';
  END IF;
  IF v_sale_company IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = 'P0001';
  END IF;
  RETURN public._partial_cancel_compute(p_sale_id, p_items);
END;
$$;


-- ─── 8. Aplicar retorno ao estoque de um item de ajuste ─────────────────────

CREATE OR REPLACE FUNCTION public._pc_apply_restock(
  p_adjustment_item_id bigint,
  p_user_id            uuid,
  p_note               text
)
RETURNS int[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_item  record;
  v_plan  jsonb;
  v_a     jsonb;
  v_loc   int;
  v_q     int;
  v_prev  int;
  v_mov   uuid;
  v_pid   int;
BEGIN
  PERFORM set_config('app.stock_rpc', '1', true);

  SELECT * INTO v_item FROM sale_adjustment_items WHERE id = p_adjustment_item_id;
  SELECT product_id INTO v_pid FROM product_variations WHERE id = v_item.product_variation_id;

  v_plan := public._pc_plan_restock(v_item.company_id, v_item.sale_id, v_item.product_variation_id, v_item.quantity, '{}'::jsonb);

  FOR v_a IN SELECT value FROM jsonb_array_elements(v_plan) LOOP
    v_loc := (v_a ->> 'location_id')::int;
    v_q   := (v_a ->> 'quantity')::int;
    IF v_loc IS NULL THEN
      RAISE EXCEPTION 'Empresa % sem local de estoque principal configurado.', v_item.company_id USING ERRCODE = 'P0001';
    END IF;

    v_prev := NULL;
    SELECT quantity INTO v_prev FROM stock_balances
    WHERE product_variation_id = v_item.product_variation_id AND stock_location_id = v_loc
    FOR UPDATE;
    v_prev := COALESCE(v_prev, 0);

    INSERT INTO stock_balances (product_variation_id, stock_location_id, quantity, last_updated)
    VALUES (v_item.product_variation_id, v_loc, v_q, NOW())
    ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE
      SET quantity = stock_balances.quantity + v_q, last_updated = NOW();

    INSERT INTO stock_movements (
      product_variation_id, product_id, type, quantity, previous_stock, new_stock,
      unit_cost, reference_id, company_id, source_location_id,
      movement_type, reference_type, created_by, notes
    ) VALUES (
      v_item.product_variation_id, v_pid, 'return', v_q, v_prev, v_prev + v_q,
      v_item.unit_cost, v_item.sale_id::text, v_item.company_id, v_loc,
      'cancel_partial', 'sale_adjustment', p_user_id,
      'Ajuste #' || v_item.adjustment_id || ' item #' || v_item.id || ' — ' || p_note
    ) RETURNING id INTO v_mov;

    INSERT INTO sale_adjustment_stock_moves (adjustment_item_id, stock_location_id, quantity, stock_movement_id, origin_known)
    VALUES (v_item.id, v_loc, v_q, v_mov, (v_a ->> 'origin')::boolean);
  END LOOP;

  RETURN ARRAY[v_item.product_variation_id];
END;
$$;


-- ─── 9. Execução ────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.rpc_partial_cancel_sale(
  p_sale_id                int,
  p_user_id                uuid,
  p_items                  jsonb,
  p_reason                 text,
  p_idempotency_key        text,
  p_authorized_by          uuid DEFAULT NULL,
  p_authorization_token_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sale      record;
  v_company   int;
  v_role      text;
  v_hash      text;
  v_existing  record;
  v_calc      jsonb;
  v_tot       jsonb;
  v_adj_id    bigint;
  v_line      jsonb;
  v_item_id   bigint;
  v_status    text;
  v_changed   int[] := '{}';
  v_today     date;
  v_msg       text;
  v_refund_id bigint;
  v_result    jsonb;
  v_refund    numeric;
  v_cb        numeric;
  v_items_arr jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('app.stock_rpc', '1', true);

  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) < 8 THEN
    RAISE EXCEPTION 'Chave de idempotência obrigatória (mín. 8 caracteres).' USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) < 3 THEN
    RAISE EXCEPTION 'Motivo do cancelamento é obrigatório.' USING ERRCODE = 'P0001';
  END IF;

  -- 1) Lock da venda ANTES de tudo: serializa execuções concorrentes
  SELECT id, company_id, customer_id, sale_number INTO v_sale FROM sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Venda #% não encontrada.', p_sale_id USING ERRCODE = 'P0001';
  END IF;

  SELECT company_id, role::text INTO v_company, v_role FROM users WHERE id = p_user_id;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a uma empresa.' USING ERRCODE = 'P0001';
  END IF;
  IF v_sale.company_id IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = 'P0001';
  END IF;

  -- 2) Idempotência: mesma chave + mesmo pedido = devolve o resultado original
  SELECT jsonb_agg(jsonb_build_object('i', (e ->> 'sale_item_id')::int, 'q', (e ->> 'quantity')::int, 'd', e ->> 'disposition')
                   ORDER BY (e ->> 'sale_item_id')::int)
  INTO v_items_arr FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) e;
  v_hash := md5(p_sale_id::text || ':' || COALESCE(v_items_arr::text, '[]'));

  SELECT * INTO v_existing FROM sale_adjustments
  WHERE company_id = v_company AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing.sale_id <> p_sale_id OR v_existing.request_hash <> v_hash THEN
      RAISE EXCEPTION 'Chave de idempotência já usada em outra operação.' USING ERRCODE = 'P0001';
    END IF;
    RETURN v_existing.impact || jsonb_build_object('replayed', true, 'adjustment_id', v_existing.id);
  END IF;

  -- 3) Cálculo (mesma função do preview) sob lock
  v_calc := public._partial_cancel_compute(p_sale_id, p_items);
  IF jsonb_array_length(v_calc -> 'blockers') > 0 THEN
    SELECT string_agg(b ->> 'message', ' | ') INTO v_msg FROM jsonb_array_elements(v_calc -> 'blockers') b;
    RAISE EXCEPTION '%', v_msg USING ERRCODE = 'P0001';
  END IF;

  v_tot   := v_calc -> 'totals';
  v_today := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_refund := (v_tot ->> 'refund_due')::numeric;
  v_cb     := (v_tot ->> 'cashback_restored')::numeric;

  INSERT INTO sale_adjustments (
    company_id, sale_id, reason, idempotency_key, request_hash, created_by,
    authorized_by, authorization_token_id, adjustment_date,
    cancelled_gross, cancelled_discount, cancelled_surcharge, cancelled_effective,
    cashback_restored, refund_due, impact
  ) VALUES (
    v_company, p_sale_id, btrim(p_reason), p_idempotency_key, v_hash, p_user_id,
    p_authorized_by, p_authorization_token_id, v_today,
    (v_tot ->> 'cancelled_gross')::numeric, (v_tot ->> 'cancelled_discount')::numeric,
    (v_tot ->> 'cancelled_surcharge')::numeric, (v_tot ->> 'cancelled_effective')::numeric,
    v_cb, v_refund, '{}'::jsonb
  ) RETURNING id INTO v_adj_id;

  -- 4) Itens + estoque
  FOR v_line IN
    SELECT value FROM jsonb_array_elements(v_calc -> 'lines')
    WHERE (value ->> 'quantity_cancel')::int > 0
    ORDER BY (value ->> 'sale_item_id')::int
  LOOP
    v_status := CASE v_line ->> 'disposition'
      WHEN 'restock_now' THEN 'restocked'
      WHEN 'await_receipt' THEN 'awaiting_receipt'
      ELSE 'discarded' END;

    INSERT INTO sale_adjustment_items (
      adjustment_id, company_id, sale_id, sale_item_id, product_variation_id, quantity,
      unit_price, line_net, discount_share, surcharge_share, cashback_share, effective_amount,
      unit_cost, cmv_amount, disposition, stock_status, resolved_at, resolved_by, cmv_reversed_at
    ) VALUES (
      v_adj_id, v_company, p_sale_id, (v_line ->> 'sale_item_id')::int, (v_line ->> 'product_variation_id')::int,
      (v_line ->> 'quantity_cancel')::int, (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'line_net_cancel')::numeric, (v_line ->> 'discount_share_cancel')::numeric,
      (v_line ->> 'surcharge_share_cancel')::numeric, (v_line ->> 'cashback_cancel')::numeric,
      (v_line ->> 'effective_cancel')::numeric, (v_line ->> 'unit_cost')::numeric,
      (v_line ->> 'cmv_cancel')::numeric, v_line ->> 'disposition', v_status,
      CASE WHEN v_status = 'awaiting_receipt' THEN NULL ELSE NOW() END,
      CASE WHEN v_status = 'awaiting_receipt' THEN NULL ELSE p_user_id END,
      NULL
    ) RETURNING id INTO v_item_id;

    IF v_status = 'restocked' THEN
      v_changed := v_changed || public._pc_apply_restock(v_item_id, p_user_id, 'retorno confirmado (venda ' || v_sale.sale_number || ')');
      UPDATE sale_adjustment_items SET cmv_reversed_at = v_today WHERE id = v_item_id;
    END IF;
  END LOOP;

  -- 5) Reembolso devido (PENDENTE — nunca presumido como pago)
  IF v_refund > 0 THEN
    INSERT INTO sale_refunds (company_id, sale_id, adjustment_id, amount)
    VALUES (v_company, p_sale_id, v_adj_id, v_refund) RETURNING id INTO v_refund_id;
  END IF;

  -- 6) Cashback usado volta como crédito (mesma convenção do cancelamento total)
  IF v_cb > 0 AND v_sale.customer_id IS NOT NULL THEN
    INSERT INTO cashback_transactions (customer_id, company_id, sale_id, type, amount, status, release_date, expiry_date, reverse_reason)
    VALUES (v_sale.customer_id, v_company, p_sale_id, 'earn', v_cb, 'available', v_today, NULL,
            'Restituição de cashback — cancelamento parcial da venda ' || v_sale.sale_number);
  END IF;

  -- 7) Auditoria DENTRO da transação
  INSERT INTO audit_logs (user_id, user_role, action, resource, resource_id, before_data, after_data, detail, authorized_by, reason)
  VALUES (p_user_id, v_role, 'partial_cancel', 'sale', p_sale_id::text,
          jsonb_build_object('total', (v_calc -> 'sale' ->> 'total')::numeric),
          jsonb_build_object('adjustment_id', v_adj_id, 'totals', v_tot, 'lines',
            (SELECT jsonb_agg(jsonb_build_object('sale_item_id', l ->> 'sale_item_id', 'sku', l ->> 'sku',
                    'quantity', l -> 'quantity_cancel', 'disposition', l ->> 'disposition'))
             FROM jsonb_array_elements(v_calc -> 'lines') l WHERE (l ->> 'quantity_cancel')::int > 0)),
          'Cancelamento parcial #' || v_adj_id, p_authorized_by, btrim(p_reason));

  v_result := jsonb_build_object(
    'adjustment_id', v_adj_id, 'sale_id', p_sale_id, 'sale_number', v_sale.sale_number,
    'totals', v_tot, 'lines', v_calc -> 'lines', 'warnings', v_calc -> 'warnings',
    'refund_id', v_refund_id,
    'changed_variation_ids', to_jsonb(COALESCE((SELECT array_agg(DISTINCT x) FROM unnest(v_changed) x), '{}')),
    'replayed', false);

  -- O impact guardado é o resultado devolvido em repetições (replayed=true).
  -- O trigger de imutabilidade permite esta única escrita ('{}' → resultado).
  UPDATE sale_adjustments SET impact = v_result WHERE id = v_adj_id;

  RETURN v_result;
END;
$$;


-- ─── 10. Resolver recebimento de item aguardando ────────────────────────────

CREATE OR REPLACE FUNCTION public.rpc_resolve_sale_adjustment_item(
  p_adjustment_item_id bigint,
  p_user_id            uuid,
  p_condition          text,     -- 'good' → volta ao saldo; 'damaged' → descarte
  p_notes              text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_item     record;
  v_company  int;
  v_role     text;
  v_target   text;
  v_today    date;
  v_changed  int[] := '{}';
BEGIN
  PERFORM set_config('app.stock_rpc', '1', true);

  IF p_condition NOT IN ('good', 'damaged') THEN
    RAISE EXCEPTION 'Condição inválida (use good ou damaged).' USING ERRCODE = 'P0001';
  END IF;
  v_target := CASE WHEN p_condition = 'good' THEN 'restocked' ELSE 'discarded' END;

  SELECT company_id, role::text INTO v_company, v_role FROM users WHERE id = p_user_id;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a uma empresa.' USING ERRCODE = 'P0001';
  END IF;

  SELECT sale_id, company_id INTO v_item FROM sale_adjustment_items WHERE id = p_adjustment_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item de ajuste não encontrado.' USING ERRCODE = 'P0001';
  END IF;
  IF v_item.company_id IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = 'P0001';
  END IF;

  -- mesma ordem de locks da execução: venda → item
  PERFORM 1 FROM sales WHERE id = v_item.sale_id FOR UPDATE;
  SELECT * INTO v_item FROM sale_adjustment_items WHERE id = p_adjustment_item_id FOR UPDATE;

  IF v_item.stock_status <> 'awaiting_receipt' THEN
    IF v_item.stock_status = v_target THEN
      RETURN jsonb_build_object('item_id', v_item.id, 'stock_status', v_item.stock_status,
                                'changed_variation_ids', '[]'::jsonb, 'replayed', true);
    END IF;
    RAISE EXCEPTION 'Item já resolvido como "%" — não pode ser alterado.', v_item.stock_status USING ERRCODE = 'P0001';
  END IF;

  v_today := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;

  IF p_condition = 'good' THEN
    v_changed := public._pc_apply_restock(v_item.id, p_user_id, 'recebimento confirmado em boa condição');
    UPDATE sale_adjustment_items
       SET stock_status = 'restocked', resolved_at = NOW(), resolved_by = p_user_id,
           condition_notes = p_notes, cmv_reversed_at = v_today
     WHERE id = v_item.id;
  ELSE
    UPDATE sale_adjustment_items
       SET stock_status = 'discarded', resolved_at = NOW(), resolved_by = p_user_id,
           condition_notes = p_notes
     WHERE id = v_item.id;
  END IF;

  INSERT INTO audit_logs (user_id, user_role, action, resource, resource_id, before_data, after_data, detail, reason)
  VALUES (p_user_id, v_role, 'adjust', 'sale', v_item.sale_id::text,
          jsonb_build_object('stock_status', 'awaiting_receipt'),
          jsonb_build_object('adjustment_item_id', v_item.id, 'stock_status', v_target, 'condition', p_condition),
          'Recebimento de item de ajuste #' || v_item.id, p_notes);

  RETURN jsonb_build_object('item_id', v_item.id, 'stock_status', v_target,
    'changed_variation_ids', to_jsonb(v_changed), 'replayed', false);
END;
$$;


-- ─── 11. Baixa de reembolso (efetivação explícita) ──────────────────────────

CREATE OR REPLACE FUNCTION public.rpc_settle_sale_refund(
  p_refund_id bigint,
  p_user_id   uuid,
  p_method    text,
  p_notes     text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_ref      record;
  v_company  int;
  v_role     text;
  v_customer int;
  v_today    date;
BEGIN
  IF p_method NOT IN ('pix', 'cash', 'card_reversal', 'store_credit', 'other') THEN
    RAISE EXCEPTION 'Forma de reembolso inválida.' USING ERRCODE = 'P0001';
  END IF;

  SELECT company_id, role::text INTO v_company, v_role FROM users WHERE id = p_user_id;
  IF v_company IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a uma empresa.' USING ERRCODE = 'P0001';
  END IF;

  SELECT sale_id, company_id INTO v_ref FROM sale_refunds WHERE id = p_refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reembolso não encontrado.' USING ERRCODE = 'P0001';
  END IF;
  IF v_ref.company_id IS DISTINCT FROM v_company THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = 'P0001';
  END IF;

  PERFORM 1 FROM sales WHERE id = v_ref.sale_id FOR UPDATE;
  SELECT * INTO v_ref FROM sale_refunds WHERE id = p_refund_id FOR UPDATE;

  IF v_ref.status = 'refunded' THEN
    IF v_ref.method = p_method THEN
      RETURN jsonb_build_object('refund_id', v_ref.id, 'status', 'refunded', 'method', v_ref.method, 'replayed', true);
    END IF;
    RAISE EXCEPTION 'Reembolso já efetivado via % — não pode ser alterado.', v_ref.method USING ERRCODE = 'P0001';
  END IF;

  v_today := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;

  IF p_method = 'store_credit' THEN
    SELECT customer_id INTO v_customer FROM sales WHERE id = v_ref.sale_id;
    IF v_customer IS NULL THEN
      RAISE EXCEPTION 'Venda sem cliente — não é possível creditar na carteira.' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO cashback_transactions (customer_id, company_id, sale_id, type, amount, status, release_date, expiry_date, reverse_reason)
    VALUES (v_customer, v_ref.company_id, v_ref.sale_id, 'earn', v_ref.amount, 'available', v_today, NULL,
            'Reembolso em crédito de loja — cancelamento parcial (reembolso #' || v_ref.id || ')');
  END IF;

  UPDATE sale_refunds
     SET status = 'refunded', method = p_method, refunded_at = NOW(), refunded_by = p_user_id, notes = p_notes
   WHERE id = v_ref.id;

  INSERT INTO audit_logs (user_id, user_role, action, resource, resource_id, before_data, after_data, detail, reason)
  VALUES (p_user_id, v_role, 'adjust', 'sale', v_ref.sale_id::text,
          jsonb_build_object('refund_status', 'pending', 'amount', v_ref.amount),
          jsonb_build_object('refund_id', v_ref.id, 'refund_status', 'refunded', 'method', p_method),
          'Baixa de reembolso #' || v_ref.id, p_notes);

  RETURN jsonb_build_object('refund_id', v_ref.id, 'status', 'refunded', 'method', p_method,
                            'amount', v_ref.amount, 'replayed', false);
END;
$$;


-- ─── 12. View de valores líquidos por venda (para telas/relatórios) ─────────
-- sales.total NÃO é reescrito. Esta view entrega o valor líquido ATUAL por
-- venda ajustada e a situação do reembolso. Leitura via service_role.

CREATE OR REPLACE VIEW public.vw_sale_net_values AS
SELECT
  s.id                                          AS sale_id,
  s.company_id,
  s.total                                       AS original_total,
  COALESCE(a.cancelled_effective, 0)            AS cancelled_effective,
  COALESCE(a.cashback_restored, 0)              AS cashback_restored,
  ROUND(s.total - COALESCE(a.cancelled_effective, 0) + COALESCE(a.cashback_restored, 0), 2) AS net_total,
  COALESCE(r.refund_pending, 0)                 AS refund_pending,
  COALESCE(r.refunded, 0)                       AS refunded,
  COALESCE(a.adjustments_count, 0)              AS adjustments_count
FROM public.sales s
JOIN (
  SELECT sale_id,
         SUM(cancelled_effective) AS cancelled_effective,
         SUM(cashback_restored)   AS cashback_restored,
         COUNT(*)                 AS adjustments_count
  FROM public.sale_adjustments GROUP BY sale_id
) a ON a.sale_id = s.id
LEFT JOIN (
  SELECT sale_id,
         SUM(amount) FILTER (WHERE status = 'pending')  AS refund_pending,
         SUM(amount) FILTER (WHERE status = 'refunded') AS refunded
  FROM public.sale_refunds GROUP BY sale_id
) r ON r.sale_id = s.id;

REVOKE ALL ON public.vw_sale_net_values FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.vw_sale_net_values TO service_role;


-- ─── 13. Grants das funções (somente service_role) ──────────────────────────

REVOKE ALL ON FUNCTION public.fn_alloc_proportional(numeric, bigint[], numeric[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_pc_cum(numeric, int, int) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._pc_plan_restock(int, int, int, int, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._partial_cancel_compute(int, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._pc_apply_restock(bigint, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_preview_partial_cancel(int, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_partial_cancel_sale(int, uuid, jsonb, text, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_resolve_sale_adjustment_item(bigint, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_settle_sale_refund(bigint, uuid, text, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.fn_alloc_proportional(numeric, bigint[], numeric[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_pc_cum(numeric, int, int) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_preview_partial_cancel(int, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_partial_cancel_sale(int, uuid, jsonb, text, text, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_resolve_sale_adjustment_item(bigint, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rpc_settle_sale_refund(bigint, uuid, text, text) TO service_role;

-- ROLLBACK (somente se NENHUM ajuste real foi criado):
--   DROP VIEW IF EXISTS public.vw_sale_net_values;
--   DROP TRIGGER IF EXISTS trg_block_exchange_after_adjustment ON public.exchanges;
--   DROP TRIGGER IF EXISTS trg_block_sale_status_after_adjustment ON public.sales;
--   DROP FUNCTION IF EXISTS public.rpc_settle_sale_refund(bigint, uuid, text, text);
--   DROP FUNCTION IF EXISTS public.rpc_resolve_sale_adjustment_item(bigint, uuid, text, text);
--   DROP FUNCTION IF EXISTS public.rpc_partial_cancel_sale(int, uuid, jsonb, text, text, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.rpc_preview_partial_cancel(int, uuid, jsonb);
--   DROP FUNCTION IF EXISTS public._pc_apply_restock(bigint, uuid, text);
--   DROP FUNCTION IF EXISTS public._partial_cancel_compute(int, jsonb);
--   DROP FUNCTION IF EXISTS public._pc_plan_restock(int, int, int, int, jsonb);
--   DROP FUNCTION IF EXISTS public.fn_pc_cum(numeric, int, int);
--   DROP FUNCTION IF EXISTS public.fn_alloc_proportional(numeric, bigint[], numeric[]);
--   DROP FUNCTION IF EXISTS public.fn_block_sale_ops_after_adjustment();
--   DROP TABLE IF EXISTS public.sale_refunds, public.sale_adjustment_stock_moves,
--     public.sale_adjustment_items, public.sale_adjustments;
--   DROP FUNCTION IF EXISTS public.fn_sale_adjustments_immutable();
