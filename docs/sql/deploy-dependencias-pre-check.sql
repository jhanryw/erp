-- DEPENDÊNCIAS DE BANCO DO DEPLOY (23/12) — somente leitura, um único resultado.
-- obrigatoria = true e ok = false  →  NÃO publicar sem resolver.
SELECT * FROM (VALUES
 ('202609231000-1300 kits', true, to_regclass('public.product_kit_components') IS NOT NULL AND to_regclass('public.sale_item_components') IS NOT NULL
    AND EXISTS (SELECT 1 FROM pg_proc WHERE proname = '_kit_create_variation')),
 ('202609241000 oauth Mercado Livre', true, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='company_integrations' AND column_name='refresh_lease_owner')),
 ('202609251000 anúncios', true, to_regprocedure('public.fn_channel_listings_validate()') IS NOT NULL AND to_regclass('public.channel_listings') IS NOT NULL),
 ('202609260900 várias ofertas', true, to_regclass('public.uq_channel_listings_live_offer') IS NOT NULL),
 ('202609261000 enum marketplace_fee', true, EXISTS (SELECT 1 FROM pg_enum WHERE enumtypid = 'public.finance_category'::regtype AND enumlabel = 'marketplace_fee')),
 ('202609261100 pedidos de canal', true, to_regclass('public.channel_orders') IS NOT NULL
    AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='channel_listings' AND column_name='stock_sync_pending')),
 ('202609271000 reconciliação', true, EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'rpc_claim_channel_listings_reconcile')),
 ('202609281000 Shopee (só para conectar a Shopee)', false, EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'rpc_upsert_oauth_account_integration')),
 ('202609281100 dimensões (só para salvar peso/medidas)', false, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='products' AND column_name='weight_kg')),
 ('202610011000 status de pagamento', true, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='finance_entries' AND column_name='payment_status')),
 ('202610091000 banners atacado', true, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='wholesale_site_banners' AND column_name='mobile_media_id')),
 ('202610091100 capas de categoria', true, to_regclass('public.wholesale_category_covers') IS NOT NULL),
 ('202610091200 textos do site', true, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='wholesale_site_settings' AND column_name='hero_title')),
 ('202610091300 famílias', true, to_regclass('public.product_color_groups') IS NOT NULL),
 ('202610131000 contato opcional', true, EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='wholesale_orders' AND column_name='customer_name' AND is_nullable='YES')),
 ('202610141000 cromo do site', true, to_regclass('public.wholesale_site_announcements') IS NOT NULL),
 ('202610151000 histórico de CRT (código não usa)', false, to_regclass('public.company_fiscal_regime_history') IS NOT NULL),
 ('202611181000 pagamento agendado', true, EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fe_scheduled_requires_payment_plan')),
 ('202611191000 efetivação agendada', true, EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_settle_scheduled_payments')),
 ('202612231000 famílias e kits', true, to_regclass('public.kit_specs') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_proc WHERE proname='fn_mix_allocate_order')),
 ('202611231000 cancelamento parcial', false, to_regclass('public.sale_adjustments') IS NOT NULL AND EXISTS (SELECT 1 FROM pg_proc WHERE proname='rpc_partial_cancel_sale')),
 ('202611231100 DRE com ajustes', false, COALESCE(pg_get_viewdef(to_regclass('public.vw_dre_mensal')) ILIKE '%sale_adjustments%', false)),
 ('202612231100 DRE fechada para anon/authenticated', false, NOT has_table_privilege('anon', 'public.vw_dre_mensal', 'SELECT') AND NOT has_table_privilege('authenticated', 'public.vw_dre_mensal', 'SELECT'))
) v(dependencia, obrigatoria, ok)
ORDER BY ok, obrigatoria DESC, dependencia;
