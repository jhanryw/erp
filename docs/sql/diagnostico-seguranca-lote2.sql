-- =============================================================================
-- LOTE 2 — OPERAÇÃO (jobs, fila, vendas Nuvemshop) E DEPENDÊNCIAS   · SOMENTE LEITURA
-- Rode UMA consulta por vez. Ordem: 2A (F03, F03B, F04A, F04B, F05) e depois 2B (R04, R05, R06, R07, R08, F11).
-- Nenhuma consulta lê dado pessoal, comando de job, texto de erro, corpo de função,
-- IP de cliente ou texto de query. R06 devolve apenas indicadores booleanos.
-- =============================================================================

-- ################ LOTE 2A — OPERAÇÃO ################

-- ===== F03 | Jobs agendados no pg_cron (sem o comando) ==========================
-- O comando (coluna `command`) é omitido de propósito: pode conter segredos.
-- Custo: BAIXO. Se der "permission denied for schema cron", cole o erro.
SELECT jobid, jobname, schedule, active FROM cron.job ORDER BY jobid;

-- ===== F03B | Últimas execuções por job (agregado; sem mensagens de retorno) ====
-- Custo: BAIXO/MÉDIO. Mostra se os jobs agendados realmente rodam e se falham.
SELECT jobid, status, count(*) AS execucoes, min(start_time) AS primeira, max(start_time) AS ultima
FROM cron.job_run_details
WHERE start_time >= now() - interval '14 days'
GROUP BY jobid, status
ORDER BY jobid, status;

-- ===== F04A | Fila outbox: por tipo e status (REVISADA) =========================
-- Mudanças: usa to_jsonb para não falhar se faltar coluna opcional; mostra idade e
-- se ainda chegam eventos novos (mais_recente). Custo: BAIXO.
SELECT to_jsonb(o)->>'event_type' AS tipo_evento, o.status, count(*) AS qtd,
       min(o.created_at) AS mais_antigo, max(o.created_at) AS mais_recente,
       count(*) FILTER (WHERE coalesce((to_jsonb(o)->>'attempts')::int,0) > 0) AS com_tentativas
FROM public.integration_outbox o
GROUP BY 1,2 ORDER BY 3 DESC;

-- ===== F04B | Entregas geradas a partir do outbox ===============================
-- Custo: BAIXO. Se retornar 0, nenhum processador criou entregas (fila nunca consumida).
SELECT status, count(*) AS qtd, min(created_at) AS primeira, max(created_at) AS ultima
FROM public.integration_event_deliveries GROUP BY 1 ORDER BY 1;

-- ===== F05 | Vendas da Nuvemshop pelo texto das observações (REVISADA) ===========
-- Mudanças: sem filtrar canal (as vendas antigas têm canal nulo) e sem expor nada
-- além de contagens e datas. Custo: MÉDIO (lê o campo de observações de ~700 vendas).
WITH v AS (
  SELECT s.id AS sale_id, s.status::text AS status, s.created_at,
         substring(to_jsonb(s)->>'notes' FROM 'Pedido Nuvemshop #([0-9]+)') AS pedido_externo
  FROM public.sales s
  WHERE to_jsonb(s)->>'notes' ILIKE '%Pedido Nuvemshop #%'
)
SELECT count(*) AS vendas_com_texto_nuvemshop,
       count(DISTINCT pedido_externo) AS pedidos_externos_distintos,
       count(*) FILTER (WHERE status NOT IN ('cancelled','returned')) AS vendas_ativas,
       (SELECT count(*) FROM (SELECT pedido_externo FROM v
                              WHERE status NOT IN ('cancelled','returned')
                              GROUP BY 1 HAVING count(*) > 1) d) AS pedidos_com_mais_de_uma_venda_ativa,
       min(created_at) AS primeira, max(created_at) AS ultima
FROM v;

-- ################ LOTE 2B — DEPENDÊNCIAS ENTRE APLICAÇÕES ################

