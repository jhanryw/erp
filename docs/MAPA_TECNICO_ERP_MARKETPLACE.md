# Mapa técnico — ERP × Marketplace

Referência de implementação (23/12/2026). Diagnóstico em [AUDITORIA_ERP_MARKETPLACE.md](AUDITORIA_ERP_MARKETPLACE.md). Linhas conferidas na árvore atual, com alterações não commitadas.

## 1. Relacionamentos

```
companies ─┬─ products ─┬─ product_variations ─┬─ product_variation_attributes → variation_types/values
           │            │                      ├─ stock_balances (× stock_locations) ; stock_movements
           │            │                      ├─ product_kit_components (kit_variation → component_variation)
           │            │                      ├─ channel_listings (× company_integrations)
           │            │                      └─ sale_items ─ sale_item_components
           │            ├─ color_group_id → product_color_groups   (família)
           │            └─ brands / categories / suppliers
           └─ channel_orders ─ channel_order_items → channel_listings, product_variations ; → sales
media ─ media_usages (entity_type: product | product_variation)
```

## 2. Funções SQL relevantes

| Função | Arquivo:linha (`supabase/migrations/`) | Contrato |
|---|---|---|
| `rpc_create_sale` (20 args, vigente) | `202609261100_channel_orders_foundation.sql:531` | Venda + baixa; `p_stock_mode` `main_store`/`online_priority`; `p_sales_channel`; `p_earn_cashback` |
| `_consume_kit_components` | `202609231100_rpc_create_sale_kits.sql:80` | Baixa componentes, grava snapshot |
| `fn_resolve_stock_requirements` | `202609231100…:41` | Itens → demanda física agregada |
| `fn_variation_sellable_quantity` | `202609231000_product_kits_foundation.sql:326` | Saldo ou mínimo dos componentes |
| `rpc_process_stock_availability_changes` (vigente) | `202609261100…:1780` | Recalcula cache e marca `stock_sync_pending` |
| `rpc_import_channel_order` | `202609261100…:1261` | Pedido → venda (idempotente) |
| `rpc_cancel_channel_order` | `202609261100…:1508` | Cancela venda e estorna despesas |
| `rpc_create_kit_product` / `rpc_add_kit_variations` / `rpc_set_kit_components` | `202609231300_kit_management_rpcs.sql` | Gestão de kits |
| `rpc_cancel_sale` / `rpc_return_sale` / `rpc_process_exchange` | `202609231200_rpc_cancel_return_exchange_kits.sql` | Revertem pelo snapshot |
| `rpc_begin/complete/fail_channel_listing_publish` | `202609251000`, `202609260900` | Lease de publicação |
| `rpc_enqueue/claim/finish_inbound_event` | `202609261100` | Fila de notificações |
| `rpc_partial_cancel_sale` (não commitada) | `202611231000_sale_partial_cancellation.sql` | Recusa kit e canal externo |

### Trechos críticos

Disponibilidade do kit:
```sql
SELECT MIN(fn_physical_available_quantity(company, kc.component_product_variation_id, mode) / kc.quantity)
FROM product_kit_components kc WHERE kc.kit_product_variation_id = p_variation_id;
```
Bloqueio antes da baixa (venda com kit, `online_priority`):
```sql
PERFORM 1 FROM stock_balances sb JOIN stock_locations sl ON sl.id = sb.stock_location_id
WHERE sb.product_variation_id IN (SELECT product_variation_id FROM fn_resolve_stock_requirements(p_items))
  AND sl.company_id = v_company_id AND sl.active
ORDER BY sb.product_variation_id, sb.stock_location_id FOR UPDATE OF sb;
```

## 3. Serviços e interfaces TypeScript

| Símbolo | Local (`src/`) |
|---|---|
| `publishListings` / `syncListing` / `assertPublishAllowed` | `services/channels/listings.service.ts:387 / 602 / 376` |
| `runStockChannelFanout` (só `mercadolivre` + Nuvemshop) | `services/channels/stockFanout.service.ts:42` |
| `runInboundCycle` | `services/channels/inboundCycle.service.ts` |
| `processInboundEvents` | `services/channels/inboundEvents.service.ts` |
| `processMercadoLivreOrder` / `mapOrderItems` | `services/channels/channelOrders.service.ts:202 / 132` |
| `runPeriodicListingReconcile` (somente leitura) | `services/channels/listingsReconcile.service.ts` |
| `createMercadoLivreAdapter` | `lib/integrations/mercadolivre/adapter.ts` |
| `buildItemBody` / `suggestAttributeValues` | `lib/integrations/mercadolivre/listingPayload.ts:78 / 145` |
| `mercadoLivreRequest` (único ponto autenticado) | `lib/integrations/mercadolivre/client.ts` |
| `getValidAccessToken` | `lib/integrations/mercadolivre/tokens.ts` |
| `normalizeMercadoLivreOrder` / `decideOrderAction` | `lib/integrations/mercadolivre/orders.ts` |
| `createKitProduct` / `setKitComponents` | `services/kits.service.ts` |
| `getVariationAvailability` | `services/inventory/availability.service.ts` |
| `computeKitAvailability` / `computeKitUnitCost` | `lib/inventory/stockRequirements.ts` |
| `getProductFamilies` (não commitado) | `services/catalog/productFamilies.ts:87` |
| `loadProductPicturesProductFirst` | `services/catalog/productPictures.ts` |
| `resolveSalePrice` | `lib/pricing/resolveSalePrice.ts` |

```ts
// lib/channels/types.ts (resumo)
type ChannelProvider = 'mercadolivre' | 'shopee'
type ListingLocalStatus = 'draft'|'publishing'|'active'|'paused'|'error'|'closed'
interface ChannelListingDraft { sellerSku; productName; title; description; categoryId; price; currencyId;
  quantity /* absoluta */; pictureUrls; attributes; channelOptions; shippingDimensions?; fiscalInfo? }
interface ChannelAdapter { validateListing?; publishListing; fetchListing; fetchListings?; updateListing /* sem chamador */;
  updatePrice; updateQuantity; pauseListing; activateListing; findListingsBySellerSku }

// services/kits.service.ts
interface KitVariationInput { sku_variation; price_override?; wholesale_price_override?; color_value_id?; size_value_id?;
  components: { component_product_variation_id: number; quantity: number }[] }
```

## 4. Rotas internas

| Grupo | Rotas (`/api`) | Proteção |
|---|---|---|
| Anúncios | `channels/listings`, `[id]/{activate,pause,sync,reconcile,price,fee-estimate}` | `requireChannelUser` (gerente) |
| Pedidos de canal | `channels/orders`, `[id]/reprocess` | idem |
| ML | `integrations/mercadolivre/{connect,callback,disconnect,refresh,revalidate,status,listing-types,fee-estimate,categories/*,size-charts/*}` | sessão/papel; callback por `state` |
| Kits | `produtos/kits`, `[id]/variacoes`, `variacoes/[variationId]/componentes`, `componentes/buscar` | `requireRole('usuario')` |
| Webhooks | `webhooks/mercadolivre`, `webhooks/nuvemshop/{order,product}` | ML sem assinatura; Nuvemshop HMAC |
| Jobs (POST, Bearer `CRON_SECRET`) | `jobs/channels/{inbound,reconcile}`, `jobs/stock-availability/run`, `jobs/mercadolivre/refresh-tokens`, `jobs/integrations/run` | **sem agendamento versionado** |

