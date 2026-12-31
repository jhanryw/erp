-- Validação pós-migration da Meta CAPI. SOMENTE LEITURA (um único SELECT).
-- Rode no SQL Editor de produção. Todas as linhas devem mostrar ok = true.

WITH t AS (SELECT to_regclass('public.meta_capi_events') AS oid),
f AS (SELECT to_regprocedure('public.rpc_meta_capi_claim(integer,text[],integer,text)') AS oid)
SELECT item, ok, detalhe FROM (
  SELECT 1 AS n, 'tabela meta_capi_events existe' AS item, t.oid IS NOT NULL AS ok, '' AS detalhe FROM t
  UNION ALL
  SELECT 2, 'RLS ligada', c.relrowsecurity, '' FROM t JOIN pg_class c ON c.oid = t.oid
  UNION ALL
  SELECT 3, 'uma linha por venda e por evento', count(*) = 2, string_agg(conname, ', ')
    FROM t JOIN pg_constraint k ON k.conrelid = t.oid AND k.contype = 'u'
  UNION ALL
  SELECT 4, 'anon/authenticated sem acesso à tabela',
    NOT (has_table_privilege('anon', t.oid, 'SELECT,INSERT,UPDATE,DELETE')
      OR has_table_privilege('authenticated', t.oid, 'SELECT,INSERT,UPDATE,DELETE')), '' FROM t
  UNION ALL
  SELECT 5, 'função de claim existe e é restrita',
    f.oid IS NOT NULL
      AND NOT has_function_privilege('anon', f.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', f.oid, 'EXECUTE')
      AND has_function_privilege('service_role', f.oid, 'EXECUTE'), '' FROM f
  UNION ALL
  SELECT 6, 'nenhum evento na fila ou enviado', count(*) = 0, count(*) || ' linha(s)'
    FROM public.meta_capi_events
  UNION ALL
  SELECT 7, 'automação desligada (nenhuma empresa ligada)',
    count(*) FILTER (WHERE settings->>'automation_enabled' = 'true') = 0,
    count(*) || ' integração(ões) Meta cadastrada(s)'
    FROM public.company_integrations WHERE provider = 'meta'
  UNION ALL
  SELECT 8, 'nenhum token da Meta salvo ainda', count(*) = 0, count(*) || ' token(s)'
    FROM public.integration_secrets s
    JOIN public.company_integrations i ON i.id = s.integration_id
    WHERE i.provider = 'meta'
  UNION ALL
  SELECT 9, 'agendamento criado (a cada 5 min)',
    count(*) = 1, coalesce(max(schedule), 'não agendado')
    FROM cron.job WHERE jobname = 'meta-capi-run'
) x
ORDER BY n;
