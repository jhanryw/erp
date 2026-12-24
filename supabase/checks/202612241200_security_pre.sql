-- SOMENTE LEITURA. Guardar o resultado antes de aplicar 202612241200.
SELECT jsonb_pretty(jsonb_build_object(
 'funcoes', (SELECT jsonb_agg(x) FROM (SELECT p.oid::regprocedure::text AS funcao,
     has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
     has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
     has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
   FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.prorettype <> 'trigger'::regtype
     AND p.prosrc ~* '\m(insert into|update|delete from)\M'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
   ORDER BY 1) x),
 'tabelas', (SELECT jsonb_agg(x) FROM (SELECT c.relname, c.relrowsecurity AS rls, c.relacl::text AS acl
   FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('companies','customer_addresses','sale_shipping','stock','stock_lots')) x),
 'policies', (SELECT jsonb_agg(x) FROM (SELECT tablename, policyname, cmd, roles::text, qual, with_check
   FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('stock','stock_lots','products','product_variations')) x),
 'stock_tem_company_id', EXISTS (SELECT 1 FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'stock' AND column_name = 'company_id'),
 'linhas_de_stock_sem_empresa', (SELECT count(*) FROM public.stock WHERE company_id IS NULL),
 'authenticated_le_produtos', has_table_privilege('authenticated','public.products','SELECT') AND has_table_privilege('authenticated','public.product_variations','SELECT'),
 'migration_202612251000_aplicada', to_regclass('public.catalog_profiles') IS NOT NULL,
 'current_company_id_existe', to_regprocedure('public.current_company_id()') IS NOT NULL
)) AS antes;