Flags: `CHANNEL_LISTINGS_ALLOW_REAL_ACCOUNTS`, `SHOPEE_LISTINGS_ALLOW_PUBLISH`, `MERCADOLIVRE_{CLIENT_ID,CLIENT_SECRET,REDIRECT_URI,USE_PKCE,DEFAULT_SITE_ID,API_URL}`, `STOCK_AVAILABILITY_BATCH_SIZE`, `CHANNEL_RECONCILE_{BATCH_SIZE,MIN_AGE_MINUTES}`.

## 5. Endpoints externos usados [CÓDIGO]

| Área | Endpoints (`api.mercadolibre.com`) |
|---|---|
| Auth/conta | `auth.mercadolivre.com.br/authorization`, `POST /oauth/token`, `GET /users/me`, `DELETE /users/{id}/applications/{app}`, `POST /users/test_user` |
| Categoria | `GET /sites/{site}/domain_discovery/search`, `/categories/{id}`, `/categories/{id}/attributes`, `POST …/attributes/conditional`, `GET /users/{id}/available_listing_types`, `GET /sites/{site}/listing_prices` |
| Medidas | `GET /domains/{id}/technical_specs`, `POST …?section=grids`, `POST /catalog/charts/search`, `GET /catalog/charts/{id}`, `POST /catalog/charts` |
| Anúncios | `POST /items/validate`, `POST /items`, `POST /items/{id}/description`, `GET /items/{id}`, `GET /items?ids=`, `PUT /items/{id}` (price, available_quantity, status), `GET /users/{seller}/items/search?seller_sku=`, `GET /user-products/{id}` |
| Pedidos | `GET /orders/{id}`, `/shipments/{id}`, `/shipments/{id}/costs`, `/billing/integration/group/ML/order/details` |

Não usados: `/items/kits`, `/user-products/{id}/stock*`, etiquetas, claims/returns, visitas, Product Ads.

## 6. Contratos de comportamento

- Publicar: 1 item por variação; chave viva `(integration_id, product_variation_id, offer_key)`.
- `user_product_seller` → `family_name`; senão `title`. `SELLER_SKU` = SKU vendável (kit usa o do kit).
- Preço: `channel_price ?? price_override ?? base_price`; fan-out de estoque nunca envia preço.
- Quantidade: absoluta; 0 se produto/variação inativo.
- Pedido: resolução `exact → user_product_id → seller_sku`; ofertas de variações diferentes → `conflict`.
- Estados de `channel_orders`: `pending, awaiting_payment, needs_attention, imported, cancelled, ignored`.

## 7. Pontos com defeito ou atenção

| Local | Ponto |
|---|---|
| `src/app/api/webhooks/nuvemshop/order/route.ts:433` e `:448` | Venda só com itens mapeados e pagamento total; custo de `stock` legado |
| `src/services/produtos.service.ts:73-90` | Trava de exclusão lê `stock` legado, não `stock_balances` |
| `src/services/nuvemshop/publish.service.ts:158-166` | Lê `stock_balances` (kit sem saldo) |
| `src/services/wholesale/sellability.ts:57` | Idem no atacado |
| `rpc_sync_channel_order_costs` / `rpc_import_channel_order` | Frete por pedido, sem deduplicar por envio [inferência] |
| `src/app/api/debug/intelligence-views/route.ts` | Sem checagem de papel |
| `src/lib/integrations/mercadolivre/listingPayload.ts:145` | Só BRAND/MODEL/COLOR/SIZE |

## 8. Inventário de tabelas

Extraído automaticamente das migrations (base + `supabase/migrations`). É o **schema declarado**, não o confirmado em produção; o extrator não captura alterações via SQL dinâmico nem remoções, então confira o arquivo antes de depender de um detalhe. "Código" lista só acessos diretos `from('tabela')`. Existência das tabelas centrais confirmada em 06/11 [BANCO]; colunas não.

Funcionalidades sem tabela própria: reservas, códigos de barras, pedidos de compra, métricas de anúncio, famílias além de `product_color_groups`. Preço e custo são colunas de `products`/`product_variations`.

