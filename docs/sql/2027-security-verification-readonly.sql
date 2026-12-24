-- =============================================================================
-- 2027 — VERIFICAÇÃO DE SEGURANÇA · SOMENTE LEITURA
-- =============================================================================
-- Onde rodar : SQL Editor do Supabase de PRODUÇÃO (confira o projeto antes).
-- Como rodar : UMA consulta por vez (V00 → V14). O editor mostra só o último
--              resultado. Copie cada saída com o identificador.
-- Garantias  : só SELECT sobre catálogos e agregados. Não chama RPC de negócio,
--              não usa SET ROLE, não altera nada, não devolve dado pessoal nem
--              corpo de função. V11 lê pg_cron sem a coluna `command`.
-- Se der erro: cole a mensagem. "relation does not exist" é um achado.
-- =============================================================================

-- ===== V00 | Onde estou ======================================================
SELECT current_database() AS banco, current_user AS papel, now() AS agora,
       current_setting('server_version') AS versao;

-- ===== V01 | Resumo de tabelas sem RLS (compare com as 46 de 06/11) ==========
SELECT count(*) FILTER (WHERE NOT c.relrowsecurity) AS sem_rls,
       count(*) FILTER (WHERE NOT c.relrowsecurity AND has_table_privilege('anon', c.oid, 'SELECT')) AS sem_rls_anon_le,
       count(*) FILTER (WHERE NOT c.relrowsecurity AND has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE')) AS sem_rls_anon_escreve,
       count(*) AS tabelas_total
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r','p');

-- ===== V02 | Matriz por tabela (todas sem RLS ou com grant a anon) ===========
SELECT c.relname AS tabela, c.relrowsecurity AS rls,
  (SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_s, has_table_privilege('anon',c.oid,'INSERT') AS anon_i,
  has_table_privilege('anon',c.oid,'UPDATE') AS anon_u, has_table_privilege('anon',c.oid,'DELETE') AS anon_d,
  has_table_privilege('authenticated',c.oid,'SELECT') AS auth_s,
  has_table_privilege('authenticated',c.oid,'INSERT,UPDATE,DELETE') AS auth_escreve,
  EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='company_id' AND NOT a.attisdropped) AS tem_company_id
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','p')
  AND (NOT c.relrowsecurity OR has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
ORDER BY c.relrowsecurity, c.relname;

-- ===== V03 | VIEWS e MATERIALIZED VIEWS (nunca verificado antes) =============
-- View sem security_invoker roda como o dono e IGNORA o RLS das tabelas.
-- Matview não tem RLS: quem tem SELECT vê todas as empresas.
SELECT c.relname AS objeto, CASE c.relkind WHEN 'v' THEN 'view' ELSE 'matview' END AS tipo,
  coalesce(array_to_string(c.reloptions,','),'') ILIKE '%security_invoker=true%'
    OR coalesce(array_to_string(c.reloptions,','),'') ILIKE '%security_invoker=on%' AS security_invoker,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_le,
  has_table_privilege('authenticated',c.oid,'SELECT') AS auth_le,
  has_table_privilege('anon',c.oid,'INSERT,UPDATE,DELETE') AS anon_escreve,
  EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='company_id' AND NOT a.attisdropped) AS tem_company_id
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('v','m')
ORDER BY anon_le DESC, auth_le DESC, c.relname;

-- ===== V04 | Estado da vw_dre_mensal =========================================
SELECT c.relkind, pg_get_userbyid(c.relowner) AS dono, c.reloptions, c.relacl::text AS acl,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_le,
  has_table_privilege('authenticated',c.oid,'SELECT') AS auth_le,
  pg_get_viewdef(c.oid) ILIKE '%sale_adjustments%' AS tem_cancelamento_parcial,
  pg_get_viewdef(c.oid) ILIKE '%tarifas_marketplace%' AS tem_tarifas_marketplace,
  pg_get_viewdef(c.oid) ILIKE '%cancelled_at%' AS tem_reversao_por_data,
  pg_get_viewdef(c.oid) ILIKE '%payment_status%' AS filtra_payment_status
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname='vw_dre_mensal';

-- ===== V05 | Funções SECURITY DEFINER (todas, exceto triggers) ===============
SELECT p.oid::regprocedure::text AS funcao,
  has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,
  has_function_privilege('authenticated',p.oid,'EXECUTE') AS auth_exec,
  coalesce(array_to_string(p.proconfig,',') ILIKE '%search_path%', false) AS search_path_fixo,
  p.prosrc ILIKE '%auth.uid()%' AS menciona_auth_uid,
  p.prosrc ILIKE '%company_id%' AS menciona_company_id,
  p.prosrc ~* '(insert\s+into|update\s+[a-z_."]+\s+set|delete\s+from)' AS escreve,
  p.prosrc ~* '\mexecute\M' AS sql_dinamico
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.prosecdef AND p.prorettype <> 'trigger'::regtype
ORDER BY anon_exec DESC, auth_exec DESC, escreve DESC, 1;

-- ===== V06 | Policies permissivas (USING/CHECK true) =========================
SELECT schemaname, tablename, policyname, cmd, roles::text AS papeis,
       qual='true' AS using_true, with_check='true' AS check_true
FROM pg_policies
WHERE schemaname IN ('public','storage') AND (qual='true' OR with_check='true')
ORDER BY 1,2,3;

-- ===== V07 | Isolamento: policies sem referência a empresa/usuário ===========
SELECT tablename, policyname, cmd, roles::text AS papeis
FROM pg_policies
WHERE schemaname='public'
  AND coalesce(qual,'')||coalesce(with_check,'') !~* '(company_id|current_company_id|auth\.uid)'
ORDER BY 1,2;

-- ===== V08 | Quantas empresas têm dados (define o impacto de cross-tenant) ===
SELECT 'companies' AS origem, count(*) AS qtd FROM public.companies
UNION ALL SELECT 'users: empresas distintas', count(DISTINCT company_id) FROM public.users
UNION ALL SELECT 'sales: empresas distintas', count(DISTINCT company_id) FROM public.sales
UNION ALL SELECT 'products: empresas distintas', count(DISTINCT company_id) FROM public.products;

-- ===== V09 | Histórico de migrations (existe agora?) =========================
SELECT to_regclass('supabase_migrations.schema_migrations') AS historico_cli;

-- ===== V10 | Impressões digitais das migrations posteriores a 06/11 ==========
SELECT '202610151000 histórico CRT' AS migration,
       to_regclass('public.company_fiscal_regime_history') IS NOT NULL AS presente
UNION ALL SELECT '202611181000 status scheduled',
  EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fe_scheduled_requires_payment_plan')
UNION ALL SELECT '202611191000 fn_settle', to_regprocedure('public.fn_settle_scheduled_payments()') IS NOT NULL
UNION ALL SELECT '202611231000 sale_adjustments', to_regclass('public.sale_adjustments') IS NOT NULL
UNION ALL SELECT '202611231100 DRE com ajustes',
  coalesce(pg_get_viewdef(to_regclass('public.vw_dre_mensal')) ILIKE '%sale_adjustments%', false);
-- (202611191100, o job do pg_cron, aparece em V11.)

-- ===== V11 | Jobs agendados (sem o comando) ==================================
SELECT jobid, jobname, schedule, active FROM cron.job ORDER BY jobid;

-- ===== V12 | Default privileges (origem de novas exposições) =================
SELECT pg_get_userbyid(defaclrole) AS dono, defaclnamespace::regnamespace::text AS schema,
       defaclobjtype AS tipo, defaclacl::text AS acl
FROM pg_default_acl ORDER BY 2,3,1;

-- ===== V13 | Schemas publicados e papéis que ignoram RLS =====================
SELECT rolname, rolbypassrls,
       ARRAY(SELECT c FROM unnest(rolconfig) c WHERE c LIKE 'pgrst.db%') AS pgrst
FROM pg_roles WHERE rolname IN ('anon','authenticated','authenticator','service_role');

-- ===== V14 | Storage: buckets públicos (imagens) =============================
SELECT id, public, file_size_limit FROM storage.buckets ORDER BY id;
