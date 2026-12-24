-- Reversão de 202612251000. NÃO apaga ofertas: aborta se existir rascunho que só
-- o schema novo aceita (modalidade 'combined' ou sem conta). Publique o código
-- anterior antes de rodar. Os padrões salvos em catalog_profiles são perdidos:
-- exporte antes com  SELECT * FROM catalog_profiles;
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE n int;
BEGIN
  SELECT count(*) INTO n FROM channel_listing_groups WHERE modality = 'combined' OR integration_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION 'Reversão abortada: % rascunho(s) combinados ou sem conta. Exclua-os pela central antes.', n;
  END IF;
END $$;

ALTER TABLE public.channel_listing_groups DROP CONSTRAINT IF EXISTS channel_listing_groups_account_required;
ALTER TABLE public.channel_listing_groups ALTER COLUMN integration_id SET NOT NULL;
ALTER TABLE public.channel_listing_groups DROP CONSTRAINT IF EXISTS channel_listing_groups_modality_check;
ALTER TABLE public.channel_listing_groups ADD CONSTRAINT channel_listing_groups_modality_check
  CHECK (modality IN ('unit', 'single_color', 'fixed', 'mixed'));

CREATE OR REPLACE FUNCTION public.fn_channel_listing_groups_validate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM company_integrations
    WHERE id = NEW.integration_id AND company_id = NEW.company_id AND provider = NEW.provider
  ) THEN
    RAISE EXCEPTION 'Integração não pertence à empresa (ou provider divergente).' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM product_color_groups WHERE id = NEW.family_id AND company_id = NEW.company_id
  ) THEN
    RAISE EXCEPTION 'Família não pertence à empresa.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TABLE IF EXISTS public.catalog_profiles;
DROP FUNCTION IF EXISTS public.fn_catalog_profiles_validate();

NOTIFY pgrst, 'reload schema';
COMMIT;
