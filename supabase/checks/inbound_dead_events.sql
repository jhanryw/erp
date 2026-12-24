-- 1) Identificar (somente leitura)
SELECT id, company_id, integration_id, topic, resource, attempts, last_error, created_at, updated_at
FROM public.inbound_events WHERE provider = 'mercadolivre' AND status = 'dead' ORDER BY updated_at DESC;

-- 2) Reprocessar depois de corrigir a causa: troque 0 pelo id do passo 1.
-- Não duplica venda: a importação trava a linha do pedido e respeita sale_id.
-- Retorna vazio se o evento não está 'dead' ou se o mesmo pedido já tem evento aberto.
UPDATE public.inbound_events e
SET status = 'pending', attempts = 0, available_at = now(), locked_at = NULL, locked_by = NULL, updated_at = now()
WHERE e.id = 0 AND e.provider = 'mercadolivre' AND e.status = 'dead'
  AND NOT EXISTS (SELECT 1 FROM public.inbound_events o
                  WHERE o.integration_id = e.integration_id AND o.dedup_key = e.dedup_key
                    AND o.status IN ('pending', 'processing', 'failed'))
RETURNING e.id, e.resource, e.status;