-- ===== R04 | Quem se conecta ao banco (agregado, sem IP e sem texto de query) ====
-- Finalidade: identificar serviços que acessam o Postgres diretamente (n8n, Chatwoot,
-- outras apps). Custo: BAIXO. Pode mostrar menos linhas se o seu papel não enxergar
-- sessões de outros usuários — isso também é informação.
SELECT coalesce(usename,'(interno)') AS papel, coalesce(nullif(application_name,''),'(sem nome)') AS aplicacao,
       state AS estado, count(*) AS conexoes
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY 1,2,3 ORDER BY 4 DESC, 1, 2;

-- ===== R05 | Tabelas publicadas no Realtime (somente nomes) =====================
-- Finalidade: saber se algum cliente assina mudanças (o que exige SELECT/RLS corretos
-- para os papéis). Custo: BAIXO.
SELECT schemaname AS schema, tablename AS tabela
FROM pg_publication_tables WHERE pubname = 'supabase_realtime' ORDER BY 1, 2;

-- ===== R06 | Funções SECURITY DEFINER executáveis por anon/authenticated (indicadores) ==
-- Finalidade: distinguir "função exposta" de "função exposta SEM validação interna".
-- NÃO retorna o corpo; só booleanos de busca de texto. É um INDÍCIO, não prova:
-- "menciona_auth" não garante que a validação esteja correta, e a falta dela não
-- prova ausência de proteção. Custo: BAIXO/MÉDIO.
SELECT p.proname AS funcao, pg_get_function_identity_arguments(p.oid) AS argumentos,
       has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon_executa,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_executa,
       (p.prosrc ILIKE '%auth.uid()%')                           AS menciona_auth_uid,
       (p.prosrc ILIKE '%auth.role()%' OR p.prosrc ILIKE '%request.jwt%') AS menciona_role_jwt,
       (p.prosrc ILIKE '%company_id%')                           AS menciona_company_id,
       (p.prosrc ~* '(insert\s+into|update\s+[a-z_."]+\s+set|delete\s+from)') AS escreve_dados,
       (p.prosrc ILIKE '%raise exception%')                      AS tem_validacoes
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.prosecdef
  AND p.prorettype <> 'trigger'::regtype
  AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
ORDER BY escreve_dados DESC, p.proname;

-- ===== R07 | RLS dos schemas publicados que NÃO são deste ERP (somente nomes) ====
-- Finalidade: crm, messaging, attribution, analytics e capi_queue estão publicados no
-- PostgREST (R03) e `authenticated` tem privilégios padrão nelas (R02). Se RLS estiver
-- desligado, qualquer usuário autenticado acessa essas tabelas. Custo: BAIXO.
SELECT n.nspname AS schema, c.relname AS tabela, c.relrowsecurity AS rls_ligado,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname) AS policies,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_le,
       has_table_privilege('authenticated', c.oid, 'UPDATE') AS authenticated_atualiza
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('crm','messaging','attribution','analytics','capi_queue') AND c.relkind IN ('r','p')
ORDER BY c.relrowsecurity, n.nspname, c.relname;

-- ===== R08 | Quem pode ser "authenticated": contagem de usuários (AGREGADA) ======
-- Finalidade: saber o tamanho do grupo de contas que passa a ter o papel `authenticated`.
-- NÃO retorna e-mails, ids nem telefones. Custo: BAIXO. Se `is_anonymous` não existir
-- na sua versão do GoTrue, o to_jsonb evita o erro (coluna aparece como nula).
SELECT count(*) AS usuarios_total,
       count(*) FILTER (WHERE email_confirmed_at IS NOT NULL) AS com_email_confirmado,
       count(*) FILTER (WHERE (to_jsonb(u)->>'is_anonymous')::boolean IS TRUE) AS anonimos,
       min(created_at) AS primeiro_cadastro, max(created_at) AS ultimo_cadastro,
       max(last_sign_in_at) AS ultimo_login
FROM auth.users u;

-- ===== F11 | (reenvio) Tabelas SEM RLS legíveis por anon, com tamanho estimado ====
-- Você colou o texto da consulta em vez do resultado. Rode no editor e cole a TABELA
-- de resultado. Custo: BAIXO (estatística do catálogo; não lê as tabelas).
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
