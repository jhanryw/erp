-- SOMENTE LEITURA. Depois de aplicar 202612241200: todas as linhas devem dar ok = true.
WITH fn AS (SELECT p.oid FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
  'rpc_find_or_create_crm_person_by_identity','rpc_pagar_repasse_motoboy','release_stale_pedido_locks',
  'rpc_claim_outbox_events','rpc_claim_event_deliveries','rpc_update_products_by_sku_batch',
  'rpc_stock_transfer_bulk','rpc_set_primary_media','rpc_stock_entry','rpc_apply_crm_message_status',
  'rpc_stock_initialize','rpc_transfer_stock','rpc_decrease_online_sale_stock',
  'rpc_stock_adjust','rpc_cancel_sale','rpc_return_sale','rpc_process_exchange')),
tb AS (SELECT c.oid, c.relname, c.relrowsecurity FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
  AND c.relname IN ('companies','customer_addresses','sale_shipping','stock','stock_lots'))
SELECT 'funções fechadas a anon e authenticated' AS item,
  NOT EXISTS (SELECT 1 FROM fn WHERE has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('authenticated', oid, 'EXECUTE')) AS ok
UNION ALL SELECT 'funções abertas a service_role', NOT EXISTS (SELECT 1 FROM fn WHERE NOT has_function_privilege('service_role', oid, 'EXECUTE'))
UNION ALL SELECT 'RLS ligado nas 5 tabelas', NOT EXISTS (SELECT 1 FROM tb WHERE NOT relrowsecurity)
UNION ALL SELECT 'anon sem acesso às 5 tabelas', NOT EXISTS (SELECT 1 FROM tb WHERE has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE'))
UNION ALL SELECT 'authenticated não grava', NOT EXISTS (SELECT 1 FROM tb WHERE has_table_privilege('authenticated', oid, 'INSERT,UPDATE,DELETE'))
UNION ALL SELECT 'authenticated não lê empresa/endereço/entrega', NOT EXISTS (SELECT 1 FROM tb WHERE relname NOT LIKE 'stock%' AND has_table_privilege('authenticated', oid, 'SELECT'))
UNION ALL SELECT 'só a policy por empresa no estoque', NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
  AND tablename IN ('stock','stock_lots') AND policyname NOT IN ('stock_select_company','stock_lots_select_company'));
