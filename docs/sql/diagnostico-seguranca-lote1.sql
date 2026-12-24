-- =============================================================================
-- LOTE 1 (REVISADO) — EXPOSIÇÃO DE DADOS: camadas separadas   · SOMENTE LEITURA
-- Execute UMA consulta por vez, na ordem R01 → R02 → R03 → F01 → F02 → F11.
-- O SQL Editor mostra só o último resultado: rode e copie cada uma separadamente.
-- Todas leem apenas catálogos (pg_namespace, pg_class, pg_policies, pg_roles,
-- pg_default_acl). Nenhuma lê linhas de tabelas de negócio, chama RPC, exibe
-- expressões de policy, senhas, tokens ou dados pessoais.
-- Camadas que estas consultas separam:
--   R01 = permissão no SCHEMA (sem USAGE no schema, nada abaixo importa)
--   R02 = ORIGEM dos privilégios (default privileges: explica por que "tudo" é concedido)
--   R03 = papéis (bypass de RLS) e configuração visível do PostgREST
--   F01 = RLS ligado/desligado + nº de policies (tabelas não vistas antes)
--   F02 = policies das tabelas centrais (existência, comando, papéis, filtro de empresa)
--   F11 = tabelas SEM RLS legíveis por anon (tamanho estimado da exposição)
-- =============================================================================

-- ===== R01 | Permissão de uso dos schemas para anon/authenticated (NOVA) ========
-- Finalidade: confirmar se anon/authenticated sequer "enxergam" cada schema.
-- Custo: BAIXO. Schemas inexistentes simplesmente não aparecem.
SELECT n.nspname AS schema,
       has_schema_privilege('anon',          n.oid, 'USAGE') AS anon_usage,
       has_schema_privilege('authenticated', n.oid, 'USAGE') AS authenticated_usage,
       has_schema_privilege('service_role',  n.oid, 'USAGE') AS service_role_usage,
       (SELECT count(*) FROM pg_class c WHERE c.relnamespace = n.oid AND c.relkind IN ('r','p')) AS tabelas
FROM pg_namespace n
WHERE n.nspname IN ('public','crm','messaging','attribution','analytics','capi_queue',
                    'storage','auth','vault','cron','graphql_public','extensions')
ORDER BY n.nspname;

-- ===== R02 | Privilégios padrão para objetos novos (default privileges) (NOVA) ==
-- Finalidade: explicar a origem dos GRANTs amplos. Custo: BAIXO.
-- A coluna acl lista apenas papéis e letras de privilégio (a=INSERT, r=SELECT,
-- w=UPDATE, d=DELETE, x=REFERENCES, t=TRIGGER, X=EXECUTE, U=USAGE...).
SELECT pg_get_userbyid(d.defaclrole)                  AS dono_que_cria,
       d.defaclnamespace::regnamespace::text          AS schema,
       CASE d.defaclobjtype WHEN 'r' THEN 'tabelas' WHEN 'S' THEN 'sequences'
                            WHEN 'f' THEN 'funcoes' WHEN 'T' THEN 'tipos' ELSE d.defaclobjtype::text END AS tipo_objeto,
       d.defaclacl::text                              AS acl_padrao
FROM pg_default_acl d
ORDER BY 2, 3, 1;

-- ===== R03 | Papéis relevantes e configuração PostgREST visível no banco (NOVA) ==
-- Finalidade: saber quem ignora RLS e se o banco guarda a lista de schemas expostos.
-- Custo: BAIXO. Só lista configs que começam com 'pgrst.db_' (não mostra segredos).
-- Se a coluna config_pgrst vier vazia, a lista de schemas publicados NÃO está no
-- banco: ela vem da variável de ambiente PGRST_DB_SCHEMAS do container do PostgREST
-- (ver instruções na mensagem — copie somente o valor dessa variável, nunca as chaves).
SELECT r.rolname AS papel, r.rolsuper AS superuser, r.rolbypassrls AS ignora_rls,
       r.rolcanlogin AS pode_logar,
       ARRAY(SELECT c FROM unnest(r.rolconfig) c WHERE c LIKE 'pgrst.db\_%' ESCAPE '\') AS config_pgrst
FROM pg_roles r
WHERE r.rolname IN ('anon','authenticated','service_role','authenticator','postgres',
                    'supabase_admin','supabase_auth_admin','supabase_storage_admin')
ORDER BY r.rolname;

-- ===== F01 | RLS das tabelas que ficaram fora do Q11A (REVISADA) ================
-- Mudanças: usa a mesma ordenação do Q11A e inclui "forçado". Custo: BAIXO.
-- Lista as tabelas com nome alfabeticamente depois de 'push_send_logs'
-- (inclui sales, sale_*, stock_*, suppliers, users, wholesale_* …).
SELECT c.relname AS tabela,
       c.relrowsecurity      AS rls_ligado,
       c.relforcerowsecurity AS rls_forcado,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname > 'push_send_logs'
ORDER BY c.relrowsecurity, c.relname;

-- ===== F02 | Policies das tabelas centrais (REVISADA) ===========================
-- Mudanças: acrescenta tabelas com dados pessoais/operacionais; não retorna a
-- expressão da policy (só flags). Custo: BAIXO.
-- Leitura: "filtra_empresa = false" com using_true = false significa que a policy
-- usa outro critério (ex.: auth.uid() ou role) — não é automaticamente insegura.
SELECT tablename AS tabela, policyname AS policy, cmd, roles::text AS papeis,
       (qual = 'true')       AS using_true,
       (with_check = 'true') AS check_true,
       (coalesce(qual,'') ILIKE '%company_id%' OR coalesce(with_check,'') ILIKE '%company_id%') AS filtra_empresa,
       (coalesce(qual,'') ILIKE '%auth.uid()%' OR coalesce(with_check,'') ILIKE '%auth.uid()%') AS usa_auth_uid
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('sales','sale_items','sale_payments','sale_recipients','sale_push_notifications',
                    'stock','stock_balances','stock_movements','stock_locations','stock_lots',
                    'customers','users','products','product_variations','finance_entries',
                    'crm_messages','crm_conversations','crm_persons','fiscal_documents')
ORDER BY tablename, policyname;

-- ===== F11 | Tabelas SEM RLS legíveis por anon, com tamanho estimado (REVISADA) ==
-- Mudanças: usa a estatística do catálogo (não lê as tabelas); -1 = nunca analisada
-- (tratado como "desconhecido"); mostra também o privilégio de escrita; compara por
-- oid (a versão anterior montava o nome como texto e quebraria). Custo: BAIXO.
SELECT c.relname AS tabela,
       CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS linhas_estimadas,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_le,
       has_table_privilege('anon', c.oid, 'INSERT') AS anon_insere,
       has_table_privilege('anon', c.oid, 'UPDATE') AS anon_atualiza,
       has_table_privilege('anon', c.oid, 'DELETE') AS anon_apaga
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity
  AND has_table_privilege('anon', c.oid, 'SELECT')
ORDER BY 2 DESC NULLS LAST, 1;
