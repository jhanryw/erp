-- =============================================================================
-- 202612301000_meta_capi_events.sql
--
-- Meta Conversions API: controle e fila dos eventos Purchase.
-- Uma linha por venda (histórico, automático e teste usam a MESMA linha), o que
-- garante no banco que uma venda nunca gera dois eventos.
--
-- Não guarda dado pessoal: normalização e hash acontecem só no envio.
-- 100% aditiva. Não altera vendas, funções de venda, outbox nem PDV.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.meta_capi_events (
  id            BIGSERIAL     PRIMARY KEY,
  company_id    INT           NOT NULL REFERENCES public.companies(id),
  sale_id       INT           NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  event_id      TEXT          NOT NULL,
  source        TEXT          NOT NULL CHECK (source IN ('auto', 'history', 'test')),
  status        TEXT          NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'processing', 'sent', 'failed', 'skipped', 'too_old')),
  action_source TEXT,
  event_time    TIMESTAMPTZ   NOT NULL,
  value         NUMERIC(12,2) NOT NULL DEFAULT 0,
  attempts      INT           NOT NULL DEFAULT 0,
  available_at  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  locked_at     TIMESTAMPTZ,
  locked_by     TEXT,
  last_error    TEXT,
  fbtrace_id    TEXT,
  sent_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_meta_capi_events_sale  UNIQUE (company_id, sale_id),
  CONSTRAINT uq_meta_capi_events_event UNIQUE (event_id)
);

CREATE INDEX IF NOT EXISTS idx_meta_capi_events_queue
  ON public.meta_capi_events (company_id, status, available_at);
CREATE INDEX IF NOT EXISTS idx_meta_capi_events_recent
  ON public.meta_capi_events (company_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_meta_capi_events_touch_updated_at ON public.meta_capi_events;
CREATE TRIGGER trg_meta_capi_events_touch_updated_at
  BEFORE UPDATE ON public.meta_capi_events
  FOR EACH ROW EXECUTE FUNCTION public.company_integrations_touch_updated_at();

-- Reivindica eventos para envio. Linhas presas em 'processing' há mais de 10
-- minutos (processo reiniciado no meio) voltam para a fila; o reenvio usa o
-- mesmo event_id.
CREATE OR REPLACE FUNCTION public.rpc_meta_capi_claim(
  p_company_id int,
  p_sources    text[],
  p_limit      int,
  p_worker_id  text
)
RETURNS SETOF public.meta_capi_events
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.meta_capi_events
     SET status = 'pending', locked_at = NULL, locked_by = NULL
   WHERE company_id = p_company_id
     AND status = 'processing'
     AND locked_at < NOW() - INTERVAL '10 minutes';

  RETURN QUERY
  UPDATE public.meta_capi_events
     SET status = 'processing', locked_at = NOW(), locked_by = p_worker_id, attempts = attempts + 1
   WHERE id IN (
     SELECT id FROM public.meta_capi_events
      WHERE company_id = p_company_id
        AND status = 'pending'
        AND source = ANY (p_sources)
        AND available_at <= NOW()
      ORDER BY event_time
      LIMIT p_limit
      FOR UPDATE SKIP LOCKED
   )
  RETURNING *;
END;
$$;

-- O padrão do Supabase concede privilégios a anon/authenticated em objetos
-- novos: revogar explicitamente, além do RLS sem política.
ALTER TABLE public.meta_capi_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.meta_capi_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.meta_capi_events_id_seq FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.meta_capi_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.meta_capi_events_id_seq TO service_role;

REVOKE ALL ON FUNCTION public.rpc_meta_capi_claim(int, text[], int, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_meta_capi_claim(int, text[], int, text) TO service_role;

COMMIT;
