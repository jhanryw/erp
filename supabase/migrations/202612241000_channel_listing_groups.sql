-- =============================================================================
-- 202612241000_channel_listing_groups.sql
--
-- Publicação AGRUPADA de famílias e kits (Marketplace Hub).
--
-- Um agrupamento é só CONFIGURAÇÃO COMERCIAL: referencia variações vendáveis
-- que já existem (produto normal ou kit) e, depois de publicadas, os vínculos
-- em channel_listings. Não cria produto, kit, saldo nem movimentação.
--
-- Status de cada item é DERIVADO do vínculo em channel_listings (fonte única);
-- aqui só fica o último erro de tentativa, para os casos sem vínculo.
--
-- 100% aditiva: duas tabelas novas + triggers. Nada existente muda.
-- =============================================================================

BEGIN;

-- As FKs pedem um bloqueio curto em products/product_variations etc. Se houver
-- transação longa segurando essas tabelas, falha inteira em 5 s (repetir depois)
-- em vez de enfileirar as vendas atrás da migration.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.channel_listing_groups (
  id              BIGINT       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id      INT          NOT NULL REFERENCES public.companies(id),
  integration_id  BIGINT       NOT NULL REFERENCES public.company_integrations(id),
  provider        TEXT         NOT NULL,
  family_id       BIGINT       NOT NULL REFERENCES public.product_color_groups(id) ON DELETE CASCADE,
  name            TEXT         NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  modality        TEXT         NOT NULL CHECK (modality IN ('unit', 'single_color', 'fixed', 'mixed')),
  pieces          INT          NOT NULL CHECK (pieces BETWEEN 1 AND 100),
  mode            TEXT         NOT NULL CHECK (mode IN ('grouped', 'by_option')),
  -- Seleção, preço, atributos, fotos (public_id da mídia) e teto. Sem segredo.
  config          JSONB        NOT NULL DEFAULT '{}'::jsonb,
  created_by      UUID,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT channel_listing_groups_pieces_coherent CHECK ((modality = 'unit') = (pieces = 1))
);

CREATE TABLE IF NOT EXISTS public.channel_listing_group_items (
  id                    BIGINT       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id              BIGINT       NOT NULL REFERENCES public.channel_listing_groups(id) ON DELETE CASCADE,
  company_id            INT          NOT NULL REFERENCES public.companies(id),
  product_id            INT          NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_variation_id  INT          NOT NULL REFERENCES public.product_variations(id) ON DELETE CASCADE,
  option_key            TEXT         NOT NULL,
  size_id               INT,
  channel_listing_id    BIGINT       REFERENCES public.channel_listings(id) ON DELETE SET NULL,
  last_error            TEXT,
  last_attempt_at       TIMESTAMPTZ,
  created_at            TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT channel_listing_group_items_unique UNIQUE (group_id, product_variation_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_listing_groups_family
  ON public.channel_listing_groups (company_id, family_id);
CREATE INDEX IF NOT EXISTS idx_channel_listing_groups_integration
  ON public.channel_listing_groups (integration_id);
CREATE INDEX IF NOT EXISTS idx_channel_listing_group_items_variation
  ON public.channel_listing_group_items (product_variation_id);
CREATE INDEX IF NOT EXISTS idx_channel_listing_group_items_product
  ON public.channel_listing_group_items (product_id);
CREATE INDEX IF NOT EXISTS idx_channel_listing_group_items_listing
  ON public.channel_listing_group_items (channel_listing_id) WHERE channel_listing_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_channel_listing_groups_touch_updated_at ON public.channel_listing_groups;
CREATE TRIGGER trg_channel_listing_groups_touch_updated_at
  BEFORE UPDATE ON public.channel_listing_groups
  FOR EACH ROW EXECUTE FUNCTION public.company_integrations_touch_updated_at();

-- Isolamento entre empresas no banco (além do backend).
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

CREATE OR REPLACE FUNCTION public.fn_channel_listing_group_items_validate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM channel_listing_groups WHERE id = NEW.group_id AND company_id = NEW.company_id
  ) THEN
    RAISE EXCEPTION 'Agrupamento não pertence à empresa.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM product_variations pv JOIN products p ON p.id = pv.product_id
    WHERE pv.id = NEW.product_variation_id AND p.id = NEW.product_id AND p.company_id = NEW.company_id
  ) THEN
    RAISE EXCEPTION 'Variação/produto não pertence à empresa.' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.channel_listing_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM channel_listings l JOIN channel_listing_groups g ON g.id = NEW.group_id
    WHERE l.id = NEW.channel_listing_id AND l.company_id = NEW.company_id
      AND l.integration_id = g.integration_id AND l.product_variation_id = NEW.product_variation_id
  ) THEN
    RAISE EXCEPTION 'Anúncio não corresponde à variação/conta do agrupamento.' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_channel_listing_groups_validate ON public.channel_listing_groups;
CREATE TRIGGER trg_channel_listing_groups_validate
  BEFORE INSERT OR UPDATE OF company_id, integration_id, provider, family_id
  ON public.channel_listing_groups
  FOR EACH ROW EXECUTE FUNCTION public.fn_channel_listing_groups_validate();

DROP TRIGGER IF EXISTS trg_channel_listing_group_items_validate ON public.channel_listing_group_items;
CREATE TRIGGER trg_channel_listing_group_items_validate
  BEFORE INSERT OR UPDATE OF group_id, company_id, product_id, product_variation_id, channel_listing_id
  ON public.channel_listing_group_items
  FOR EACH ROW EXECUTE FUNCTION public.fn_channel_listing_group_items_validate();

-- Acesso só pelo backend (service_role), como channel_listings.
ALTER TABLE public.channel_listing_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channel_listing_group_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.channel_listing_groups, public.channel_listing_group_items FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.channel_listing_groups, public.channel_listing_group_items TO service_role;
REVOKE ALL ON FUNCTION public.fn_channel_listing_groups_validate() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_channel_listing_group_items_validate() FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.channel_listing_groups IS
  'Oferta comercial agrupada (família × quantidade de peças × modalidade) publicada em um canal. Só configuração: estoque continua único e derivado.';

COMMIT;
