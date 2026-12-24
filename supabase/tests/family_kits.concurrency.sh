#!/usr/bin/env bash
# family_kits.concurrency.sh — duas sessões reais disputando o mesmo estoque.
#   1. sortido × sortido: estoque para UM kit → uma venda, uma recusa, nada negativo.
#   2. venda física × sortido: a unidade avulsa leva o que o sortido precisava.
# Deixa dados commitados: SOMENTE banco de teste descartável, NUNCA produção.
#   DATABASE_URL=postgres://... bash supabase/tests/family_kits.concurrency.sh
set -euo pipefail
: "${DATABASE_URL:?defina DATABASE_URL (banco de TESTE)}"
PSQL=(psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -XqtA)
TAG="famconc-$(date +%s)-$$"

"${PSQL[@]}" >/dev/null <<SQL
DO \$\$
DECLARE c int; u uuid := gen_random_uuid(); loc int; cat int; fam bigint; tc int; col int; p int; v int; r record;
BEGIN
  INSERT INTO companies (name, slug) VALUES ('TESTE FAMILIA CONC', '$TAG') RETURNING id INTO c;
  INSERT INTO auth.users (id) VALUES (u);
  INSERT INTO users (id, name, role, company_id) VALUES (u, '$TAG', 'admin', c);
  INSERT INTO stock_locations (company_id, name, slug, is_main_store, priority) VALUES (c, 'Loja', 'loja', true, 1) RETURNING id INTO loc;
  INSERT INTO categories (name, slug, company_id) VALUES ('Conc', '$TAG', c) RETURNING id INTO cat;
  INSERT INTO product_color_groups (company_id, name) VALUES (c, 'Conc') RETURNING id INTO fam;
  SELECT id INTO tc FROM variation_types WHERE slug = 'cor';
  IF tc IS NULL THEN INSERT INTO variation_types (name, slug) VALUES ('Cor', 'cor') RETURNING id INTO tc; END IF;
  FOR r IN SELECT * FROM (VALUES ('a'), ('b')) x(k) LOOP
    INSERT INTO variation_values (variation_type_id, value, slug) VALUES (tc, r.k || '$TAG', r.k || '$TAG') RETURNING id INTO col;
    INSERT INTO products (name, sku, category_id, base_cost, base_price, company_id, tipo, modelo, ano, color_group_id)
      VALUES ('Conc ' || r.k, r.k || '$TAG', cat, 1, 10, c, 'calcinha', r.k, '2026', fam) RETURNING id INTO p;
    INSERT INTO product_variations (product_id, sku_variation) VALUES (p, '$TAG-' || r.k) RETURNING id INTO v;
    INSERT INTO product_variation_attributes (product_variation_id, variation_type_id, variation_value_id) VALUES (v, tc, col);
  END LOOP;
  PERFORM public.rpc_create_family_kit(u,
    jsonb_build_object('family_id', fam, 'composition_type', 'mixed', 'pieces', 2, 'min_colors', 2, 'max_per_color', 1, 'signature', '$TAG'),
    jsonb_build_object('name', 'Kit $TAG', 'sku', '$TAG-K', 'base_price', 20, 'category_id', cat),
    jsonb_build_array(jsonb_build_object('sku_variation', '$TAG-K1')));
END \$\$;
SQL

read -r USER_ID LOC VA VB KIT <<<"$("${PSQL[@]}" -F ' ' -c "SELECT u.id, l.id,
  (SELECT id FROM product_variations WHERE sku_variation='$TAG-a'), (SELECT id FROM product_variations WHERE sku_variation='$TAG-b'),
  (SELECT id FROM product_variations WHERE sku_variation='$TAG-K1')
  FROM users u JOIN stock_locations l ON l.company_id = u.company_id WHERE u.name='$TAG'")"

reset_stock() {
  "${PSQL[@]}" >/dev/null -c "SET app.stock_rpc='1'; INSERT INTO stock_balances(product_variation_id, stock_location_id, quantity)
    VALUES ($VA,$LOC,${1:-1}), ($VB,$LOC,${1:-1}) ON CONFLICT (product_variation_id, stock_location_id) DO UPDATE SET quantity=EXCLUDED.quantity"
}
sell() { # $1 = variação, $2 = segundos segurando o lock, $3 = quantidade
  "${PSQL[@]}" -c "BEGIN; SELECT public.rpc_create_sale(p_customer_id=>NULL, p_seller_id=>'$USER_ID', p_payment_method=>'pix'::payment_method,
    p_sale_origin=>NULL, p_discount_amount=>0, p_cashback_used=>0, p_shipping_charged=>0, p_notes=>'conc',
    p_items=>jsonb_build_array(jsonb_build_object('product_variation_id',$1,'quantity',${3:-1},'unit_price',10,'unit_cost',1)),
    p_system_user_id=>'$USER_ID', p_stock_mode=>'online_priority'); SELECT pg_sleep($2); COMMIT;" >/dev/null 2>&1
}
balances() { "${PSQL[@]}" -c "SELECT string_agg(quantity::text, ',' ORDER BY product_variation_id) FROM stock_balances WHERE product_variation_id IN ($VA,$VB)"; }

race() { # $1 = primeira venda, $2 = segunda, $3 = rótulo, $4 = saldos esperados
  reset_stock "${5:-1}"
  sell "$1" 2 "${5:-1}" & first=$!
  sleep 0.5
  second_ok=0; sell "$2" 0 "${5:-1}" && second_ok=1
  first_ok=0; wait $first && first_ok=1
  got="$(balances)"
  if [[ $first_ok == 1 && $second_ok == 0 && "$got" == "$4" ]]; then echo "ok  $3 (saldos $got)"
  else echo "FALHOU $3: primeira=$first_ok segunda=$second_ok saldos=$got"; exit 1; fi
}

race "$KIT" "$KIT" "sortido x sortido" "0,0"
race "$VA" "$KIT" "venda física x sortido" "0,1"
# pedidos de VÁRIOS kits disputando o mesmo estoque: um leva tudo, o outro é recusado inteiro
race "$KIT" "$KIT" "pedido multi-kit x pedido multi-kit" "0,0" 4
race "$VA" "$KIT" "venda física em quantidade x pedido multi-kit" "0,4" 4
echo "family_kits.concurrency: OK"
