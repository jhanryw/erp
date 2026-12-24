-- PÓS-VALIDAÇÃO da 202612231000 — somente leitura, um único resultado.
-- Esperado: ok = true em todas as linhas. Em "estoque", comparar com 1440 linhas / 3978 peças (muda se houve venda).
WITH novas AS (
  SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname LIKE 'fn\_mix%' OR p.proname IN
    ('fn_kit_mix_candidates','fn_is_mixed_kit_variation','rpc_simulate_mix_kit','_consume_mix_units','fn_enqueue_mix_dependents',
     'rpc_create_family_kit','rpc_update_mix_kit_rules','rpc_create_sale'))
)
SELECT * FROM (VALUES
  ('1 tabelas novas', to_regclass('public.kit_specs') IS NOT NULL AND to_regclass('public.kit_mix_defaults') IS NOT NULL, ''),
  ('2 colunas novas', (SELECT count(*) = 2 FROM information_schema.columns WHERE table_schema = 'public'
       AND (table_name, column_name) IN (('sale_item_components','kit_unit_index'), ('channel_listings','max_quantity'))), ''),
  ('3 gatilhos com SECURITY DEFINER', (SELECT count(*) = 2 FROM pg_proc WHERE prosecdef
       AND proname IN ('fn_kit_variation_requires_components','fn_block_components_on_mixed_kit')), ''),
  ('4 uma assinatura de rpc_create_sale', (SELECT count(*) = 1 AND max(pronargs) = 20 FROM pg_proc WHERE proname = 'rpc_create_sale'), ''),
  ('5 sem EXECUTE para anon/authenticated', NOT EXISTS (SELECT 1 FROM novas n, (VALUES ('anon'),('authenticated')) r(x)
       WHERE has_function_privilege(r.x, n.oid, 'EXECUTE')), ''),
  ('6 tabelas novas fechadas + RLS', NOT EXISTS (SELECT 1 FROM (VALUES ('public.kit_specs'),('public.kit_mix_defaults')) t(n),
       (VALUES ('anon'),('authenticated')) r(x) WHERE has_table_privilege(r.x, t.n, 'SELECT,INSERT,UPDATE,DELETE'))
       AND (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('public.kit_specs'::regclass,'public.kit_mix_defaults'::regclass)), ''),
  ('7 integridade', (SELECT count(*) FROM public.sale_item_components WHERE kit_unit_index <> 0) = 0
       AND NOT EXISTS (SELECT 1 FROM public.stock_balances WHERE quantity < 0)
       AND NOT EXISTS (SELECT 1 FROM public.products WHERE product_kind = 'kit' AND color_group_id IS NOT NULL), ''),
  ('8 estoque', true, (SELECT count(*) || ' linhas / ' || COALESCE(sum(quantity), 0) || ' peças' FROM public.stock_balances))
) v(verificacao, ok, detalhe)
ORDER BY 1;
