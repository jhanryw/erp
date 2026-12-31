-- =============================================================================
-- 202612301100_meta_capi_cron.sql
--
-- Agenda o processamento da fila da Meta a cada 5 minutos. Aplicar SOMENTE
-- depois de:
--   1. 202612301000 aplicada;
--   2. deploy do app com a rota /api/jobs/meta-capi/run;
--   3. secret 'cron_secret' no vault igual à env CRON_SECRET (ver 202609091204).
--
-- Rodar o job NÃO ativa envio nenhum: sem integração configurada, ou com a
-- automação desligada e sem histórico enfileirado, a rota não envia nada.
--
-- Para desativar: SELECT cron.unschedule('meta-capi-run');
-- =============================================================================

DO $$
BEGIN
  IF to_regclass('public.meta_capi_events') IS NULL THEN
    RAISE EXCEPTION 'Aplique 202612301000_meta_capi_events.sql antes.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'cron_secret') THEN
    RAISE EXCEPTION 'Secret cron_secret não existe no vault (ver 202609091204).';
  END IF;
END $$;

SELECT cron.schedule(
  'meta-capi-run',
  '*/5 * * * *',
  $$
  SELECT net.http_post(
    url     := 'https://santtorini.qarvon.com/api/jobs/meta-capi/run',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || (
        SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret'
      )
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);