### `products`
- Colunas: `id` serial PK; `name` text; `sku` text UQ; `category_id` int →categories; `subcategory_id` int →categories; `collection_id` int →collections; `supplier_id` int →suppliers; `origin` product_origin; `base_cost` numeric(10,2); `base_price` numeric(10,2); `photo_url` text; `company_id` int →companies; `active` boolean; `created_at` timestamptz; `updated_at` timestamptz; `margin_pct` numeric(5,2) gerada; `markup_pct` numeric(5,2) gerada; `tipo` text; `modelo` text; `ano` text; `brand_id` int →brands; `model_id` int →product_models; `sku_scheme` text; `ncm` text; `cest` text; `origem` smallint; `unidade_med` text; `sku_identity_id` bigint →product_sku_identities; `wholesale_price` numeric(10,2); `cst` text; `wholesale_enabled` boolean; `product_kind` text; `weight_kg` numeric(10,3); `package_length_cm` integer; `package_width_cm` integer; `package_height_cm` integer; `color_group_id` bigint
- Constraints: products_price_positive CHECK (base_price > 0) · products_cost_non_negative CHECK (base_cost >= 0) · products_sku_scheme_check CHECK (sku_scheme IN ('legacy', 'dynamic')) · products_wholesale_price_positive CHECK (wholesale_price IS NULL OR wholesale_price > 0) NOT VALID · products_product_kind_valid CHECK (product_kind IN ('standard', 'kit')) NOT VALID · fk_products_color_group FOREIGN KEY (color_group_id, company_id) REFERENCES public.product_color_groups (id, c
- Índices: idx_products_brand_id, idx_products_model_id, idx_products_sku, idx_products_category, idx_products_company, idx_products_active, uq_products_company_name_tipo_modelo_ano (único), uq_products_sku_identity_id (único), idx_products_company_wholesale_enabled, idx_products_company_kit, idx_products_color_group
- Triggers: trg_products_product_kind_immutable→fn_products_product_kind_immutable, trg_product_active_enqueue_availability→fn_product_active_enqueue_availability
- RLS nas migrations: ligado · policies: products_company, products_select_company, products_insert_company, products_update_company, products_delete_company
- Migrations: base, 20260615_products_fiscal_fields, 20260701_products_unique_name_constraint, 20260706_document_tipo_modelo_ano, 20260707_create_brands, 20260729_pim_product_types_models, 202607301100_pim_attributes_foundation, 202607302600_pim_product_sku_identity, 202608311200_wholesale_retail_schema_foundation, 20260920_products_wholesale_enabled, 202609231000_product_kits_foundation, 202609281100_products_shipping_dimensions, 202610091300_product_color_groups
- Código: app/api/produtos/names/route.ts, app/api/produtos/kits/componentes/buscar/route.ts, app/api/produtos/route.ts, app/api/produtos/[id]/route.ts (+28)

### `product_variations`
- Colunas: `id` serial PK; `product_id` int →products; `sku_variation` text UQ; `cost_override` numeric(10,2); `price_override` numeric(10,2); `photo_url` text; `active` boolean; `created_at` timestamptz; `wholesale_price_override` numeric(10,2); `weight_kg_override` numeric(10,3); `package_length_cm_override` integer; `package_width_cm_override` integer; `package_height_cm_override` integer
- Constraints: product_variations_wholesale_price_override_positive CHECK (wholesale_price_override IS NULL OR wholesale_pric
- Índices: idx_pv_product_id, idx_pv_sku_variation
- Triggers: trg_kit_variation_requires_components→fn_kit_variation_requires_components, trg_variation_active_enqueue_availability→fn_variation_active_enqueue_availability
- RLS nas migrations: ligado · policies: product_variations_select_company, product_variations_insert_company, product_variations_update_company, product_variations_delete_company
- Migrations: base, 202608311200_wholesale_retail_schema_foundation, 202609231000_product_kits_foundation, 202609281100_products_shipping_dimensions
- Código: app/api/produtos/kits/componentes/buscar/route.ts, app/api/produtos/[id]/route.ts, app/api/produtos/buscar/route.ts, app/(dashboard)/vendas/[id]/troca/page.tsx (+24)

### `product_variation_attributes`
- Colunas: `product_variation_id` int →product_variations; `variation_type_id` int →variation_types; `variation_value_id` int →variation_values
- Constraints: PRIMARY KEY (product_variation_id, variation_type_id)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base
- Código: app/api/produtos/route.ts, app/api/produtos/[id]/route.ts, app/(dashboard)/vendas/[id]/troca/page.tsx, app/(dashboard)/vendas/[id]/page.tsx (+3)

### `variation_types`
- Colunas: `id` serial PK; `name` text; `slug` text UQ; `active` boolean; `kind` text; `include_in_sku` boolean; `data_type` text; `cardinality` text; `value_governance` text
- Constraints: variation_types_cardinality_requires_select CHECK (cardinality = 'single' OR data_type = 'select') · variation_types_data_type_check CHECK (data_type IN ('select', 'boolean', 'text', 'number')) · variation_types_cardinality_check CHECK (cardinality IN ('single', 'multiple')) · variation_types_value_governance_check CHECK (value_governance IN ('unrestricted', 'type_restricted', 'categor · variation_types_cardinality_requires_select CHECK (cardinality = 'single' OR data_type = 'select')
- Índices: idx_variation_types_kind
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260707_category_attributes, 202607301100_pim_attributes_foundation
- Código: app/api/variacoes/route.ts, app/api/produtos/modelo-options/route.ts, app/api/produtos/import/route.ts, lib/sku/sku-modelo-dynamic.ts (+1)

### `variation_values`
- Colunas: `id` serial PK; `variation_type_id` int →variation_types; `value` text; `slug` text; `active` boolean; `normalized_name` text; `sku_code` text
- Constraints: UNIQUE (variation_type_id, slug)
- Índices: uq_vv_type_normalized (único), uq_vv_type_sku_code (único)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 00_add_dynamic_sku_colors_and_sizes
- Código: app/api/variacoes/route.ts, app/api/variacoes/valores/route.ts, app/api/produtos/route.ts, app/api/produtos/[id]/route.ts (+3)

### `categories`
- Colunas: `id` serial PK; `name` text; `slug` text; `parent_id` int →categories; `company_id` int →companies; `active` boolean; `created_at` timestamptz; `product_type_id` int →product_types; `sku_code` text
- Constraints: uq_categories_company_type_slug UNIQUE (company_id, product_type_id, slug)
- Índices: uq_categories_company_type_slug (único), uq_categories_company_type_sku_code (único), idx_categories_product_type_id
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260729_pim_product_types_models
- Código: app/api/categorias/route.ts, services/purchaseSuggestions.ts, services/category-attributes.service.ts, services/wholesale/categoryKeys.ts (+1)

### `brands`
- Colunas: `id` serial PK; `company_id` int →companies; `name` text; `slug` text; `active` boolean; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_brands_company_slug UNIQUE (company_id, slug) · uq_brands_company_slug UNIQUE (company_id, slug)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260707_create_brands
- Código: app/api/marcas/route.ts, app/api/marcas/[id]/route.ts, services/marcas.service.ts

### `product_types`
- Colunas: `id` serial PK; `company_id` int →companies; `name` text; `slug` text; `sku_code` text; `active` boolean; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_product_types_company_slug UNIQUE (company_id, slug)
- Índices: uq_product_types_company_slug (único), uq_product_types_company_sku_code (único)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260729_pim_product_types_models
- Código: app/api/produtos/modelo-options/route.ts, app/api/produtos/tipos/route.ts, lib/sku/sku-modelo-dynamic.ts

### `product_models`
- Colunas: `id` serial PK; `company_id` int →companies; `product_type_id` int →product_types; `name` text; `slug` text; `sku_code` text; `active` boolean; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_product_models_company_type_slug UNIQUE (company_id, product_type_id, slug)
- Índices: idx_product_models_product_type_id, uq_product_models_company_type_slug (único), uq_product_models_company_type_sku_code (único)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260729_pim_product_types_models
- Código: só via SQL/RPC/view

### `product_sku_identities`
- Colunas: `id` bigserial PK; `sku_base` text; `discriminator` smallint; `company_id` int →companies; `product_id` int →products; `created_at` timestamptz
- Constraints: uq_product_sku_identities_base_discriminator UNIQUE (sku_base, discriminator) · uq_product_sku_identities_product_id UNIQUE (product_id)
- Índices: idx_product_sku_identities_sku_base
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: 202607302600_pim_product_sku_identity
- Código: lib/sku/product-sku-builder.ts

### `product_color_groups`
- Colunas: `id` bigserial PK; `company_id` int →companies; `name` text; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_product_color_groups_id_company UNIQUE (id, company_id)
- Índices: idx_product_color_groups_company
- Triggers: trg_product_color_groups_touch_updated_at→company_integrations_touch_updated_at
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202610091300_product_color_groups
- Código: services/catalog/productFamilies.ts, services/wholesale/colorGroups.ts

### `stock_balances`
- Colunas: `product_variation_id` int →product_variations; `stock_location_id` int →stock_locations; `quantity` int; `avg_cost` numeric(10,4); `last_updated` timestamptz
- Constraints: PRIMARY KEY (product_variation_id, stock_location_id) · sb_qty_non_negative CHECK (quantity >= 0)
- Índices: idx_stock_balances_location
- Triggers: trg_prevent_direct_stock_balances_write→prevent_direct_stock_balances_write, trg_block_kit_stock_balances→fn_block_kit_stock_balances, trg_stock_balances_enqueue_availability→fn_stock_balances_enqueue_availability
- RLS nas migrations: ligado · policies: stock_balances_company
- Migrations: 20260610_multi_estoque, 202609231000_product_kits_foundation
- Código: lib/services/nuvemshopSyncService.ts, services/nuvemshop/publish.service.ts, services/vendas.service.ts, services/wholesale/sellability.ts

### `stock_locations`
- Colunas: `id` serial PK; `company_id` int →companies; `name` text; `slug` text; `is_main_store` boolean; `active` boolean; `priority` int; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_stock_location_slug_company UNIQUE (company_id, slug) · uq_stock_location_name_company UNIQUE (company_id, name)
- Índices: uq_one_main_store_per_company (único), idx_stock_locations_company
- RLS nas migrations: ligado · policies: stock_locations_company
- Migrations: 20260610_multi_estoque, 20260614_fix_stock_location_name_unique
- Código: app/api/produtos/buscar/route.ts, app/api/estoque/localizacoes/route.ts, app/api/estoque/localizacoes/[id]/route.ts, app/(dashboard)/estoque/localizacoes/page.tsx (+6)

### `stock`
- Colunas: `product_variation_id` int PK →product_variations; `quantity` int; `avg_cost` numeric(10,4); `company_id` int →companies; `last_updated` timestamptz
- Constraints: stock_qty_non_negative CHECK (quantity >= 0)
- Triggers: trg_prevent_direct_stock_write→prevent_direct_stock_write
- RLS nas migrations: ligado · policies: stock_company
- Migrations: base
- Código: app/api/webhooks/nuvemshop/order/route.ts, app/api/produtos/[id]/route.ts, services/produtos.service.ts

### `stock_lots`
- Colunas: `id` serial PK; `product_variation_id` int →product_variations; `supplier_id` int →suppliers; `entry_type` stock_entry_type; `quantity_original` int; `quantity_remaining` int; `unit_cost` numeric(10,2); `freight_cost` numeric(10,2); `tax_cost` numeric(10,2); `total_lot_cost` numeric(10,2) gerada; `cost_per_unit` numeric(10,4) gerada; `entry_date` date; `notes` text; `created_by` uuid →users; `created_at` timestamptz
- Constraints: stock_lots_qty_positive CHECK (quantity_original > 0) · stock_lots_qty_remaining_valid CHECK (quantity_remaining >= 0 AND quantity_remaining <= quantity_original)
- Índices: idx_sl_product_variation, idx_sl_entry_date, idx_sl_remaining
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base
- Código: app/api/produtos/[id]/route.ts, app/(dashboard)/fornecedores/[id]/page.tsx, app/(dashboard)/estoque/movimentacoes/page.tsx, services/produtos.service.ts (+1)

### `stock_movements`
- Colunas: `id` uuid PK; `product_variation_id` bigint →product_variations; `product_id` bigint →products; `company_id` int →companies; `type` text; `quantity` int; `previous_stock` int; `new_stock` int; `unit_cost` numeric(10,4); `reference_id` text; `created_at` timestamptz; `source_location_id` int →stock_locations; `destination_location_id` int →stock_locations; `movement_type` text; `reference_type` text; `notes` text; `created_by` uuid →users
- Índices: idx_stock_mv_variation, idx_stock_mv_company, idx_stock_mv_company_type, idx_stock_mv_reference, idx_sm_source_location, idx_sm_dest_location, idx_sm_movement_type
- RLS nas migrations: ligado · policies: stock_movements_select
- Migrations: base, 20260610_multi_estoque
- Código: app/api/estoque/extrato/route.ts

### `stock_availability_changes`
- Colunas: `id` bigserial PK; `company_id` int; `product_variation_id` int; `reason` text; `source_product_variation_id` int; `txid` bigint; `status` text; `attempts` int; `locked_at` timestamptz; `locked_by` text; `processed_at` timestamptz; `created_at` timestamptz
- Constraints: stock_availability_changes_reason_valid CHECK (reason IN ('stock', 'kit_composition', 'catalog_status')) · stock_availability_changes_status_valid CHECK (status IN ('pending', 'processing', 'processed'))
- Índices: uq_stock_availability_changes_variation_tx (único), idx_stock_availability_changes_open, idx_stock_availability_changes_company
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609231000_product_kits_foundation
- Código: só via SQL/RPC/view

### `variation_availability`
- Colunas: `product_variation_id` int PK →product_variations; `company_id` int →companies; `product_kind` text; `manual_enabled` boolean; `online_quantity` int; `main_store_quantity` int; `inventory_available` boolean; `is_sellable` boolean; `computed_at` timestamptz; `changed_at` timestamptz; `sellable_changed_at` timestamptz
- Índices: idx_variation_availability_company
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609231000_product_kits_foundation
- Código: só via SQL/RPC/view

### `product_kit_components`
- Colunas: `id` bigserial PK; `company_id` int →companies; `kit_product_variation_id` int →product_variations; `component_product_variation_id` int →product_variations; `quantity` int; `created_at` timestamptz; `updated_at` timestamptz; `created_by` uuid
- Constraints: product_kit_components_quantity_positive CHECK (quantity > 0) · product_kit_components_not_self CHECK (kit_product_variation_id <> component_product_variation_id) · uq_product_kit_components_kit_component UNIQUE (kit_product_variation_id, component_product_variation_id)
- Índices: idx_product_kit_components_component, idx_product_kit_components_company
- Triggers: trg_product_kit_components_touch_updated_at→company_integrations_touch_updated_at, trg_product_kit_components_validate→fn_product_kit_components_validate, trg_kit_components_keep_at_least_one→fn_kit_variation_requires_components, trg_kit_components_enqueue_availability→fn_kit_components_enqueue_availability
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609231000_product_kits_foundation
- Código: services/produtos.service.ts, services/inventory/availability.service.ts, services/kits.service.ts

### `sale_item_components`
- Colunas: `id` bigserial PK; `company_id` int →companies; `sale_id` int →sales; `sale_item_id` int →sale_items; `kit_product_variation_id` int →product_variations; `component_product_variation_id` int →product_variations; `stock_location_id` int →stock_locations; `quantity_per_kit` int; `kit_quantity` int; `total_quantity` int; `quantity` int; `unit_cost` numeric(10,2); `created_at` timestamptz
- Constraints: sale_item_components_qty_per_kit_positive CHECK (quantity_per_kit > 0) · sale_item_components_kit_qty_positive CHECK (kit_quantity > 0) · sale_item_components_total_consistent CHECK (total_quantity = quantity_per_kit * kit_quantity) · sale_item_components_quantity_valid CHECK (quantity > 0 AND quantity <= total_quantity) · uq_sale_item_components_item_comp_loc UNIQUE (sale_item_id, component_product_variation_id, stock_location_id)
- Índices: idx_sale_item_components_sale, idx_sale_item_components_component, idx_sale_item_components_company
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609231000_product_kits_foundation
- Código: só via SQL/RPC/view

### `suppliers`
- Colunas: `id` serial PK; `name` text; `document` text UQ; `phone` text; `city` text; `state` char(2); `notes` text; `company_id` int →companies; `active` boolean; `created_at` timestamptz; `updated_at` timestamptz
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base
- Código: app/api/fornecedores/route.ts, app/api/fornecedores/[id]/route.ts, app/(dashboard)/fornecedores/[id]/page.tsx, app/(dashboard)/fornecedores/page.tsx (+7)

### `sales`
- Colunas: `id` serial PK; `sale_number` text UQ; `customer_id` int →customers; `seller_id` uuid →users; `status` sale_status; `subtotal` numeric(10,2); `discount_amount` numeric(10,2); `surcharge_amount` numeric(10,2); `cashback_used` numeric(10,2); `shipping_charged` numeric(10,2); `total` numeric(10,2); `payment_method` payment_method; `sale_origin` customer_origin; `notes` text; `company_id` int →companies; `sale_date` date; `created_at` timestamptz; `updated_at` timestamptz; `cash_session_id` bigint →cash_register_sessions; `products_total` numeric(10,2); `responsible_seller_id` int →sellers; `cancelled_at` timestamptz; `cancelled_by` uuid →users; `returned_at` timestamptz; `returned_by` uuid →users; `receipt_token` uuid; `sale_type` text; `sales_channel` text
- Constraints: sales_total_non_negative CHECK (total >= 0) · sales_discount_valid CHECK (discount_amount >= 0 AND discount_amount <= subtotal) · sales_cashback_valid CHECK (cashback_used >= 0) · sales_receipt_token_key UNIQUE (receipt_token) · sales_sale_type_valid CHECK (sale_type IN ('retail', 'wholesale')) NOT VALID · sales_sales_channel_valid CHECK (sales_channel IS NULL OR sales_channel IN ('pos', 'manual', 'whatsapp', 'nuve · sales_sales_channel_valid CHECK (sales_channel IS NULL OR sales_channel IN ('pos', 'manual', 'whatsapp', 'nuve · sales_sales_channel_valid CHECK (sales_channel IS NULL OR sales_channel IN ('pos', 'manual', 'whatsapp', 'nuve
- Índices: idx_sales_customer, idx_sales_company, idx_sales_status, idx_sales_date, idx_sales_cash_session, idx_sales_responsible_seller, idx_sales_company_sale_type, idx_sales_company_sales_channel, idx_sales_company_saledate_saletype, idx_sales_company_saletype_channel_saledate
- Triggers: trg_customer_metrics_sale→update_customer_metrics_on_sale, trg_auto_freight_expense→trg_fn_auto_freight_expense, trg_prevent_receipt_token_change→fn_prevent_receipt_token_change, trg_block_sale_status_after_adjustment→fn_block_sale_ops_after_adjustment
- RLS nas migrations: ligado · policies: sales_company, sales_select_company, sales_update_company, sales_delete_company
- Migrations: base, 20260522_cash_register, 20260606_auto_freight_expense, 20260613_shipping_fiscal_ready, 20260627_sellers_responsible, 20260721_sales_reversal_audit_columns, 20260830_sales_receipt_token, 202608311200_wholesale_retail_schema_foundation, 202609031200_sales_modality_analytics_indexes, 202609261100_channel_orders_foundation, 202609281000_shopee_provider_foundation, 202611231000_sale_partial_cancellation
- Código: app/api/fiscal/nfce/emitir-homologacao/route.ts, app/api/shipping/repasse/route.ts, app/api/caixa/fechar/route.ts, app/api/vendas/route.ts (+30)

### `sale_items`
- Colunas: `id` serial PK; `sale_id` int →sales; `product_variation_id` int →product_variations; `stock_lot_id` int →stock_lots; `quantity` int; `unit_price` numeric(10,2); `unit_cost` numeric(10,4); `discount_amount` numeric(10,2); `total_price` numeric(10,2); `gross_profit` numeric(10,2) gerada; `list_price_snapshot` numeric(10,2); `surcharge_amount` numeric(10,2)
- Constraints: sale_items_qty_positive CHECK (quantity > 0) · sale_items_price_positive CHECK (unit_price > 0) · sale_items_surcharge_non_negative CHECK (surcharge_amount >= 0) · sale_items_list_price_non_negative CHECK (list_price_snapshot IS NULL OR list_price_snapshot >= 0)
- Índices: idx_si_sale_id, idx_si_product_variation
- RLS nas migrations: ligado · sem policy localizada
- Migrations: base, 20260828_sale_items_price_snapshot
- Código: app/api/vendas/[id]/cancelar/route.ts, app/api/produtos/[id]/route.ts, app/(dashboard)/inteligencia/giro/page.tsx, app/(dashboard)/dashboard/page.tsx (+11)

### `sale_payments`
- Colunas: `id` bigserial PK; `sale_id` int →sales; `company_id` int →companies; `method` payment_method; `amount_tendered` numeric(10,2); `change_amount` numeric(10,2); `change_method` text; `net_amount` numeric(10,2); `installments` int; `card_brand` text; `acquirer` text; `fee_percentage` numeric(6,4); `fee_amount` numeric(10,2); `metadata` jsonb; `created_by` uuid →users; `created_at` timestamptz; `external_payment_id` text
- Constraints: sp_cash_only_change CHECK (change_amount = 0 OR method = 'cash') · sp_change_method_required CHECK (change_amount = 0 OR change_method IS NOT NULL) · sp_change_method_valid CHECK (change_method IS NULL OR change_method IN ('cash', 'pix')) · sp_change_nonnegative CHECK (change_amount >= 0) · sp_amount_tendered_gte CHECK (amount_tendered >= net_amount) · sp_net_amount_eq CHECK (ROUND(net_amount,2) = ROUND(amount_tendered - change_amount,2)) · sp_net_amount_positive CHECK (net_amount > 0) · sp_installments_credit_only CHECK (installments = 1 OR method = 'credit_card') · sp_installments_positive CHECK (installments >= 1) · sp_fee_nonnegative CHECK (fee_amount >= 0 AND fee_percentage >= 0) · sp_cash_only_change CHECK (change_amount = 0 OR method = 'cash') · sp_change_method_required CHECK (change_amount = 0 OR change_method IS NOT NULL) · sp_change_method_valid CHECK (change_method IS NULL OR change_method IN ('cash', 'pix')) · sp_change_nonnegative CHECK (change_amount >= 0) · sp_amount_tendered_gte CHECK (amount_tendered >= net_amount) · sp_net_amount_eq CHECK (ROUND(net_amount, 2) = ROUND(amount_tendered - change_amount, 2)) · sp_net_amount_positive CHECK (net_amount > 0) · sp_installments_credit_only CHECK (installments = 1 OR method = 'credit_card') · sp_installments_positive CHECK (installments >= 1) · sp_fee_nonnegative CHECK (fee_amount >= 0 AND fee_percentage >= 0)
- Índices: idx_sale_payments_sale_id, idx_sale_payments_company_date, idx_sale_payments_method, uq_sale_payments_external (único)
- RLS nas migrations: ligado · policies: sale_payments_company
- Migrations: base, 20260522_sale_payments_table, 202609261100_channel_orders_foundation
- Código: app/api/caixa/fechar/route.ts, app/(dashboard)/vendas/[id]/imprimir/page.tsx, app/(dashboard)/vendas/[id]/page.tsx, lib/receipts/getReceiptData.ts (+1)

### `sale_adjustments`
- Colunas: `id` bigserial PK; `company_id` int →companies; `sale_id` int →sales; `adjustment_type` text; `status` text; `reason` text; `idempotency_key` text; `request_hash` text; `created_by` uuid →users; `authorized_by` uuid; `authorization_token_id` uuid; `adjustment_date` date; `cancelled_gross` numeric(12,2); `cancelled_discount` numeric(12,2); `cancelled_surcharge` numeric(12,2); `cancelled_effective` numeric(12,2); `cashback_restored` numeric(12,2); `refund_due` numeric(12,2); `impact` jsonb; `created_at` timestamptz
- Constraints: uq_sale_adjustments_idem UNIQUE (company_id, idempotency_key)
- Índices: idx_sale_adjustments_sale, idx_sale_adjustments_company_date
- Triggers: trg_sale_adjustments_immutable→fn_sale_adjustments_immutable
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202611231000_sale_partial_cancellation
- Código: services/vendas.adjustments.service.ts

### `sale_adjustment_items`
- Colunas: `id` bigserial PK; `adjustment_id` bigint →sale_adjustments; `company_id` int →companies; `sale_id` int →sales; `sale_item_id` int →sale_items; `product_variation_id` int →product_variations; `quantity` int; `unit_price` numeric(10,2); `line_net` numeric(12,2); `discount_share` numeric(12,2); `surcharge_share` numeric(12,2); `cashback_share` numeric(12,2); `effective_amount` numeric(12,2); `unit_cost` numeric(10,4); `cmv_amount` numeric(12,2); `disposition` text; `stock_status` text; `condition_notes` text; `resolved_at` timestamptz; `resolved_by` uuid; `cmv_reversed_at` date; `created_at` timestamptz
- Índices: idx_sale_adj_items_adjustment, idx_sale_adj_items_sale_item, idx_sale_adj_items_awaiting
- Triggers: trg_sale_adjustment_items_immutable→fn_sale_adjustments_immutable
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202611231000_sale_partial_cancellation
- Código: services/vendas.adjustments.service.ts

### `exchanges`
- Colunas: `id` serial PK; `company_id` int →companies; `original_sale_id` int →sales; `customer_id` int →customers; `status` text; `returned_amount` numeric(10,2); `credit_issued` numeric(10,2); `notes` text; `created_by` uuid →users; `created_at` timestamptz
- Índices: idx_exchanges_sale, idx_exchanges_customer, idx_exchanges_company
- Triggers: trg_block_exchange_after_adjustment→fn_block_sale_ops_after_adjustment
- RLS nas migrations: ligado · policies: exchanges: service_role full access
- Migrations: 20260609_exchanges, 202611231000_sale_partial_cancellation
- Código: app/(dashboard)/vendas/[id]/page.tsx, app/(dashboard)/vendas/page.tsx, services/sellerDashboard.ts

### `finance_entries`
- Colunas: `id` serial PK; `type` finance_entry_type; `category` finance_category; `description` text; `amount` numeric(12,2); `reference_date` date; `company_id` int →companies; `sale_id` int →sales; `stock_lot_id` int →stock_lots; `marketing_cost_id` int →marketing_costs; `return_id` int →returns; `notes` text; `created_at` timestamptz; `created_by` uuid →users; `payment_method` payment_method; `cash_movement_id` bigint →cash_movements; `paid_at` date; `payment_status` text
- Constraints: finance_entries_amount_positive CHECK (amount > 0) · uq_finance_entry_marketing_cost UNIQUE (marketing_cost_id) · fe_cash_movement_requires_cash_method CHECK (cash_movement_id IS NULL OR payment_method = 'cash') · fe_payment_method_paid_at_together CHECK ( (payment_method IS NULL AND paid_at IS NULL) OR (payment_method IS  · fe_cash_movement_id_unique UNIQUE (cash_movement_id) · fe_cash_movement_requires_cash_method CHECK (cash_movement_id IS NULL OR payment_method IS NOT NULL) · fe_payment_status_valid CHECK (payment_status IN ('paid', 'pending')) · fe_pending_has_no_payment CHECK (payment_status <> 'pending' OR (paid_at IS NULL AND payment_method IS NULL AN · fe_payment_status_valid CHECK (payment_status IN ('paid', 'pending', 'scheduled')) · fe_scheduled_requires_payment_plan CHECK (payment_status <> 'scheduled' OR (type = 'expense' AND paid_at IS NO
- Índices: idx_fe_company_date, idx_fe_sale_id, idx_fe_paid_at, idx_finance_entries_company_created_at, idx_finance_entries_company_reference_date, idx_finance_entries_company_type_category, idx_finance_entries_sale, idx_finance_entries_stock_lot, idx_finance_entries_marketing_cost, idx_finance_entries_return, idx_fe_pending_due, idx_fe_scheduled_due
- RLS nas migrations: ligado · policies: finance_entries_company, finance_entries_insert_company, finance_entries_update_company, finance_entries_delete_company
- Migrations: base, 20260705_marketing_costs_finance_entries_sync, 20260710_02_finance_entries_payment_fields, 20260720_fix_fe_cash_movement_requires_cash_method, 20260728_finance_entries_list_indexes, 202610011000_finance_entries_payment_status, 202611181000_finance_entries_scheduled_status
- Código: app/api/financeiro/resumo/route.ts, app/api/financeiro/lancamentos/route.ts, app/api/financeiro/lancamentos/[id]/agendamento/route.ts, app/api/financeiro/lancamentos/[id]/route.ts (+7)

### `payment_fee_settings`
- Colunas: `id` serial PK; `company_id` int →companies; `payment_method` text; `installments` int; `label` text; `fee_percentage` numeric(6,4); `updated_at` timestamptz
- Constraints: UNIQUE (company_id, payment_method, installments)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base
- Código: app/api/configuracoes/taxas-pagamento/route.ts

### `pedidos`
- Colunas: `sale_id` integer →sales; `customer_id` integer →customers; `stock_processed` boolean; `processing_lock` boolean; `processing_claimed_at` timestamptz
- Índices: idx_pedidos_external_source_lock
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: 20260515_nuvemshop_sale_link, 20260521_webhook_idempotency
- Código: app/api/webhooks/nuvemshop/order/route.ts

### `pedidos_itens`
- Colunas: `product_variation_id` int →product_variations; `mapped` boolean
- Índices: idx_pedidos_itens_pv
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: 20260618_fix_pedidos_itens_webhook_columns
- Código: app/api/webhooks/nuvemshop/order/route.ts

### `produto_map`
- Colunas: `id` bigserial PK; `source` text; `external_product_id` text; `internal_product_id` bigint; `product_variation_id` int →product_variations; `external_variant_id` text; `external_sku` text; `last_stock_synced_at` timestamptz; `synced_at` timestamptz; `produto_id` bigint
- Constraints: uq_produto_map UNIQUE (produto_id, source)
- Índices: uq_produto_map_variant (único), idx_produto_map_produto_id, uq_produto_map_produto_only (único), uq_produto_map_variation_internal (único)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260515_fix_produto_map_produto_id_type, 20260616_fix_produto_map_constraints
- Código: app/api/webhooks/nuvemshop/order/route.ts, lib/services/nuvemshopSyncService.ts, services/nuvemshop/mappings.service.ts

### `nuvemshop_sync_logs`
- Colunas: `id` bigserial PK; `event_type` text; `direction` text; `product_variation_id` int; `external_product_id` text; `external_variant_id` text; `external_order_id` text; `stock_before` int; `stock_after` int; `success` boolean; `error_message` text; `metadata` jsonb; `created_at` timestamptz
- Índices: idx_ns_sync_logs_pv, idx_ns_sync_logs_failures
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base
- Código: lib/services/nuvemshopSyncService.ts, services/nuvemshop/mappings.service.ts

### `company_integrations`
- Colunas: `id` bigserial PK; `company_id` int →companies; `provider` text; `external_account_id` text; `status` text; `settings` jsonb; `last_error` text; `created_at` timestamptz; `updated_at` timestamptz; `created_by` uuid →auth; `credential_expires_at` timestamptz; `oauth_scopes` text[]; `credential_refreshed_at` timestamptz; `last_validated_at` timestamptz; `connected_at` timestamptz; `disconnected_at` timestamptz; `refresh_lease_until` timestamptz; `refresh_lease_owner` text
- Constraints: company_integrations_provider_check CHECK (provider IN ('chatwoot', 'meta', 'nuvemshop', 'focus_nfe')) · company_integrations_provider_check CHECK (provider IN ('chatwoot', 'meta', 'nuvemshop', 'focus_nfe', 'fiscal_ · company_integrations_provider_check CHECK (provider IN ('chatwoot', 'meta', 'nuvemshop', 'focus_nfe', 'fiscal_ · company_integrations_status_check CHECK (status IN ('pending', 'active', 'inactive', 'error', 'needs_reauth')) · company_integrations_provider_check CHECK (provider IN ('chatwoot', 'meta', 'nuvemshop', 'focus_nfe', 'fiscal_
- Índices: uq_company_integrations_provider_account (único), idx_company_integrations_company, idx_company_integrations_provider_status, idx_company_integrations_credential_expiry
- Triggers: trg_company_integrations_touch_updated_at→company_integrations_touch_updated_at
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 20260817_integration_foundation_schema, 20260821_focus_nfe_fiscal_foundation, 202609051100_fiscal_operation_policies_and_certificate_metadata, 202609241000_mercadolivre_oauth_foundation, 202609281000_shopee_provider_foundation
- Código: app/(dashboard)/vendas/[id]/page.tsx, lib/integrations/mercadolivre/tokens.ts, lib/integrations/shopee/tokens.ts, services/integrations/shopee.service.ts (+4)

### `integration_secrets`
- Colunas: `id` bigserial PK; `integration_id` bigint →company_integrations; `company_id` int →companies; `key` text; `ciphertext` text; `key_version` int; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: UNIQUE (integration_id, key)
- Índices: idx_integration_secrets_company
- Triggers: trg_integration_secrets_touch_updated_at→company_integrations_touch_updated_at
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 20260817_integration_foundation_schema
- Código: services/integrations/secrets.service.ts

### `channel_listings`
- Colunas: `id` bigserial PK; `company_id` int →companies; `integration_id` bigint →company_integrations; `provider` text; `product_id` int →products; `product_variation_id` int →product_variations; `seller_sku` text; `external_listing_id` text; `external_variant_id` text; `external_product_id` text; `external_group_id` text; `external_ids` jsonb; `external_category_id` text; `external_status` text; `external_sub_status` text[]; `permalink` text; `local_status` text; `channel_price` numeric(12,2); `last_sent_price` numeric(12,2); `synced_quantity` int; `last_synced_at` timestamptz; `last_error` text; `publish_attempt_id` uuid; `publish_lease_until` timestamptz; `metadata` jsonb; `created_by` uuid; `created_at` timestamptz; `updated_at` timestamptz; `listing_type_id` text; `offer_key` text; `stock_sync_pending` boolean; `last_reconciled_at` timestamptz; `last_reconcile_error` text
- Constraints: channel_listings_local_status_valid CHECK (local_status IN ('draft', 'publishing', 'active', 'paused', 'error' · channel_listings_channel_price_positive CHECK (channel_price IS NULL OR channel_price > 0) · channel_listings_synced_quantity_non_negative CHECK (synced_quantity IS NULL OR synced_quantity >= 0) · channel_listings_offer_key_valid CHECK (offer_key ~ '^[a-z0-9][a-z0-9_-]{0,59}$')
- Índices: uq_channel_listings_live_variation (único), uq_channel_listings_external_listing (único), uq_channel_listings_external_variant (único), idx_channel_listings_company_product, idx_channel_listings_variation, idx_channel_listings_seller_sku, uq_channel_listings_live_offer (único), idx_channel_listings_stock_sync_pending, idx_channel_listings_reconcile_due
- Triggers: trg_channel_listings_touch_updated_at→company_integrations_touch_updated_at, trg_channel_listings_validate→fn_channel_listings_validate
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609251000_channel_listings, 202609260900_channel_listings_multi_offer, 202609261100_channel_orders_foundation, 202609271000_channel_listings_reconcile
- Código: services/channels/listings.service.ts, services/channels/listingsReconcile.service.ts, services/channels/stockFanout.service.ts, services/channels/channelOrders.service.ts

### `channel_orders`
- Colunas: `id` bigserial PK; `company_id` int →companies; `integration_id` bigint →company_integrations; `provider` text; `external_order_id` text; `external_pack_id` text; `external_shipment_id` text; `channel_status` text; `payment_status` text; `shipping_status` text; `shipping_substatus` text; `shipping_mode` text; `shipping_logistic_type` text; `tracking_number` text; `processing_state` text; `attention_code` text; `attention_reason` text; `sale_id` int →sales; `customer_id` int →customers; `buyer_external_id` text; `buyer_nickname` text; `currency` text; `gross_amount` numeric(12,2); `paid_amount` numeric(12,2); `marketplace_fees` numeric(12,2); `shipping_cost_seller` numeric(12,2); `shipping_cost_buyer` numeric(12,2); `other_costs` numeric(12,2); `taxes_amount` numeric(12,2); `net_amount` numeric(12,2); `money_release_date` timestamptz; `fees_posted` numeric(12,2); `shipping_posted` numeric(12,2); `financial_sources` jsonb; `is_test` boolean; `tags` text[]; `raw_snapshot` jsonb; `metadata` jsonb; `created_at_external` timestamptz; `updated_at_external` timestamptz; `last_synced_at` timestamptz; `imported_at` timestamptz; `cancelled_at` timestamptz; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: channel_orders_state_valid CHECK (processing_state IN ('pending', 'awaiting_payment', 'needs_attention', 'impo · channel_orders_imported_has_sale CHECK (processing_state <> 'imported' OR sale_id IS NOT NULL) · channel_orders_posted_non_negative CHECK (fees_posted >= 0 AND shipping_posted >= 0)
- Índices: uq_channel_orders_external (único), uq_channel_orders_sale (único), idx_channel_orders_company_state
- Triggers: trg_channel_orders_touch_updated_at→company_integrations_touch_updated_at, trg_channel_orders_validate→fn_channel_orders_validate
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609261100_channel_orders_foundation
- Código: app/(dashboard)/vendas/[id]/page.tsx, services/channels/channelOrders.service.ts

### `channel_order_items`
- Colunas: `id` bigserial PK; `channel_order_id` bigint →channel_orders; `company_id` int →companies; `line_no` int; `external_item_id` text; `external_variation_id` text; `external_user_product_id` text; `seller_sku` text; `title` text; `quantity` int; `unit_price` numeric(12,2); `sale_fee` numeric(12,2); `listing_type_id` text; `channel_listing_id` bigint →channel_listings; `product_variation_id` int →product_variations; `mapping_status` text; `mapping_note` text; `listing_resolution` text; `created_at` timestamptz
- Constraints: channel_order_items_qty_positive CHECK (quantity > 0) · channel_order_items_price_non_negative CHECK (unit_price >= 0) · channel_order_items_mapping_valid CHECK (mapping_status IN ('mapped', 'unmapped', 'conflict')) · channel_order_items_mapped_has_variation CHECK (mapping_status <> 'mapped' OR product_variation_id IS NOT NULL · channel_order_items_resolution_valid CHECK (listing_resolution IN ('exact', 'user_product_id', 'seller_sku', ' · channel_order_items_resolution_listing CHECK ((listing_resolution <> 'exact' OR channel_listing_id IS NOT NULL
- Índices: uq_channel_order_items_line (único)
- Triggers: trg_channel_order_items_validate→fn_channel_order_items_validate
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609261100_channel_orders_foundation
- Código: services/channels/listings.service.ts

### `inbound_events`
- Colunas: `id` bigserial PK; `company_id` int →companies; `integration_id` bigint →company_integrations; `provider` text; `topic` text; `resource` text; `dedup_key` text; `external_event_id` text; `status` text; `attempts` int; `received_count` int; `available_at` timestamptz; `locked_at` timestamptz; `locked_by` text; `last_error` text; `payload` jsonb; `created_at` timestamptz; `updated_at` timestamptz; `processed_at` timestamptz
- Constraints: inbound_events_status_valid CHECK (status IN ('pending', 'processing', 'processed', 'failed', 'dead'))
- Índices: uq_inbound_events_open (único), idx_inbound_events_claim, idx_inbound_events_company
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 202609261100_channel_orders_foundation
- Código: só via SQL/RPC/view

### `integration_outbox`
- Colunas: `id` bigserial PK; `company_id` int →companies; `event_id` text UQ; `event_type` text; `aggregate_type` text; `aggregate_id` text; `payload` jsonb; `status` text; `attempts` int; `available_at` timestamptz; `locked_at` timestamptz; `locked_by` text; `last_error` text; `processed_at` timestamptz; `created_at` timestamptz
- Constraints: integration_outbox_status_check CHECK (status IN ('pending', 'processing', 'dispatched', 'processed', 'failed'
- Índices: idx_integration_outbox_company_created, idx_integration_outbox_status_available, idx_integration_outbox_event_type, idx_integration_outbox_aggregate
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 20260817_integration_foundation_schema, 20260818_integration_event_deliveries
- Código: services/integrations/outbox.service.ts

### `integration_event_deliveries`
- Colunas: `id` bigserial PK; `outbox_event_id` bigint →integration_outbox; `company_id` int →companies; `destination` text; `status` text; `attempts` int; `available_at` timestamptz; `locked_at` timestamptz; `locked_by` text; `last_error` text; `processed_at` timestamptz; `created_at` timestamptz
- Constraints: UNIQUE (outbox_event_id, destination) · integration_event_deliveries_status_check CHECK (status IN ('pending', 'processing', 'processed', 'skipped', '
- Índices: idx_integration_event_deliveries_status_available, idx_integration_event_deliveries_company, idx_integration_event_deliveries_outbox_event
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 20260818_integration_event_deliveries, 20260819_integration_event_deliveries_skipped_status
- Código: services/integrations/outbox.service.ts, services/integrations/deliveries.service.ts

### `media`
- Colunas: `id` bigserial PK; `public_id` uuid; `company_id` int →companies; `storage_key` text; `external_url` text; `visibility` text; `original_filename` text; `extension` text; `mime_type` text; `file_size` bigint; `width` int; `height` int; `checksum_sha256` text; `status` media_status; `created_source` text; `metadata` jsonb; `uploaded_by` uuid →auth; `alt_text` text; `active` boolean; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_media_public_id UNIQUE (public_id) · chk_media_storage_xor CHECK ( (storage_key IS NOT NULL) <> (external_url IS NOT NULL) ) · media_created_source_check CHECK (created_source IN ('upload', 'migration', 'marketplace', 'import', 'camera', · uq_media_public_id UNIQUE (public_id) · chk_media_storage_xor CHECK ( (storage_key IS NOT NULL) <> (external_url IS NOT NULL) ) · media_created_source_check CHECK (created_source IN ('upload', 'migration', 'marketplace', 'import', 'camera',
- Índices: uq_media_storage_key (único), idx_media_company, idx_media_checksum
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260707_create_media_hub, 20260711_crm_media_attachments
- Código: services/wholesale/categoryCovers.ts, services/wholesale/banners.ts, services/media.service.ts

### `media_usages`
- Colunas: `id` bigserial PK; `media_id` bigint →media; `entity_type` text; `entity_id` text; `role` text; `position` int; `company_id` int →companies; `created_at` timestamptz; `created_by` uuid →auth
- Constraints: UNIQUE (entity_type, entity_id, role, position) · media_usages_entity_type_check CHECK (entity_type IN ('product', 'product_variation', 'shipment', 'crm_message · UNIQUE (entity_type, entity_id, role, position) · media_usages_entity_type_check CHECK (entity_type IN ('product', 'product_variation', 'shipment', 'crm_message · media_usages_entity_type_check CHECK (entity_type IN ('product', 'product_variation', 'shipment', 'crm_message
- Índices: uq_media_usages_singular_role (único), idx_media_usages_entity, idx_media_usages_media, idx_media_usages_company
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260707_create_media_hub, 20260711_crm_media_attachments, 202609050900_wholesale_catalog_settings_and_company_logo
- Código: services/catalog/productPictures.ts, services/wholesale/adminStatus.ts, services/media.service.ts

### `media_renditions`
- Colunas: `id` bigserial PK; `media_id` bigint →media; `variant` text; `storage_key` text; `mime_type` text; `width` int; `height` int; `file_size` bigint; `created_at` timestamptz
- Constraints: UNIQUE (media_id, variant) · UNIQUE (media_id, variant)
- RLS nas migrations: sem ENABLE localizado · sem policy localizada
- Migrations: base, 20260707_create_media_hub
- Código: só via SQL/RPC/view

### `wholesale_orders`
- Colunas: `id` uuid PK; `company_id` int →companies; `order_number` bigint; `code` text; `status` text; `customer_name` text; `customer_phone` text; `total_items` int; `subtotal` numeric(10,2); `minimum_order_amount` numeric(10,2); `idempotency_key` uuid; `request_ip_hash` text; `sale_id` int →sales; `created_at` timestamptz; `updated_at` timestamptz
- Constraints: uq_wholesale_orders_company_code UNIQUE (company_id, code) · uq_wholesale_orders_company_number UNIQUE (company_id, order_number) · uq_wholesale_orders_company_idempotency UNIQUE (company_id, idempotency_key) · chk_wholesale_orders_subtotal_covers_minimum CHECK (subtotal >= minimum_order_amount) · chk_wholesale_orders_contact_pair CHECK ((customer_name IS NULL) = (customer_phone IS NULL))
- Índices: idx_wholesale_orders_company_created, idx_wholesale_orders_company_status, idx_wholesale_orders_company_phone, idx_wholesale_orders_company_ip
- Triggers: trg_wholesale_orders_touch_updated_at→company_integrations_touch_updated_at
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 20260921_wholesale_orders, 202610131000_wholesale_orders_optional_contact
- Código: services/wholesale/orders.ts, services/wholesale/ordersAdmin.ts

### `wholesale_order_items`
- Colunas: `id` bigserial PK; `order_id` uuid →wholesale_orders; `company_id` int →companies; `position` int; `variation_id` int →product_variations; `product_id` int →products; `product_name` text; `sku` text; `attributes` jsonb; `quantity` int; `unit_price` numeric(10,2); `subtotal` numeric(10,2)
- Constraints: uq_wholesale_order_items_position UNIQUE (order_id, position) · chk_wholesale_order_items_subtotal CHECK (subtotal = quantity * unit_price)
- Índices: idx_wholesale_order_items_company_sku, idx_wholesale_order_items_variation
- RLS nas migrations: ligado · sem policy localizada
- Migrations: 20260921_wholesale_orders
- Código: services/wholesale/orders.ts

## 9. Consultas de validação (somente leitura, NÃO executadas)

Rodar uma por vez no SQL Editor. Complementam [sql/2027-security-verification-readonly.sql](sql/2027-security-verification-readonly.sql), que cobre permissões (C1).

```sql
-- V1 kits e composições
SELECT (SELECT count(*) FROM products WHERE product_kind='kit') kits,
       (SELECT count(*) FROM product_kit_components) componentes;
-- V2 fila de disponibilidade
SELECT status, count(*), min(created_at), max(created_at) FROM stock_availability_changes GROUP BY 1;
-- V3 notificações e anúncios
SELECT status, count(*), max(created_at) FROM inbound_events GROUP BY 1;
SELECT provider, local_status, listing_type_id, stock_sync_pending, count(*) FROM channel_listings GROUP BY 1,2,3,4;
-- V4 agendamentos
SELECT jobname, schedule, active FROM cron.job ORDER BY 1;
-- V5 cobertura de cor e tamanho em variações ativas
SELECT t.slug, count(DISTINCT v.id) FROM product_variations v
JOIN product_variation_attributes a ON a.product_variation_id=v.id
JOIN variation_types t ON t.id=a.variation_type_id WHERE v.active GROUP BY 1;
SELECT count(*) AS variacoes_ativas FROM product_variations WHERE active;
-- V6 custo zero em produtos ativos
SELECT count(*) FROM product_variations v JOIN products p ON p.id=v.product_id
WHERE p.active AND v.active AND p.product_kind='standard' AND COALESCE(v.cost_override,p.base_cost,0)=0;
-- V7 famílias
SELECT g.id, g.name, count(p.id) FROM product_color_groups g LEFT JOIN products p ON p.color_group_id=g.id GROUP BY 1,2 ORDER BY 2;
-- V8 objetos recentes (migrations aplicadas)
SELECT to_regclass('public.channel_orders'), to_regclass('public.sale_adjustments'),
       to_regprocedure('public.rpc_import_channel_order(integer,bigint,uuid,jsonb)');
```
