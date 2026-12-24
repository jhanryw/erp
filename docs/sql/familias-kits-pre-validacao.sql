-- PRÉ-VALIDAÇÃO da 202612231000 — SOMENTE LEITURA. Rodar no banco de destino ANTES de aplicar.
BEGIN TRANSACTION READ ONLY;

-- 1. O que já está aplicado (cada linha deveria ser true antes de aplicar a 202612231000).
SELECT migration, ok FROM (VALUES
  ('202609231000 kits (products.product_kind, product_kit_components, sale_item_components)',
     to_regclass('public.product_kit_components') IS NOT NULL AND to_regclass('public.sale_item_components') IS NOT NULL
     AND to_regprocedure('public.fn_variation_sellable_quantity(int,int,text)') IS NOT NULL),
  ('202609231100 venda de kits', to_regprocedure('public._consume_kit_components(int,int,int,int,int,text,int,uuid)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE proname = '_consume_kit_components')),
  ('202609231200 cancelamento/troca de kits', EXISTS (SELECT 1 FROM pg_proc WHERE proname = '_restore_kit_components')),
  ('202609231300 gestão de kits', EXISTS (SELECT 1 FROM pg_proc WHERE proname = '_kit_create_variation')),
  ('202609251000 + 202609260900 anúncios', to_regclass('public.channel_listings') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_listings' AND column_name = 'offer_key')),
  ('202609261100 pedidos de canal', to_regclass('public.channel_orders') IS NOT NULL
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_listings' AND column_name = 'stock_sync_pending')),
  ('202610091300 famílias', to_regclass('public.product_color_groups') IS NOT NULL)
) v(migration, ok);

-- 2. A migration substitui estas funções. Guarde o resultado: serve para comparar e para reverter.
--    Se o corpo em produção divergir do repositório (hotfix manual), NÃO aplique sem revisar.
SELECT p.oid::regprocedure AS funcao, md5(p.prosrc) AS corpo, pg_get_functiondef(p.oid) AS definicao
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
WHERE p.proname IN ('rpc_create_sale', 'fn_variation_sellable_quantity', '_restore_kit_components',
                    'fn_enqueue_availability_change', 'fn_kit_variation_requires_components')
ORDER BY 1;

-- 3. Deve haver UMA única assinatura de rpc_create_sale, com 20 parâmetros.
SELECT count(*) AS assinaturas, min(pronargs) AS menor, max(pronargs) AS maior FROM pg_proc WHERE proname = 'rpc_create_sale';

-- 4. Já existe algo com os nomes novos? (esperado: tudo nulo/zero na primeira aplicação)
SELECT to_regclass('public.kit_specs') AS kit_specs, to_regclass('public.kit_mix_defaults') AS kit_mix_defaults,
  (SELECT count(*) FROM information_schema.columns WHERE column_name IN ('kit_unit_index', 'max_quantity')
     AND table_name IN ('sale_item_components', 'channel_listings')) AS colunas_novas;

-- 5. Anote para comparar com a pós-validação.
SELECT count(*) AS linhas, COALESCE(sum(quantity), 0) AS pecas FROM stock_balances;

-- 6. Tem de ser 0: kit já agrupado como "cor" passaria a dar erro ao ser salvo.
SELECT count(*) AS kits_dentro_de_familia FROM public.products WHERE product_kind = 'kit' AND color_group_id IS NOT NULL;
