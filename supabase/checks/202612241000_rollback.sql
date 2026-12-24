-- REVERSÃO de 202612241000. Só remove o que ela criou; não toca em produtos,
-- kits, estoque nem anúncios. Volte antes o deploy da tela nova (se já subiu).
-- Se já houver agrupamentos salvos, PARA: exporte-os antes (são configuração
-- comercial; os anúncios continuam em channel_listings e no canal).
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
BEGIN
  IF to_regclass('public.channel_listing_groups') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.channel_listing_groups) THEN
    RAISE EXCEPTION 'Há agrupamentos salvos — exporte antes de reverter.';
  END IF;
END $$;
DROP TABLE IF EXISTS public.channel_listing_group_items;
DROP TABLE IF EXISTS public.channel_listing_groups;
DROP FUNCTION IF EXISTS public.fn_channel_listing_group_items_validate();
DROP FUNCTION IF EXISTS public.fn_channel_listing_groups_validate();
COMMIT;
