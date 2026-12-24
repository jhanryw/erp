-- REVERSÃO da 202612231000. Usar SOMENTE antes de existir kit de família ou venda de kit sortido
-- (o script se recusa a rodar se existir). Devolve as 5 funções ao corpo que está em produção em 23/12
-- (mesmos md5 da pré-validação) e remove os gatilhos novos. Tabelas e colunas novas ficam, sem uso.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.kit_specs) OR EXISTS (SELECT 1 FROM public.sale_item_components WHERE kit_unit_index > 0) THEN
    RAISE EXCEPTION 'Há kits de família ou vendas de sortidos: não reverter por este script.';
  END IF;
END $$;
DROP TRIGGER IF EXISTS trg_block_kit_in_family ON public.products;
DROP TRIGGER IF EXISTS trg_block_components_on_mixed_kit ON public.product_kit_components;
DROP TRIGGER IF EXISTS trg_products_family_enqueue_mix ON public.products;
DROP TRIGGER IF EXISTS trg_variations_family_enqueue_mix ON public.product_variations;

CREATE OR REPLACE FUNCTION public._restore_kit_components(p_company_id integer, p_sale_id integer, p_sale_item_id integer, p_target text, p_kit_units integer, p_main_store_id integer, p_movement_type text, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_row       record;
  v_prev_qty  int;
  v_qty       int;
  v_loc       int;
BEGIN
  IF p_target NOT IN ('origin', 'main_store') THEN
    RAISE EXCEPTION 'Destino de reversão inválido: %.', p_target USING ERRCODE = 'P0001';
  END IF;

  IF p_target = 'origin' THEN
    FOR v_row IN
      SELECT sic.component_product_variation_id AS pvid,
             sic.stock_location_id               AS loc,
             sic.quantity                        AS qty,
             sic.unit_cost                       AS unit_cost,
             cpv.product_id                      AS product_id,
             kpv.sku_variation                   AS kit_sku
      FROM sale_item_components sic
      JOIN product_variations cpv ON cpv.id = sic.component_product_variation_id
      JOIN product_variations kpv ON kpv.id = sic.kit_product_variation_id
      WHERE sic.sale_item_id = p_sale_item_id
        AND sic.company_id   = p_company_id
      ORDER BY sic.component_product_variation_id, sic.stock_location_id
    LOOP
      SELECT quantity INTO v_prev_qty
      FROM stock_balances
      WHERE product_variation_id = v_row.pvid AND stock_location_id = v_row.loc
      FOR UPDATE;
      v_prev_qty := COALESCE(v_prev_qty, 0);

      INSERT INTO stock_balances (product_variation_id, stock_location_id, quantity, last_updated)
      VALUES (v_row.pvid, v_row.loc, v_row.qty, NOW())
      ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE
        SET quantity = stock_balances.quantity + v_row.qty, last_updated = NOW();

      INSERT INTO stock_movements (
        product_variation_id, product_id, type, quantity,
        previous_stock, new_stock, unit_cost, reference_id,
        company_id, source_location_id, movement_type, reference_type, created_by, notes
      )
      VALUES (
        v_row.pvid, v_row.product_id, 'return', v_row.qty,
        v_prev_qty, v_prev_qty + v_row.qty, v_row.unit_cost, p_sale_id::text,
        p_company_id, v_row.loc, p_movement_type, 'sale', p_user_id,
        'Componente do kit ' || v_row.kit_sku
      );
    END LOOP;
    RETURN;
  END IF;

  -- main_store: agrega por componente (a composição congelada é a mesma em
  -- todas as linhas de local do componente).
  v_loc := p_main_store_id;
  FOR v_row IN
    SELECT sic.component_product_variation_id AS pvid,
           MAX(sic.quantity_per_kit)            AS qpk,
           MAX(sic.kit_quantity)                AS kit_qty,
           MAX(sic.unit_cost)                   AS unit_cost,
           MAX(cpv.product_id)                  AS product_id,
           MAX(kpv.sku_variation)               AS kit_sku
    FROM sale_item_components sic
    JOIN product_variations cpv ON cpv.id = sic.component_product_variation_id
    JOIN product_variations kpv ON kpv.id = sic.kit_product_variation_id
    WHERE sic.sale_item_id = p_sale_item_id
      AND sic.company_id   = p_company_id
    GROUP BY sic.component_product_variation_id
    ORDER BY sic.component_product_variation_id
  LOOP
    v_qty := v_row.qpk * COALESCE(p_kit_units, v_row.kit_qty);
    IF v_qty <= 0 THEN
      CONTINUE;
    END IF;

    SELECT quantity INTO v_prev_qty
    FROM stock_balances
    WHERE product_variation_id = v_row.pvid AND stock_location_id = v_loc
    FOR UPDATE;
    v_prev_qty := COALESCE(v_prev_qty, 0);

    INSERT INTO stock_balances (product_variation_id, stock_location_id, quantity, last_updated)
    VALUES (v_row.pvid, v_loc, v_qty, NOW())
    ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE
      SET quantity = stock_balances.quantity + v_qty, last_updated = NOW();

    INSERT INTO stock_movements (
      product_variation_id, product_id, type, quantity,
      previous_stock, new_stock, unit_cost, reference_id,
      company_id, source_location_id, movement_type, reference_type, created_by, notes
    )
    VALUES (
      v_row.pvid, v_row.product_id, 'return', v_qty,
      v_prev_qty, v_prev_qty + v_qty, v_row.unit_cost, p_sale_id::text,
      p_company_id, v_loc, p_movement_type, 'sale', p_user_id,
      'Componente do kit ' || v_row.kit_sku
    );
  END LOOP;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_enqueue_availability_change(p_company_id integer, p_variation_id integer, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF p_company_id IS NULL OR p_variation_id IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO stock_availability_changes (company_id, product_variation_id, reason, source_product_variation_id)
  VALUES (p_company_id, p_variation_id, p_reason, p_variation_id)
  ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;

  INSERT INTO stock_availability_changes (company_id, product_variation_id, reason, source_product_variation_id)
  SELECT kc.company_id, kc.kit_product_variation_id, p_reason, p_variation_id
  FROM product_kit_components kc
  WHERE kc.component_product_variation_id = p_variation_id
    AND kc.company_id = p_company_id
  ON CONFLICT (product_variation_id, txid) WHERE status = 'pending' DO NOTHING;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_kit_variation_requires_components()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_kit_pvid int;
BEGIN
  IF TG_TABLE_NAME = 'product_variations' THEN
    v_kit_pvid := NEW.id;
  ELSE
    v_kit_pvid := OLD.kit_product_variation_id;
  END IF;

  -- Variação não existe mais (kit/produto apagado) → nada a exigir.
  IF NOT EXISTS (
    SELECT 1
    FROM public.product_variations pv
    JOIN public.products p ON p.id = pv.product_id
    WHERE pv.id = v_kit_pvid AND p.product_kind = 'kit'
  ) THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.product_kit_components WHERE kit_product_variation_id = v_kit_pvid
  ) THEN
    RAISE EXCEPTION 'Variação de kit #% precisa ter pelo menos um componente.', v_kit_pvid
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NULL;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.fn_variation_sellable_quantity(p_company_id integer, p_variation_id integer, p_stock_mode text)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v_kind    text;
  v_company int;
  v_result  int;
BEGIN
  IF p_stock_mode NOT IN ('main_store', 'online_priority') THEN
    RAISE EXCEPTION 'p_stock_mode inválido: %.', p_stock_mode USING ERRCODE = 'P0001';
  END IF;

  SELECT p.product_kind, p.company_id INTO v_kind, v_company
  FROM product_variations pv JOIN products p ON p.id = pv.product_id
  WHERE pv.id = p_variation_id;

  -- Variação inexistente ou de outra empresa → nada vendável (nunca vaza
  -- saldo de outro tenant).
  IF v_company IS NULL OR v_company IS DISTINCT FROM p_company_id THEN
    RETURN 0;
  END IF;

  IF v_kind <> 'kit' THEN
    RETURN public.fn_physical_available_quantity(p_company_id, p_variation_id, p_stock_mode);
  END IF;

  -- Kit: MIN(floor(disponível do componente / quantidade por kit)).
  -- Sem componentes → 0 (nunca vendável).
  SELECT MIN(public.fn_physical_available_quantity(p_company_id, kc.component_product_variation_id, p_stock_mode) / kc.quantity)
  INTO v_result
  FROM product_kit_components kc
  WHERE kc.kit_product_variation_id = p_variation_id;

  RETURN COALESCE(v_result, 0);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.rpc_create_sale(p_customer_id integer, p_seller_id uuid, p_payment_method payment_method, p_sale_origin text, p_discount_amount numeric, p_cashback_used numeric, p_shipping_charged numeric, p_notes text, p_items jsonb, p_system_user_id uuid, p_card_fee numeric DEFAULT 0, p_surcharge_amount numeric DEFAULT 0, p_payments jsonb DEFAULT NULL::jsonb, p_cash_session_id bigint DEFAULT NULL::bigint, p_stock_mode text DEFAULT 'main_store'::text, p_responsible_seller_id integer DEFAULT NULL::integer, p_delivery_recipient jsonb DEFAULT NULL::jsonb, p_sale_type text DEFAULT 'retail'::text, p_sales_channel text DEFAULT NULL::text, p_earn_cashback boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_sale_id         int;
  v_sale_number     text;
  v_subtotal        numeric := 0;
  v_products_total  numeric;
  v_gross           numeric;
  v_total           numeric;
  v_eff_cashback    numeric;
  v_avail_credit    numeric;
  v_item            jsonb;
  v_pvid            int;
  v_qty             int;
  v_unit_price      numeric;
  v_unit_cost       numeric;
  v_discount        numeric;
  v_item_surcharge  numeric;
  v_list_price      numeric;
  v_current_qty     int;
  v_item_total      numeric;
  v_company_id      int;
  v_item_company    int;
  v_card_fee        numeric;
  v_surcharge       numeric;
  v_brazil_date     date;
  v_main_store_id   int;

  v_pmt             jsonb;
  v_pmt_method      payment_method;
  v_pmt_tendered    numeric;
  v_pmt_change      numeric;
  v_pmt_change_mth  text;
  v_pmt_net         numeric;
  v_pmt_install     int;
  v_pmt_brand       text;
  v_pmt_acquirer    text;
  v_pmt_fee         numeric;
  v_dominant_method payment_method;
  v_max_net         numeric := -1;

  v_online_loc      record;
  v_loc_qty         int;
  v_debit           int;
  v_remaining       int;

  v_is_anon         boolean;
  v_rate_pct        numeric;
  v_release_days    int;
  v_expiry_days     int;
  v_min_order       numeric;
  v_earn_amount     numeric;
  v_earn_status     cashback_status;
  v_earn_release    date;
  v_earn_expiry     date;

  v_recip_source_addr_id int;
  v_recip_addr           record;
  v_recip_cep             text;
  v_recip_logradouro      text;
  v_recip_numero          text;
  v_recip_complemento     text;
  v_recip_bairro          text;
  v_recip_municipio       text;
  v_recip_uf              text;
  v_recip_municipio_ibge  text;
  v_recip_ibge_source     text;

  -- Kits (202609231100)
  v_has_kit         boolean := false;
  v_kind            text;
  v_req             record;
  v_avail           int;
  v_sale_item_id    int;
BEGIN
  PERFORM set_config('app.stock_rpc', '1', true);

  IF p_stock_mode NOT IN ('main_store', 'online_priority') THEN
    RAISE EXCEPTION 'p_stock_mode inválido: %. Aceitos: main_store, online_priority.', p_stock_mode
      USING ERRCODE = 'P0001';
  END IF;

  IF p_sale_type NOT IN ('retail', 'wholesale') THEN
    RAISE EXCEPTION 'p_sale_type inválido: %. Aceitos: retail, wholesale.', p_sale_type
      USING ERRCODE = 'P0001';
  END IF;

  SELECT company_id INTO v_company_id FROM users WHERE id = p_system_user_id;

  IF v_company_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não associado a empresa.' USING ERRCODE = 'P0001';
  END IF;

  IF p_customer_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM customers WHERE id = p_customer_id AND company_id = v_company_id
  ) THEN
    RAISE EXCEPTION 'Cliente não pertence à empresa.' USING ERRCODE = 'P0001';
  END IF;

  IF p_responsible_seller_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM sellers
    WHERE id = p_responsible_seller_id
      AND company_id = v_company_id
      AND active = TRUE
  ) THEN
    RAISE EXCEPTION 'Vendedor responsável inválido ou inativo.' USING ERRCODE = 'P0001';
  END IF;

  v_brazil_date := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;

  IF p_stock_mode = 'main_store' THEN
    v_main_store_id := public.fn_main_store_id(v_company_id);
    IF v_main_store_id IS NULL THEN
      RAISE EXCEPTION 'Estoque Loja não configurado para esta empresa (company_id=%).',
        v_company_id USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Nenhum item na venda.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_pvid           := (v_item->>'product_variation_id')::int;
    v_qty            := (v_item->>'quantity')::int;
    v_unit_price     := (v_item->>'unit_price')::numeric;
    v_discount       := COALESCE((v_item->>'discount_amount')::numeric, 0);
    v_item_surcharge := COALESCE((v_item->>'surcharge_amount')::numeric, 0);

    SELECT p.company_id, p.product_kind INTO v_item_company, v_kind
    FROM product_variations pv JOIN products p ON p.id = pv.product_id
    WHERE pv.id = v_pvid;

    IF v_item_company IS DISTINCT FROM v_company_id THEN
      RAISE EXCEPTION 'Produto não pertence à empresa.' USING ERRCODE = 'P0001';
    END IF;

    IF v_kind = 'kit' THEN
      v_has_kit := true;
      IF COALESCE(v_qty, 0) <= 0 THEN
        RAISE EXCEPTION 'Quantidade inválida para o kit (variação #%).', v_pvid USING ERRCODE = 'P0001';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM product_kit_components
        WHERE kit_product_variation_id = v_pvid AND company_id = v_company_id
      ) THEN
        RAISE EXCEPTION 'Kit sem composição (variação #%) não pode ser vendido.', v_pvid USING ERRCODE = 'P0001';
      END IF;
    END IF;

    v_subtotal := v_subtotal + ROUND(v_unit_price * v_qty - v_discount + v_item_surcharge, 2);
  END LOOP;

  v_card_fee       := COALESCE(p_card_fee, 0);
  v_surcharge      := COALESCE(p_surcharge_amount, 0);
  v_products_total := ROUND(v_subtotal - COALESCE(p_discount_amount, 0) + v_surcharge, 2);
  v_eff_cashback   := LEAST(COALESCE(p_cashback_used, 0), v_subtotal - COALESCE(p_discount_amount, 0));
  v_gross          := ROUND(v_subtotal - COALESCE(p_discount_amount, 0) + v_surcharge + COALESCE(p_shipping_charged, 0), 2);
  v_total          := ROUND(v_gross - v_eff_cashback, 2);

  IF v_eff_cashback > 0 THEN
    IF p_customer_id IS NULL THEN
      RAISE EXCEPTION 'Não é possível usar crédito em venda sem cliente identificado.'
        USING ERRCODE = 'P0001';
    END IF;

    SELECT GREATEST(0,
      COALESCE(SUM(CASE
                     WHEN type = 'earn'
                      AND status = 'available'
                      AND amount > 0
                      AND (expiry_date IS NULL OR expiry_date > CURRENT_DATE)
                     THEN amount ELSE 0 END), 0) -
      COALESCE(SUM(CASE WHEN type = 'use' THEN amount ELSE 0 END), 0)
    ) INTO v_avail_credit
    FROM cashback_transactions
    WHERE customer_id = p_customer_id
      AND company_id  = v_company_id;

    IF v_avail_credit < v_eff_cashback THEN
      RAISE EXCEPTION
        'Saldo de crédito insuficiente. Disponível: R$ %, solicitado: R$ %.',
        v_avail_credit, v_eff_cashback
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    FOR v_pmt IN SELECT value FROM jsonb_array_elements(p_payments) LOOP
      v_pmt_net := COALESCE((v_pmt->>'net_amount')::numeric, 0);
      IF v_pmt_net > v_max_net THEN
        v_max_net         := v_pmt_net;
        v_dominant_method := (v_pmt->>'method')::payment_method;
      END IF;
    END LOOP;
  END IF;

  IF v_has_kit THEN
    -- Kits: lock sobre o conjunto FÍSICO (componentes expandidos + itens
    -- standard), ordem determinística por (variação, local).
    IF p_stock_mode = 'main_store' THEN
      FOR v_req IN SELECT * FROM public.fn_resolve_stock_requirements(p_items) LOOP
        PERFORM 1
        FROM stock_balances
        WHERE product_variation_id = v_req.product_variation_id
          AND stock_location_id    = v_main_store_id
        FOR UPDATE;
      END LOOP;
    ELSE
      PERFORM 1
      FROM stock_balances sb
      JOIN stock_locations sl ON sl.id = sb.stock_location_id
      WHERE sb.product_variation_id IN (
        SELECT r.product_variation_id FROM public.fn_resolve_stock_requirements(p_items) r
      )
        AND sl.company_id = v_company_id
        AND sl.active     = true
      ORDER BY sb.product_variation_id ASC, sb.stock_location_id ASC
      FOR UPDATE OF sb;
    END IF;

    -- Validação de TODOS os requisitos (já sob lock) antes de qualquer baixa.
    FOR v_req IN SELECT * FROM public.fn_resolve_stock_requirements(p_items) LOOP
      v_avail := public.fn_physical_available_quantity(v_company_id, v_req.product_variation_id, p_stock_mode);
      IF v_avail < v_req.quantity THEN
        RAISE EXCEPTION
          'Estoque insuficiente para a variação % (inclui componentes de kits). Disponível: %, necessário: %.',
          (SELECT sku_variation FROM product_variations WHERE id = v_req.product_variation_id),
          v_avail, v_req.quantity
          USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  ELSIF p_stock_mode = 'main_store' THEN
    FOR v_pvid IN
      SELECT DISTINCT (value->>'product_variation_id')::int AS pvid
      FROM jsonb_array_elements(p_items) ORDER BY pvid
    LOOP
      PERFORM 1
      FROM stock_balances
      WHERE product_variation_id = v_pvid
        AND stock_location_id    = v_main_store_id
      FOR UPDATE;
    END LOOP;
  ELSE
    PERFORM 1
    FROM stock_balances sb
    JOIN stock_locations sl ON sl.id = sb.stock_location_id
    WHERE sb.product_variation_id IN (
      SELECT DISTINCT (value->>'product_variation_id')::int
      FROM jsonb_array_elements(p_items)
    )
      AND sl.company_id = v_company_id
      AND sl.active     = true
    ORDER BY sb.product_variation_id ASC, sb.stock_location_id ASC
    FOR UPDATE OF sb;
  END IF;

  INSERT INTO sales (
    customer_id, seller_id, status,
    subtotal, discount_amount, surcharge_amount, cashback_used, shipping_charged, total,
    products_total,
    payment_method, sale_origin, notes, sale_date, company_id, cash_session_id,
    responsible_seller_id, sale_type, sales_channel
  )
  VALUES (
    p_customer_id, p_seller_id, 'paid',
    ROUND(v_subtotal, 2), p_discount_amount, v_surcharge, p_cashback_used,
    p_shipping_charged, ROUND(v_total, 2),
    v_products_total,
    COALESCE(v_dominant_method, p_payment_method),
    NULLIF(p_sale_origin, '')::customer_origin,
    p_notes, v_brazil_date, v_company_id, p_cash_session_id,
    p_responsible_seller_id, p_sale_type, NULLIF(p_sales_channel, '')
  )
  RETURNING id, sale_number INTO v_sale_id, v_sale_number;

  IF v_eff_cashback > 0 AND p_customer_id IS NOT NULL THEN
    INSERT INTO cashback_transactions (
      customer_id, company_id, sale_id,
      type, amount, status,
      used_at, used_in_sale_id
    )
    VALUES (
      p_customer_id, v_company_id, v_sale_id,
      'use', v_eff_cashback, 'used',
      NOW(), v_sale_id
    );
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    v_pvid           := (v_item->>'product_variation_id')::int;
    v_qty            := (v_item->>'quantity')::int;
    v_unit_price     := (v_item->>'unit_price')::numeric;
    v_unit_cost      := (v_item->>'unit_cost')::numeric;
    v_discount       := COALESCE((v_item->>'discount_amount')::numeric, 0);
    v_item_surcharge := COALESCE((v_item->>'surcharge_amount')::numeric, 0);
    v_list_price     := NULLIF(v_item->>'list_price_snapshot', '')::numeric;
    v_item_total     := ROUND(v_unit_price * v_qty - v_discount + v_item_surcharge, 2);

    v_kind := NULL;
    IF v_has_kit THEN
      SELECT p.product_kind INTO v_kind
      FROM product_variations pv JOIN products p ON p.id = pv.product_id
      WHERE pv.id = v_pvid;

      IF v_kind = 'kit' THEN
        -- Custo autoritativo do kit = soma dos componentes (snapshot).
        SELECT ROUND(COALESCE(SUM(ROUND(COALESCE(cpv.cost_override, cp.base_cost, 0), 2) * kc.quantity), 0), 2)
        INTO v_unit_cost
        FROM product_kit_components kc
        JOIN product_variations cpv ON cpv.id = kc.component_product_variation_id
        JOIN products cp            ON cp.id  = cpv.product_id
        WHERE kc.kit_product_variation_id = v_pvid;
      END IF;
    END IF;

    INSERT INTO sale_items (
      sale_id, product_variation_id, quantity,
      unit_price, unit_cost, discount_amount, surcharge_amount, list_price_snapshot, total_price
    )
    VALUES (v_sale_id, v_pvid, v_qty, v_unit_price, v_unit_cost, v_discount, v_item_surcharge, v_list_price, v_item_total)
    RETURNING id INTO v_sale_item_id;

    IF v_kind = 'kit' THEN
      PERFORM public._consume_kit_components(
        v_company_id, v_sale_id, v_sale_item_id, v_pvid, v_qty,
        p_stock_mode, v_main_store_id, p_system_user_id
      );
      CONTINUE;
    END IF;

    IF p_stock_mode = 'main_store' THEN

      SELECT COALESCE(quantity, 0) INTO v_current_qty
      FROM stock_balances
      WHERE product_variation_id = v_pvid
        AND stock_location_id    = v_main_store_id;

      IF COALESCE(v_current_qty, 0) < v_qty THEN
        RAISE EXCEPTION
          'Produto sem saldo no Estoque Loja (variação #%). '
          'Disponível: %, solicitado: %. Transfira antes de vender.',
          v_pvid, COALESCE(v_current_qty, 0), v_qty
          USING ERRCODE = 'P0001';
      END IF;

      UPDATE stock_balances
      SET quantity     = quantity - v_qty,
          last_updated = NOW()
      WHERE product_variation_id = v_pvid
        AND stock_location_id    = v_main_store_id;

      INSERT INTO stock_movements (
        product_variation_id, product_id, type, quantity,
        previous_stock, new_stock, unit_cost, reference_id, company_id,
        source_location_id, movement_type, reference_type, created_by
      )
      SELECT
        v_pvid, pv.product_id,
        'sale', -v_qty,
        v_current_qty, v_current_qty - v_qty,
        v_unit_cost, v_sale_id::text, v_company_id,
        v_main_store_id, 'sale', 'sale', p_system_user_id
      FROM product_variations pv WHERE pv.id = v_pvid;

    ELSE

      SELECT COALESCE(SUM(sb.quantity), 0) INTO v_current_qty
      FROM stock_balances sb
      JOIN stock_locations sl ON sl.id = sb.stock_location_id
      WHERE sb.product_variation_id = v_pvid
        AND sl.company_id = v_company_id
        AND sl.active     = true;

      IF v_current_qty < v_qty THEN
        RAISE EXCEPTION
          'Estoque total insuficiente para venda online (variação #%). '
          'Disponível: %, solicitado: %.',
          v_pvid, v_current_qty, v_qty
          USING ERRCODE = 'P0001';
      END IF;

      v_remaining := v_qty;

      FOR v_online_loc IN
        SELECT sl.id AS location_id, sl.priority
        FROM stock_locations sl
        JOIN stock_balances sb ON sb.stock_location_id = sl.id
                              AND sb.product_variation_id = v_pvid
        WHERE sl.company_id = v_company_id
          AND sl.active     = true
          AND sb.quantity   > 0
        ORDER BY sl.priority ASC, sl.id ASC
      LOOP
        EXIT WHEN v_remaining = 0;

        SELECT COALESCE(quantity, 0) INTO v_loc_qty
        FROM stock_balances
        WHERE product_variation_id = v_pvid
          AND stock_location_id    = v_online_loc.location_id;

        v_debit     := LEAST(v_remaining, v_loc_qty);
        v_remaining := v_remaining - v_debit;

        UPDATE stock_balances
        SET quantity     = quantity - v_debit,
            last_updated = NOW()
        WHERE product_variation_id = v_pvid
          AND stock_location_id    = v_online_loc.location_id;

        INSERT INTO stock_movements (
          product_variation_id, product_id, type, quantity,
          previous_stock, new_stock, unit_cost, reference_id, company_id,
          source_location_id, movement_type, reference_type, created_by
        )
        SELECT
          v_pvid, pv.product_id,
          'sale', -v_debit,
          v_loc_qty, v_loc_qty - v_debit,
          v_unit_cost, v_sale_id::text, v_company_id,
          v_online_loc.location_id, 'sale', 'online_order', p_system_user_id
        FROM product_variations pv WHERE pv.id = v_pvid;

      END LOOP;

      IF v_remaining > 0 THEN
        RAISE EXCEPTION
          'Erro interno: não foi possível debitar % unidades restantes da variação #%.',
          v_remaining, v_pvid
          USING ERRCODE = 'P0001';
      END IF;

    END IF;

  END LOOP;

  IF v_total > 0 THEN
    INSERT INTO finance_entries (
      type, category, description, amount, reference_date, sale_id, created_by, company_id
    )
    VALUES (
      'income', 'sale', 'Venda ' || v_sale_number,
      v_total, v_brazil_date, v_sale_id, p_system_user_id, v_company_id
    );
  END IF;

  IF p_payments IS NOT NULL AND jsonb_array_length(p_payments) > 0 THEN
    FOR v_pmt IN SELECT value FROM jsonb_array_elements(p_payments) LOOP
      v_pmt_method     := (v_pmt->>'method')::payment_method;
      v_pmt_tendered   := COALESCE((v_pmt->>'amount_tendered')::numeric, 0);
      v_pmt_change     := COALESCE((v_pmt->>'change_amount')::numeric, 0);
      v_pmt_change_mth := v_pmt->>'change_method';
      v_pmt_net        := COALESCE((v_pmt->>'net_amount')::numeric, 0);
      v_pmt_install    := COALESCE((v_pmt->>'installments')::int, 1);
      v_pmt_brand      := v_pmt->>'card_brand';
      v_pmt_acquirer   := v_pmt->>'acquirer';
      v_pmt_fee        := COALESCE((v_pmt->>'fee_amount')::numeric, ROUND(v_pmt_net * v_card_fee / 100, 2));

      INSERT INTO sale_payments (
        sale_id, company_id, method,
        amount_tendered, change_amount, change_method,
        net_amount, installments, card_brand, acquirer, fee_amount
      )
      VALUES (
        v_sale_id, v_company_id, v_pmt_method,
        v_pmt_tendered, v_pmt_change,
        v_pmt_change_mth::payment_method,
        v_pmt_net, v_pmt_install, v_pmt_brand, v_pmt_acquirer, v_pmt_fee
      );
    END LOOP;
  END IF;

  IF COALESCE(p_earn_cashback, true) AND COALESCE(p_cashback_used, 0) = 0 AND p_customer_id IS NOT NULL THEN
    SELECT is_anonymous INTO v_is_anon
    FROM customers WHERE id = p_customer_id;

    IF NOT COALESCE(v_is_anon, false) THEN
      SELECT rate_pct, release_days, expiry_days, min_order_value
      INTO v_rate_pct, v_release_days, v_expiry_days, v_min_order
      FROM cashback_config
      WHERE company_id = v_company_id AND active = true
      LIMIT 1;

      IF FOUND AND v_total >= COALESCE(v_min_order, 0) THEN
        v_earn_amount  := ROUND(v_total * v_rate_pct / 100.0, 2);

        IF v_earn_amount > 0 THEN
          v_release_days := COALESCE(v_release_days, 0);
          v_expiry_days  := COALESCE(v_expiry_days, 0);
          v_earn_release := v_brazil_date + v_release_days;
          v_earn_status  := CASE WHEN v_release_days = 0
                                 THEN 'available'::cashback_status
                                 ELSE 'pending'::cashback_status END;
          v_earn_expiry  := CASE WHEN v_expiry_days > 0
                                 THEN v_earn_release + v_expiry_days
                                 ELSE NULL END;

          INSERT INTO cashback_transactions (
            customer_id, company_id, sale_id,
            type, amount, status,
            release_date, expiry_date
          )
          VALUES (
            p_customer_id, v_company_id, v_sale_id,
            'earn', v_earn_amount, v_earn_status,
            v_earn_release, v_earn_expiry
          );
        END IF;
      END IF;
    END IF;
  END IF;

  IF p_delivery_recipient IS NOT NULL THEN
    v_recip_source_addr_id := NULLIF(p_delivery_recipient->>'customer_address_id', '')::int;

    IF v_recip_source_addr_id IS NOT NULL THEN
      SELECT cep, street, number, complement, neighborhood, city, state, municipio_ibge, ibge_source
      INTO v_recip_addr
      FROM customer_addresses
      WHERE id = v_recip_source_addr_id
        AND customer_id = p_customer_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Endereço de entrega selecionado não encontrado para este cliente.' USING ERRCODE = 'P0001';
      END IF;

      v_recip_cep            := v_recip_addr.cep;
      v_recip_logradouro     := v_recip_addr.street;
      v_recip_numero         := v_recip_addr.number;
      v_recip_complemento    := v_recip_addr.complement;
      v_recip_bairro         := v_recip_addr.neighborhood;
      v_recip_municipio      := v_recip_addr.city;
      v_recip_uf              := v_recip_addr.state;
      v_recip_municipio_ibge  := v_recip_addr.municipio_ibge;
      v_recip_ibge_source     := v_recip_addr.ibge_source;

    ELSE
      v_recip_cep            := p_delivery_recipient->>'cep';
      v_recip_logradouro     := p_delivery_recipient->>'logradouro';
      v_recip_numero         := p_delivery_recipient->>'numero';
      v_recip_complemento    := p_delivery_recipient->>'complemento';
      v_recip_bairro         := p_delivery_recipient->>'bairro';
      v_recip_municipio      := p_delivery_recipient->>'municipio';
      v_recip_uf              := UPPER(p_delivery_recipient->>'uf');
      v_recip_municipio_ibge  := NULLIF(p_delivery_recipient->>'municipio_ibge', '');
      v_recip_ibge_source     := NULLIF(p_delivery_recipient->>'ibge_source', '');

      IF COALESCE((p_delivery_recipient->>'save_as_customer_address')::boolean, false) THEN
        IF p_customer_id IS NULL THEN
          RAISE EXCEPTION 'Não é possível salvar endereço reutilizável sem cliente identificado.' USING ERRCODE = 'P0001';
        END IF;

        INSERT INTO customer_addresses (
          customer_id, cep, street, number, complement, neighborhood, city, state,
          municipio_ibge, ibge_source
        )
        VALUES (
          p_customer_id, v_recip_cep, v_recip_logradouro, v_recip_numero, v_recip_complemento,
          v_recip_bairro, v_recip_municipio, v_recip_uf, v_recip_municipio_ibge, v_recip_ibge_source
        )
        RETURNING id INTO v_recip_source_addr_id;
      END IF;
    END IF;

    INSERT INTO sale_recipients (
      sale_id, company_id, source_address_id,
      nome, cpf, cnpj, telefone,
      cep, logradouro, numero, complemento, bairro, municipio, municipio_ibge, uf, ibge_source
    )
    VALUES (
      v_sale_id, v_company_id, v_recip_source_addr_id,
      p_delivery_recipient->>'nome',
      NULLIF(p_delivery_recipient->>'cpf', ''),
      NULLIF(p_delivery_recipient->>'cnpj', ''),
      NULLIF(p_delivery_recipient->>'telefone', ''),
      v_recip_cep, v_recip_logradouro, v_recip_numero, v_recip_complemento,
      v_recip_bairro, v_recip_municipio, v_recip_municipio_ibge, v_recip_uf, v_recip_ibge_source
    );
  END IF;

  -- ─── Evento de domínio (Fase 2 — Integration Foundation) ─────────────────
  -- ÚNICA mudança funcional deste bloco em relação à versão vigente: o
  -- payload ganha sale_type/sales_channel — consumidores futuros (fiscal,
  -- BI, integrações) precisam saber a modalidade/canal sem consultar a
  -- tabela sales de novo. Retrocompatível: apenas 2 chaves novas somadas
  -- ao objeto JSON existente, nenhuma removida/renomeada.
  INSERT INTO integration_outbox (
    company_id, event_id, event_type, aggregate_type, aggregate_id, payload
  )
  VALUES (
    v_company_id,
    'sale:' || v_sale_id || ':completed',
    'sale.completed',
    'sale',
    v_sale_id::text,
    jsonb_build_object(
      'sale_id',         v_sale_id,
      'sale_number',     v_sale_number,
      'customer_id',     p_customer_id,
      'total',           ROUND(v_total, 2),
      'payment_method',  COALESCE(v_dominant_method, p_payment_method),
      'sale_date',       v_brazil_date,
      'sale_type',       p_sale_type,
      'sales_channel',   p_sales_channel
    )
  );

  RETURN jsonb_build_object(
    'id',          v_sale_id,
    'sale_number', v_sale_number,
    'total',       ROUND(v_total, 2)
  );
END;
$function$
;

NOTIFY pgrst, 'reload schema';
COMMIT;
