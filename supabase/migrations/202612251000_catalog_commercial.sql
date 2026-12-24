-- =============================================================================
-- 202612251000_catalog_commercial.sql
--
-- Catálogo comercial: kit por quantidade e configurações reutilizáveis.
--
--  1. catalog_profiles — configuração comercial por família × quantidade de
--     peças × canal (nome, galeria, atributos, modelos de texto, preços).
--     O "Kit 3" comercial é DERIVADO de kit_specs (família + peças); nenhum
--     produto, SKU, componente, saldo ou anúncio é movido ou reescrito.
--  2. channel_listing_groups — aceita a modalidade 'combined' (cor única +
--     fixo + sortido na mesma oferta) e rascunhos SEM conta conectada para
--     canais que ainda não têm adapter.
--
-- Aditiva: não altera dados existentes.
-- =============================================================================

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.catalog_profiles (
  id          BIGINT       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id  INT          NOT NULL REFERENCES public.companies(id),
  family_id   BIGINT       NOT NULL REFERENCES public.product_color_groups(id) ON DELETE CASCADE,
  -- 0 = padrões da família; 1 = unidade; 2..100 = kit daquela quantidade.
  pieces      INT          NOT NULL DEFAULT 0 CHECK (pieces BETWEEN 0 AND 100),
  -- '' = comum a todos os canais.
  channel     TEXT         NOT NULL DEFAULT '' CHECK (channel IN ('', 'mercadolivre', 'shopee', 'amazon', 'tiktok_shop')),
  config      JSONB        NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(config) = 'object'),
  updated_by  UUID,
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT catalog_profiles_unique UNIQUE (company_id, family_id, pieces, channel)
);

CREATE OR REPLACE FUNCTION public.fn_catalog_profiles_validate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM product_color_groups WHERE id = NEW.family_id AND company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Família não pertence à empresa.' USING ERRCODE = 'P0001';
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_catalog_profiles_validate ON public.catalog_profiles;
CREATE TRIGGER trg_catalog_profiles_validate BEFORE INSERT OR UPDATE ON public.catalog_profiles
  FOR EACH ROW EXECUTE FUNCTION public.fn_catalog_profiles_validate();

ALTER TABLE public.catalog_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.catalog_profiles FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.catalog_profiles TO service_role;
REVOKE ALL ON FUNCTION public.fn_catalog_profiles_validate() FROM PUBLIC, anon, authenticated;

-- ─── Ofertas: modalidade combinada e rascunho sem conta ──────────────────────
ALTER TABLE public.channel_listing_groups DROP CONSTRAINT IF EXISTS channel_listing_groups_modality_check;
ALTER TABLE public.channel_listing_groups ADD CONSTRAINT channel_listing_groups_modality_check
  CHECK (modality IN ('unit', 'single_color', 'fixed', 'mixed', 'combined'));

ALTER TABLE public.channel_listing_groups ALTER COLUMN integration_id DROP NOT NULL;
-- Mercado Livre (único canal publicável aqui) continua exigindo a conta.
ALTER TABLE public.channel_listing_groups DROP CONSTRAINT IF EXISTS channel_listing_groups_account_required;
ALTER TABLE public.channel_listing_groups ADD CONSTRAINT channel_listing_groups_account_required
  CHECK (integration_id IS NOT NULL OR provider <> 'mercadolivre');

CREATE OR REPLACE FUNCTION public.fn_channel_listing_groups_validate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.integration_id IS NOT NULL AND NOT EXISTS (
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

COMMENT ON TABLE public.catalog_profiles IS
  'Configuração comercial reutilizável (família × peças × canal). Nunca guarda estoque.';

NOTIFY pgrst, 'reload schema';

COMMIT;
