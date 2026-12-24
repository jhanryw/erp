# Auditoria técnica e funcional — ERP Santtorini

**Data:** 2026-11-06 · **Tipo:** somente leitura (nenhum código, banco, configuração ou dado foi alterado; único arquivo criado é este relatório).
**Branch auditada:** `main` (working tree limpo) · **Commit de referência:** `fd6b7ed`.

## 0. Limitações e método (leia primeiro)

- **Sem acesso ao banco de produção nem ao ambiente de deploy.** Tudo abaixo sobre o banco vem das **migrations** (`supabase/migrations/*`, 186 arquivos) e dos documentos do repositório. Migrations existentes **não provam** que foram aplicadas. O próprio repositório admite isso: `docs/database-source-of-truth-plan.md` diz que não há como reconstruir quais migrations rodaram, que objetos ativos (funções/triggers) existem no banco sem migration, e que `DATABASE_SCHEMA.sql` / `src/lib/db/migrations/000_schema_completo.sql` estão desatualizados.
- Único teste executado: `npx vitest run` (não destrutivo, sem rede/banco real) → **220 arquivos passaram, 1 ignorado; 2.597 testes passaram, 8 ignorados.** Não foi rodado `tsc`, `next build`, nem teste contra APIs externas.
- Nenhum segredo foi lido ou impresso. `.env.example` foi consultado apenas pelos nomes das variáveis.
- Rótulos de confiança usados: **[CÓDIGO]** confirmado no código · **[MIGRATION]** declarado em migration (aplicação não confirmada) · **[TESTE]** confirmado por teste não destrutivo · **[INDÍCIO]** inferido, não confirmado · **[N/V]** não foi possível verificar.
- A auditoria foi ampla, não exaustiva: 184 rotas de API, ~1.300 arquivos. Pontos lidos linha a linha: webhook de pedido Nuvemshop, contexto/mappings/sync Nuvemshop, fundações de kits, estoque multi-local, `channel_listings`, `channel_orders`, Shopee adapter, `wholesale_orders`, `resolveSalePrice`, middleware. O restante foi inspecionado por cabeçalhos de migration, nomes de função e `grep`.

---

## A. Resumo executivo

**Diagnóstico geral.** O sistema é um ERP Next.js 14 + Supabase (Postgres) multi-tenant (`company_id` em quase tudo), com módulos bem avançados em estoque multi-local, fiscal (Focus NFe), CRM/Chatwoot, kits e um **Marketplace Hub** genérico (Mercado Livre funcional em código; Shopee parcial). O código novo (2026-09 em diante) tem qualidade alta: RPCs transacionais com lock, idempotência, leases, testes e comentários de decisão. O ponto fraco é o **núcleo antigo**: a Nuvemshop usa um caminho paralelo e single-tenant, e a fonte de verdade do schema base não está versionada.

**Pontos fortes**
1. Estoque com saldo por variação×local (`stock_balances`, `CHECK quantity >= 0`), `FOR UPDATE` em ordem determinística nas RPCs de venda, e fila de domínio para propagar mudanças aos canais. [MIGRATION `20260610_multi_estoque.sql`, `202609231100_rpc_create_sale_kits.sql`, `202609261100_channel_orders_foundation.sql`]
2. Kits modelados sem saldo próprio (trigger bloqueia `stock_balances` de kit), disponibilidade derivada dos componentes, snapshot de consumo em `sale_item_components`. [MIGRATION `202609231000`]
3. `channel_listings` genérico (grão = variação × integração, ids externos extensíveis, preço próprio do canal, lease de publicação). Reaproveitável por qualquer marketplace. [MIGRATION `202609251000`, `202609260900`]
4. Fundação OAuth genérica com refresh sob lease/fencing (ML e Shopee). [CÓDIGO `lib/integrations/mercadolivre/tokens.ts`]
5. Vínculo explícito de **cores do mesmo modelo** já existe (`products.color_group_id` → `product_color_groups`), sem agrupamento automático. [MIGRATION `202610091300`; CÓDIGO `services/wholesale/colorGroups.ts`]
6. Suíte de testes ampla (219 arquivos de teste, 2.597 testes passando). [TESTE]

**Principais problemas**
1. **Webhook de pedido da Nuvemshop é single-tenant e fora do padrão novo**: lê loja/token direto do `env`, ignora o `store_id` do payload, não usa `resolveNuvemshopContextForStore` (que o webhook de produto usa). [CÓDIGO `api/webhooks/nuvemshop/order/route.ts`]
2. **Janela de venda duplicada no webhook de pedido**: se a venda é criada (`rpc_create_sale`) e o processo cai antes de gravar `stock_processed/sale_id`, o lock “zumbi” é liberado após 5 min e o reprocessamento cria **outra venda**. Não há chave de idempotência na criação da venda por `external_id`. [CÓDIGO + MIGRATION `20260521_webhook_idempotency.sql`] — classificado como **hipótese forte, não reproduzida**.
3. **Nuvemshop só publica na criação**: não há função de atualizar preço, nome, descrição ou imagens de produto já publicado (o client só exporta create/addImage/updateVariantStock/get/list). Preço divergente entre ERP e loja não é corrigido por sincronização. [CÓDIGO `lib/integrations/nuvemshop.ts` — lista de funções exportadas]
4. **Schema base fora de controle de versão** (`companies`, `products`, `customers`, `pedidos`, `pedidos_itens`, funções de numeração e cashback, `rpc_create_sale` com duas assinaturas coexistindo). [Doc do repositório; MIGRATION]
5. **Atacado tem dois mundos desconectados**: (a) site público → `wholesale_orders` (intenção, **não baixa estoque, não cria venda**) e (b) venda de atacado no PDV (`sale_type='wholesale'`). A ligação `wholesale_orders.sale_id` existe no schema, mas **nenhum código a preenche**. [CÓDIGO]
6. **Segurança/dependências**: `npm audit` (prod) = 13 vulnerabilidades (1 crítica, 11 altas, 1 moderada), incluindo `axios` e `sharp` (diretas). **Não há CI** no repositório (nenhum `.github`/workflow). 5 rotas de automação n8n comparam segredo com `===`.
7. **Shopee**: OAuth/catálogo/criação de anúncio existem; atualização de estoque, preço, pausa, importação de pedidos **não implementadas** (`notImplemented`).

---

## B. Mapa da arquitetura atual

```
 Navegador (staff)        Site público Atacado        Marketplaces / Nuvemshop / Chatwoot / n8n
        │                   (host próprio via              │ webhooks (HMAC / segredo / sem assinatura ML)
        ▼                    rewrite no middleware)        ▼
 ┌──────────────────────────── Next.js 14 (App Router) em Docker/EasyPanel ───────────────────────────┐
 │ middleware.ts  → só autenticação (Supabase getUser); rotas públicas por prefixo                    │
 │ (dashboard)/*  → telas staff (requirePageRole)   atacado/* → catálogo público                        │
 │ api/*  (184 rotas) → requireRole / requireChannelUser / requireIntegrationAdmin / segredos           │
 │ services/*  lib/*  → regra de negócio, clients HTTP, adaptadores de canal                           │
 └───────────────┬───────────────────────────────────────────────────────────────┬────────────────────┘
                 │ service_role (createAdminClient) — bypassa RLS                  │ jobs: /api/jobs/* (CRON_SECRET)
                 ▼                                                                  ▲ disparados por pg_cron+pg_net e/ou cron externo
        Supabase self-hosted (Postgres + Auth + Storage + Realtime)  ────────────────┘
        RPCs plpgsql transacionais (venda, estoque, canal, fiscal, kits, atacado)
```

- **Stack** [CÓDIGO `package.json`]: Next 14.2, React 18, TypeScript, Supabase JS/SSR, TanStack Query, zod, react-hook-form, Tailwind, vitest, sharp, xlsx, papaparse, web-push, node-forge (certificado fiscal).
- **Autenticação**: Supabase Auth; middleware só verifica sessão; **autorização por role** em cada rota (`requireRole('usuario'|'gerente'|…')`) e layouts (`requirePageRole`). `public.users.role` é a fonte. [CÓDIGO `src/middleware.ts`]
- **Acesso a dados**: quase tudo via `createAdminClient()` (service_role). Ou seja, **o isolamento entre empresas depende do código filtrar `company_id`**, não de RLS (RLS é a camada secundária — ver K).
- **Jobs/filas**: `/api/jobs/*` (cashback, reconcile de canais, inbound de canais, estoque/availability, refresh de views, tokens ML, integrações/outbox, resumo diário) protegidos por `CRON_SECRET`; `pg_cron`+`pg_net` aparecem **apenas** para o resumo diário (`202609091204`). Quem agenda os demais jobs **[N/V]** (provavelmente cron externo/EasyPanel/n8n).
- **Filas internas**: `integration_outbox` + `integration_event_deliveries` (eventos de domínio → n8n/Chatwoot), `inbound_events` (webhooks de canal, claim SKIP LOCKED, backoff, dead-letter), `stock_availability_changes` (estoque→canais).
- **Integrações**: Nuvemshop, Mercado Livre, Shopee, Chatwoot, n8n, Focus NFe (fiscal), Meta (CAPI/pixel), push (web-push), geocoding/CEP.

**Duplicações e acoplamentos relevantes para multicanal**
| Achado | Evidência | Impacto |
|---|---|---|
| Dois caminhos Nuvemshop: legado (`produto_map`, `pedidos`, `pedidos_itens`, env) × novo (context por empresa, `company_integrations`) | `services/nuvemshop/context.service.ts` (novo) × `webhooks/nuvemshop/order/route.ts` (legado) | Nuvemshop não usa `channel_listings`/`channel_orders`; pedido da Nuvemshop vive em tabelas próprias |
| Dois modelos de “pedido de canal”: `pedidos/pedidos_itens` (Nuvemshop) × `channel_orders/channel_order_items` (ML) | migrations `20260618_fix_pedidos_itens_webhook_columns`, `202609261100` | Indicadores unificados exigem juntar duas fontes |
| `produto_map` sem `company_id`/loja | `mappings.service.ts` (comentário no topo) | Isolamento só por código; 1 loja ativa por empresa (409 se houver 2) |
| `rpc_create_sale` com 2 assinaturas ativas e redefinida em 15 migrations | `grep CREATE OR REPLACE FUNCTION public.rpc_create_sale`; doc de source-of-truth | Difícil saber qual corpo está vigente |
| Nomenclatura de migrations mista (`YYYYMMDD_` × `YYYYMMDDHHMM_`) | listagem de `supabase/migrations` | Ordem lexical pode divergir da ordem cronológica no mesmo dia [INDÍCIO] |

---

## C. Inventário de módulos

| Módulo | Finalidade | Estágio | Dependências | Evidência |
|---|---|---|---|---|
| Catálogo/PIM | Produto, variação, SKU, atributos, tipos/modelos, marcas, mídia | **Implementado** (código+migrations); estado real **[N/V]** | `products`, `product_variations`, `product_attribute_values`, `brands`, `media*` | `services/produtos.service.ts`, `lib/sku/*`, migrations `202607*` |
| Estoque multi-local | Saldo por local, entrada, ajuste, transferência, inventário | **Implementado** | `stock_balances`, `stock_locations`, `stock_movements`, `stock_lots` | `services/estoque.service.ts`, `20260610_multi_estoque.sql` |
| Kits | Produto composto, baixa por componente | **Implementado**; migrations `2026092310–1300` **não confirmadas como aplicadas** (memória do projeto indica pendência) | `product_kit_components`, `sale_item_components` | `services/kits.service.ts`, `202609231000` |
| Vendas/PDV | Venda, pagamento, caixa, cashback, troca, devolução | **Implementado** | `sales`, `sale_items`, `sale_payments`, `rpc_create_sale` | `app/api/vendas/*`, `vendas.service.ts` |
| Fiscal | NF-e/NFC-e via Focus NFe | **Implementado**, homologação/produção **[N/V]** | `fiscal_documents`, policies | `services/fiscal/*`, `docs/fiscal-*` |
| CRM omnichannel | Conversas, identidade, Chatwoot | **Implementado** (inbox, thread, notas) | `crm_*` | migrations `202607*` CRM |
| Nuvemshop | Publicar produto, sync estoque, pedidos | **Parcial** (ver G) | `produto_map`, `pedidos` | `lib/integrations/nuvemshop.ts`, `services/nuvemshop/*` |
| Mercado Livre | OAuth, anúncios, pedidos, preço, tarifas | **Implementado em código; homologação real pendente** | `channel_listings`, `channel_orders`, `inbound_events` | `services/channels/*`, `lib/integrations/mercadolivre/*` |
| Shopee | OAuth, catálogo, criar anúncio | **Parcial/experimental** | `company_integrations`, `channel_listings` | `lib/integrations/shopee/adapter.ts` |
| Atacado — site público | Catálogo→carrinho→WhatsApp, registro de pedido | **Implementado**; deploy/migrations pendentes **[N/V]** | `wholesale_*`, `products.wholesale_enabled` | `app/atacado/*`, `services/wholesale/*` |
| Atacado — admin | Banners, textos, categorias, cores, pedidos | **Implementado** | `wholesale_site_*`, `wholesale_orders` | `app/(dashboard)/configuracoes/atacado`, `pedidos-atacado` |
| Atacado — venda no PDV | `sale_type='wholesale'` | **Implementado** (preço por `resolveSalePrice`) | `sales.sale_type` | `202608311200`, `api/vendas/route.ts` |
| Frete | Zonas, regras, envios, repasse | **Implementado** | `shipping_*`, `shipments` | `app/api/shipping/*` |
| Financeiro/DRE | Lançamentos, DRE | **Implementado** | `finance_entries`, views | `app/api/financeiro/*` |
| Analytics/Inteligência | ABC, giro, ruptura, sugestão de compra | **Implementado** (views/MVs) | `vw_*`, `mv_*` | `app/(dashboard)/inteligencia` |
| Push, alertas, n8n | Notificações e automações | **Implementado** | `push_*`, `post_sale_*` | `api/automations/*`, `api/alerts/*` |
| Rota `/api/debug` | — | **Desabilitada** (retorna 403) | — | `app/api/debug/route.ts` |

---

## D. Modelo de dados (resumo)

> Fonte: migrations + `DATABASE_SCHEMA.sql` (base antiga). Tabelas-base (`companies`, `products` original, `customers`, `pedidos`, `pedidos_itens`) **não têm CREATE TABLE rastreado**. [Doc do repositório]

**Catálogo**
- `products` (id serial, `company_id`, `name`, `sku` **não único**, `category_id`, `base_cost`, `base_price`, `wholesale_price`, `wholesale_enabled`, `product_kind` standard|kit imutável, `color_group_id`, `sku_identity_id`, campos fiscais NCM/CST/origem, dimensões de frete, `photo_url`, `active`).
- `product_variations` (`product_id`, `sku_variation`, `price_override`, `wholesale_price_override`, `cost_override`, `active`) + `product_variation_attributes` (N:N variação ↔ `variation_types`/`variation_values`, ex. cor e tamanho).
- `product_sku_identities` — ledger de discriminador de SKU (resolve vários produtos com o mesmo SKU-base). [MIGRATION `202607302600`]
- `category_*`, `product_types`, `product_models`, `type_attributes`, `product_attribute_values`, `brands`, `collections`.
- `media`, `media_usages`, `media_renditions` — Media Hub (foto primária por produto).
- `product_color_groups` + `products.color_group_id` — **agrupamento explícito de cores** (FK composta garante mesma empresa; nada vincula automaticamente).
- `product_kit_components` (kit_variation → component_variation × qty), `sale_item_components`, `variation_availability`, `stock_availability_changes`.

**Estoque**: `stock_locations` (1 principal por empresa), `stock_balances` (variação×local, `CHECK quantity>=0`), `stock_movements`, `stock_lots` (FIFO/custo), `stock` (**legado**, ainda lido pelo webhook Nuvemshop para custo médio), `inventory_counts*`.

**Vendas**: `sales` (`sale_type` retail|wholesale, `sales_channel` pos|manual|whatsapp|nuvemshop|wholesale_site|mercadolivre|shopee, `receipt_token`, snapshots), `sale_items`, `sale_payments`, `exchanges`/`returns`, `cash_register_sessions`, `cashback_*`, `finance_entries`.

**Canais**: `company_integrations` (provider, `external_account_id`, OAuth+lease), `integration_secrets` (cifrados na aplicação), `integration_oauth_states`, `channel_listings`, `channel_orders`/`channel_order_items`, `inbound_events`, `integration_outbox`, `external_entity_links`, e legado Nuvemshop: `produto_map`, `pedidos`, `pedidos_itens`, `nuvemshop_sync_logs`, `webhook_log`.

**Atacado**: `wholesale_orders`/`wholesale_order_items`/`wholesale_order_counters`, `wholesale_site_settings|banners|announcements`, `wholesale_category_covers`, `wholesale_checkout_idempotency` (**obsoleta**, comentário da migration diz que não é reaproveitada).

**Fiscal/CRM/Frete/Outros**: `fiscal_documents(_items)`, `company_fiscal_settings`, `fiscal_operation_policies`, `sale_recipients`, `ibge_municipios`; `crm_*`; `shipping_*`, `shipments`; `audit_log`, `push_*`.

---

## E. Auditoria de catálogo e produtos

Respostas às 12 perguntas do escopo:

1. **Estrutura real**: `products` (pai) + `product_variations` (filha, 1:N) + atributos por variação (N:N). [MIGRATION/`DATABASE_SCHEMA.sql`]
2. **Produto × variante**: distinção existe e é obrigatória — todo produto tem ≥1 variação vendável; estoque, SKU de venda e vínculo com canais são **por variação**. [CÓDIGO `channel_listings.product_variation_id`; `stock_balances.product_variation_id`]
3. **SKUs**: dois níveis. `products.sku` = SKU-mãe (10 dígitos, **não único**, pode repetir entre produtos); `product_variations.sku_variation` = SKU de venda (a unicidade real **não foi confirmada** — o autor da migration `202607302600` pede validação). Para novos produtos há ledger `product_sku_identities` com discriminador (até 99 por base), serializado por `pg_advisory_xact_lock`. Histórico: o maior grupo tinha **44 produtos com o mesmo SKU-base**. [MIGRATION; comentário]
4. **Tamanho/cor/atributos**: por `variation_types`/`variation_values` (dinâmicos, com `sku_code`, `normalized_name`), mais atributos de PIM por tipo/modelo (`type_attributes`, `product_attribute_values`). Cor e tamanho ficam em `product_variation_attributes`. [CÓDIGO `api/variacoes`, `lib/sku/*`]
5. **Várias variantes por produto**: sim.
6. **Grupos/coleções/kits**: `collections` (tabela base); **kits sim** (ver acima); **grupo de cores sim** (`product_color_groups`, hoje usado só pelo atacado); `category_models`/`product_models` são classificações, não famílias.
7. **Preços e custos**: `base_price`/`price_override` (varejo), `wholesale_price`/`wholesale_price_override` (atacado), `base_cost`/`cost_override`; custo real por lote (`stock_lots.cost_per_unit`) e médio (`stock_balances.avg_cost`). Preço por canal: `channel_listings.channel_price` (NULL = herda). Resolução: `resolveSalePrice` (retail: override ?? base; wholesale: override ?? wholesale_price, **sem fallback para varejo**). [CÓDIGO `lib/pricing/resolveSalePrice.ts`]
8. **Imagens**: Media Hub (`media`, `media_usages`, troca atômica de primária via `rpc_set_primary_media`); `products.photo_url`/`product_variations.photo_url` ainda existem e são o que a publicação Nuvemshop lê (campo pode estar NULL — ver G). [CÓDIGO `publish.service.ts`; MIGRATION `20260708`]
9. **Identificação entre canais**: Nuvemshop → `produto_map`; ML/Shopee → `channel_listings`; Chatwoot → `external_entity_links`. Não existe tabela única de “identidade externa de produto” cobrindo os três.
10. **IDs externos**: Nuvemshop (`external_id`, `external_variant_id`), ML (`external_listing_id`, `external_variant_id`, `external_product_id`=user_product, `external_group_id`=family_id), Shopee (reaproveita `channel_listings`).
11. **Fonte oficial**: ERP é a fonte para catálogo/preço/estoque; **mas** só o estoque é sincronizado continuamente à Nuvemshop; preço/nome/imagem do ERP não são republicados. Preço do ML pode virar “preço próprio da oferta” sem alterar a base (decisão registrada na memória do projeto).
12. **Exclusões/alterações/duplicações**: `deleteProductCascade` faz **DELETE físico**; o ledger de SKU sobrevive (ON DELETE SET NULL). Nome+tipo+modelo+ano único por empresa foi imposto por migration (`20260701_products_unique_name_constraint`), que **aborta se houver duplicados** — aplicação real **[N/V]**. Webhook `product/deleted` da Nuvemshop invalida mapeamento (webhook ainda **não registrado** na loja, segundo a memória do projeto).

**Contexto “cores como produtos independentes”**: confirmado como o modelo histórico; o repositório já tem o mecanismo de vínculo explícito (`color_group_id`) e uma sugestão por nome-base (`suggestColorGroups`) apenas para revisão humana. Há ressalva importante: `colorGroups.ts` tolera “migration não aplicada” (`isMissingSchema`) → **não confirmado se `202610091300` foi aplicada**.

---

## F. Auditoria de estoque

**Regras** [MIGRATION/CÓDIGO]
- Saldo por **variação × local**; vendas presenciais consomem só o **local principal** (`p_stock_mode='main_store'`); vendas online (`online_priority`) consomem locais por `priority`. Nuvemshop recebe a **soma dos locais ativos**.
- Venda: `rpc_create_sale` trava (`FOR UPDATE`) as linhas em ordem determinística, valida saldo, baixa, grava `stock_movements`, emite evento no outbox. Falta de saldo → `RAISE EXCEPTION` (sem venda parcial, sem negativo).
- `CHECK (quantity >= 0)` em `stock_balances` impede negativo no nível do banco.
- **Reservas**: não existe reserva de estoque. O atacado público **não reserva** nem baixa (`wholesale_orders` é só intenção).
- Kits: sem saldo; venda baixa componentes e grava snapshot; disponibilidade = mínimo derivado dos componentes (`fn_variation_sellable_quantity`); trigger impede saldo em kit.
- Propagação: mudança de estoque → `stock_availability_changes` → `rpc_process_stock_availability_changes` marca `channel_listings.stock_sync_pending` na mesma transação → `runStockChannelFanout` envia à Nuvemshop (por variação) e aos anúncios pendentes (quantidade absoluta; marca limpa antes do envio e restaurada se falhar). [CÓDIGO `stockFanout.service.ts`]
- Vendas simultâneas: serializadas por lock de linha no Postgres; webhook Nuvemshop usa `UPDATE … WHERE processing_lock=false` como claim atômico.

**Riscos**
| # | Risco | Evidência | Rótulo |
|---|---|---|---|
| F1 | Venda duplicada no webhook Nuvemshop se houver falha entre `rpc_create_sale` e o `UPDATE stock_processed/sale_id` (lock liberado em 5 min) | `webhooks/nuvemshop/order/route.ts` passos 13–16 + `release_stale_pedido_locks` | Indício forte |
| F2 | Overselling cross-canal: ERP não reserva; Nuvemshop/ML continuam vendendo até o fanout empurrar o novo saldo (assíncrono, depende de job agendado) | `stockFanout.service.ts` | Código |
| F3 | Pedido Nuvemshop com item **não mapeado** é ignorado (venda só dos itens mapeados; se nenhum, “imported” sem venda) → estoque do ERP não baixa, pedido fica sem venda | route.ts passos 8–9 | Código |
| F4 | Webhook usa tabela legada `stock` para custo médio, enquanto a fonte de verdade é `stock_balances` | route.ts passo 10; cabeçalho de `20260610` | Código |
| F5 | Pedido cancelado/estoque devolvido depende de `cancelSale` + novo push; falha do push é “best-effort” | route.ts passo 5 | Código |
| F6 | Falha de sincronização: Nuvemshop registra em `nuvemshop_sync_logs`; 404 invalida mapeamento; erro de rede/timeout **não** é repetido (pode ter sido processado) | `nuvemshop.ts` `nuvemshopFetch` | Código |
| F7 | `stock` (legado) permanece “preservada para rollback”; divergência entre `stock` e `stock_balances` possível; existem scripts SQL de reconciliação na raiz (`audit_estoque_*.sql`) | raiz do repositório | Indício |
| F8 | Estado real do saldo (negativos históricos, divergências) | — | **N/V** |

---

## G. Auditoria Nuvemshop

| Capacidade | Estado | Evidência |
|---|---|---|
| Autenticação | OAuth (`connect`/`callback`), token em `integration_secrets`; **fallback legado por env** | `context.service.ts`, `api/integrations/nuvemshop/*` |
| Cliente HTTP | timeout 20 s, retry só em **429** (usa `x-rate-limit-reset`), erro ambíguo em timeout/rede | `lib/integrations/nuvemshop.ts` |
| Publicar produto | Cria produto + variantes + imagens (1ª no POST, resto via `/images`); preço = `price_override ?? base_price`; estoque = soma dos locais ativos; **exige imagens e preço válido** | `publish.service.ts` |
| Atualizar produto publicado | **Inexistente** (nenhuma função de update de preço/nome/imagem) | lista de exports do client |
| Estoque ERP→NS | **Implementado** (por variação, batch, stream, `x-rate-limit`), 404 invalida vínculo | `nuvemshopSyncService.ts`, `stockBatch.ts` |
| Preço ERP→NS | **Só no momento da criação** | idem |
| Pedido NS→ERP | **Implementado** via webhook (`orders/paid`, `cancelled`, `updated`), HMAC-SHA256 com `timingSafeEqual`, staging em `pedidos`, venda via `rpc_create_sale` (`p_sales_channel='nuvemshop'`, `online_priority`), fiscal automático não fatal | `webhooks/nuvemshop/order/route.ts` |
| Webhook de produto | Só `product/deleted` → invalida mapeamento; usa contexto por `store_id` (padrão novo) | `webhooks/nuvemshop/product/route.ts` |
| Mapeamento | `produto_map` (linha por produto + linha por variação, índices únicos parciais); mapeamento de variantes por **pareamento** (`variantPairing.ts`) | `mappings.service.ts`, migration `20260616` |
| Conflito de verdade | ERP prevalece para estoque; para preço/conteúdo **ninguém prevalece** (sem sincronização) | — |
| Importação de produtos NS→ERP | Há `listAllNuvemshopProducts`/`unmapped`; escopo de importação **[N/V]** | `api/integrations/nuvemshop/products/unmapped` |
| Tema/páginas da loja | **Nenhuma integração com tema, scripts ou metafields** encontrada (busca por `theme/script/snippet/metafield` sem resultado) | `grep` em `lib/integrations/nuvemshop.ts`, `services/nuvemshop` |
| Dados adicionais nas páginas | **Inexistente** hoje (a API de scripts/metacampos não é usada) | idem |

**Observações críticas**
- O **webhook de pedido não passa pelo contexto por empresa**: usa `NUVEMSHOP_STORE_ID`/`NUVEMSHOP_ACCESS_TOKEN`/`NUVEMSHOP_SYSTEM_USER_ID` do ambiente e busca o pedido nessa loja independentemente do `store_id` do payload. Inserts em `pedidos` e a consulta de `produto_map` por `external_variant_id` **não filtram empresa**. Funciona para 1 empresa/1 loja; não é multi-tenant. [CÓDIGO]
- `pedidos_itens` é apagado e recriado a cada processamento (`delete` + `insert`). [CÓDIGO]
- Existem scripts destrutivos versionados (`scripts/delete-nuvemshop-products.js`, `nuvemshop-delete-all-products.mjs`), e `package.json` expõe `delete-nuvemshop-products`. Não foram executados. (A memória do projeto registra que 32 produtos já foram deletados na loja em momento anterior.)
- Estado de operação real (webhooks registrados na loja, `produto_map` populada) **[N/V]** — memória do projeto indica `produto_map` vazia em 2026 e webhook de produto não registrado.

---

## H. Auditoria Mercado Livre e Shopee

### Mercado Livre — **implementação ampla em código; operação real não comprovada**
| Capacidade | Estado | Evidência |
|---|---|---|
| OAuth + PKCE, refresh com lease/fencing, `needs_reauth` | Implementado + testes | `oauth.ts`, `tokens.ts`, `mercadolivre.service.ts` |
| Tokens cifrados na aplicação (`secretCipher`) | Implementado | `lib/security/secretCipher.ts` |
| Vínculo SKU/variação | `channel_listings` (1 vínculo vivo por variação×integração; ofertas múltiplas via migration `0900`) | `202609251000`, `202609260900` |
| Anúncios | Criar/ativar/pausar/sincronizar/reconciliar, modelo “User Products” (item por variação, `family_id`) | `listings.service.ts` (1.385 linhas), `listingPayload.ts` |
| Variações | Modelo UP (cada variação = item próprio); legado com `variation_id` representável | cabeçalho `202609251000` |
| Categorias/atributos/tabela de medidas | Rotas e client para categorias, tipos de anúncio, size charts | `api/integrations/mercadolivre/*`, `sizeCharts.ts` |
| Preço | Preço da oferta (`channel_price`), estimativa de tarifa via API | `api/channels/listings/[id]/price|fee-estimate` |
| Estoque | Quantidade absoluta via fanout (`stock_sync_pending`) | `stockFanout.service.ts` |
| Imagens | Loader de imagens reutilizável (memória do projeto) | `listingPayload.ts` |
| Pedidos | Webhook enfileira (`inbound_events`) → worker relê pedido na API → `rpc_import_channel_order` (transacional, no-op se repetido, needs_attention em falta de estoque), tarifas/frete no financeiro, cancelamento idempotente | `webhooks/mercadolivre/route.ts`, `channelOrders.service.ts`, `202609261100` |
| Segurança do webhook | **Sem assinatura** do ML; mitigado: payload mínimo, `application_id` conferido, conta resolvida no banco, pedido relido pela API | rota + cabeçalho |
| Reconciliação periódica | Job somente leitura (`listingsReconcile`) | `202609271000` |
| Estado real | **Pendentes (por registro do projeto): DevCenter, aplicar migrations 1000→1100/2709/2710, deploy, compra em ambiente TEST**. Trava “somente conta TEST” citada na memória | **[N/V]** |

Classificação: **implementação existente completa em código; integração real = não comprovada**.

### Shopee — **parcial/experimental**
| Capacidade | Estado | Evidência |
|---|---|---|
| OAuth multi-loja (um `shop_id` por integração) | Implementado | `shopee.service.ts`, `202609281000` |
| Categorias, atributos, marcas, logística, requisitos | Implementado (rotas e client) | `api/integrations/shopee/*`, `catalog.ts` |
| Criar anúncio | Implementado (payload, validação, upload de imagens) | `adapter.ts`, `listingPayload.ts` |
| `updateListing`, `updatePrice`, `updateQuantity`, `pause`, `activate`, `findListingsBySellerSku` | **`notImplemented`** | `adapter.ts` linhas 219–224 |
| Importação de pedidos | **Inexistente** | sem módulo equivalente a `channelOrders` para Shopee |
| Reuso | Reaproveita `company_integrations`, `integration_secrets`, `channel_listings`, `ListingError` e a ponte `shopeeChannel.ts` | arquivos citados |

### Outros canais
Não há conector de Amazon/Magalu/etc. `sales.sales_channel` aceita `pos|manual|whatsapp|nuvemshop|wholesale_site|mercadolivre|shopee`.

---

## I. Auditoria do atacado

**O que existe**
| Componente | Descrição | Evidência |
|---|---|---|
| Site público (`/atacado`) | Catálogo→produto→carrinho→WhatsApp; host próprio via rewrite no middleware; sem login, sem checkout online | `app/atacado/*`, `middleware.ts` |
| Quem aparece | `active AND wholesale_enabled` (flag explícita, independente de preço) | `services/wholesale/catalog.ts` |
| Preço | `resolveSalePrice` wholesale (override variação ?? preço do produto; sem fallback ao varejo). Backfill inicial deu **30% de desconto** sobre o varejo | `resolveSalePrice.ts`, `202609041400` |
| Estoque exposto | DTO público sem custo/NCM/estoque exato; “baixo estoque” ≤ 3 | `catalog.ts` |
| Seleção cor/tamanho | Por **variação** (`variationId`+`quantity`); `cartValidation` valida preço/disponibilidade | `cartValidation.ts` |
| Pedido | `rpc_create_wholesale_order` (service_role): código `AT-######`, contador atômico, idempotência `(company_id, idempotency_key)`, snapshot de itens, pedido mínimo, HMAC do IP, contato opcional (migration `202610131000`) | `20260921_wholesale_orders.sql` |
| Status | `pending | finalized | cancelled` alterável pelo staff | `api/pedidos-atacado/[id]`, `orderStatus.ts` |
| Admin | Banners, textos, avisos, capas de categoria, **grupos de cores**, ordem | `configuracoes/atacado`, `colorGroups.ts` |
| Venda de atacado interna | PDV com `sale_type='wholesale'`, `sales_channel` próprio; fiscal tratado por `fiscalProfile`/políticas | `vendas/nova`, `api/vendas/route.ts` |
| Recomendação, Meta Pixel, IP confiável | Implementado | `recommendations.ts`, `metaPixel.ts`, `clientIp.ts` |

**O que não existe / está desconectado**
- **Pedido de atacado ≠ venda**: não baixa nem reserva estoque; `wholesale_orders.sale_id` “nunca preenchido aqui” e **nenhum código o preenche** (grep em `ordersAdmin.ts`/`orders.ts` só lê a coluna). A venda real é lançada à mão no PDV. [CÓDIGO]
- **Sem cadastro/classificação de cliente de atacado**: busca por `lojista|customer_type|tipo_cliente|price_tier|price_list` não retornou nada de negócio (só `fiscal/paymentRules.ts`). Não há tabela de preços por cliente, faixa por quantidade, nem política de desconto estruturada.
- **Sem faturamento/recebimento específico de atacado** (contas a receber, parcelas): usa `sale_payments`/`finance_entries` gerais. **[INDÍCIO]** — não foi examinado se há prazo/boleto.
- **Sem conta de lojista externo** (login, histórico, preços próprios): o site é público e anônimo; contato do comprador opcional.
- **Cancelamento/devolução** de atacado seguem o fluxo geral de vendas (`cancel`, `devolucao`, `troca`); o pedido de atacado em si só muda de status.
- **Relatórios comerciais**: analytics tem “modalidade” (varejo/atacado) por índices/migration `202609031200`; relatório dedicado de atacado **[N/V]**.
- **Duplicação**: `wholesale_checkout_idempotency` (tabela antiga, obsoleta); preço de atacado vive em `products.wholesale_price` (campo) e **não** em tabela de preços.

**Reaproveitável** (sem reconstruir): `products.wholesale_price/_override` + `resolveSalePrice`; `wholesale_enabled`; `product_color_groups`; `sellability`/`cartValidation`; `rpc_create_wholesale_order` (contador, idempotência, snapshot); `sale_type`/`sales_channel`; `rpc_create_sale` com `p_sale_type`.

---

## J. Fluxos de dados

1. **Cadastro → publicação Nuvemshop.** PDV/cadastro/importação (`api/produtos`, `rpc_import_products_batch`) grava `products`, `product_variations`, atributos, identidade de SKU. Publicar: `api/integrations/nuvemshop/product|products/sync|bulk` → `publish.service` lê produto/variações/estoque/imagens, `POST /products`, grava `produto_map`, `nuvemshop_sync_logs`. **Completo para criar; sem atualização posterior.** Exige imagem e preço válido; `photo_url` pode estar nulo (memória do projeto).
2. **Alteração de preço → canal.** ERP: edita `products/product_variations`. **Nuvemshop: nenhum push** (fluxo **inexistente**). **ML:** `PATCH price` → `channel_listings.channel_price` → API ML. **Shopee: não implementado.**
3. **Entrada de mercadoria → estoque.** `api/estoque/entrada` → RPC de entrada → `stock_lots`, `stock_balances`, `stock_movements`, `stock_availability_changes` → job de fanout → Nuvemshop e anúncios ML (`stock_sync_pending`).
4. **Venda Nuvemshop → ERP.** Webhook → HMAC → busca pedido (env) → `pedidos`/`pedidos_itens` → lock → mapeamento por `produto_map` → cliente (email/CPF) → `rpc_create_sale` (baixa estoque online_priority, `sales`, `sale_items`, `sale_payments`, outbox) → push de estoque → fiscal (política `website`) → marca `pedidos`. Tabelas alteradas: `pedidos`, `pedidos_itens`, `customers`, `sales`, `sale_items`, `sale_payments`, `stock_balances`, `stock_movements`, `integration_outbox`, `fiscal_documents`, `nuvemshop_sync_logs`.
5. **Venda de atacado → estoque e financeiro.** **Via site:** gera só `wholesale_orders`/`wholesale_order_items` (nenhum efeito em estoque/financeiro). **Via PDV:** `rpc_create_sale(p_sale_type='wholesale')` → mesmo núcleo de venda (estoque, pagamento, finance_entries, fiscal conforme política). **Elo site→PDV é manual.**
6. **Publicação e venda no ML.** `api/channels/listings` (draft) → `begin/complete publish` (lease) → API ML; venda: notificação → `inbound_events` → `processMercadoLivreOrder` → `rpc_import_channel_order` → `sales`/`sale_items`/estoque/`finance_entries` (tarifa/frete) → `channel_orders`. **Código completo; operação real não comprovada.**
7. **Kits.** Cadastro de composição (`api/produtos/kits`, RPCs `202609231300`) → venda do SKU do kit baixa componentes e grava `sale_item_components`; cancelamento/devolução/troca restauram (migration `202609231200`). Publicação de kit em canal usa a mesma `channel_listings`. **Migrations de kits: aplicação [N/V].**
8. **Cancelamentos/devoluções/correções.** `api/vendas/[id]/cancelar|devolucao|troca|editar` → RPCs (`rpc_cancel_sale`, `rpc_return_sale`, `rpc_process_exchange`, com guardas) → estoque/caixa/cashback/financeiro; ML: `rpc_cancel_channel_order` idempotente; Nuvemshop: `cancelSale` + re-push. **Wholesale site: apenas muda status do pedido-intenção.**

---

## K. Riscos e dívidas técnicas

### Crítica
| # | Item | Evidência | Rótulo |
|---|---|---|---|
| K1 | **Schema base e funções ativas fora de versionamento** (tabelas centrais, numeração de venda, trigger de cashback, `rpc_create_sale` com 2 assinaturas). Impossível reconstruir o banco ou garantir qual corpo está ativo | `docs/database-source-of-truth-plan.md` | Código/doc |
| K2 | **Webhook de pedido Nuvemshop single-tenant e sem idempotência na venda** (ver F1). Risco de venda duplicada em falha parcial | `webhooks/nuvemshop/order/route.ts` | Código (cenário não reproduzido) |

### Alta
| # | Item | Evidência |
|---|---|---|
| K3 | `npm audit` prod: 13 vulnerabilidades (1 crítica, 11 altas) incl. `axios`, `sharp`; `xlsx@0.18.5` (conhecido sem correção no npm) usado em importação de planilhas | `package.json`, saída `npm audit` |
| K4 | **Não existe CI** (sem workflows); qualidade depende de execução manual de testes/lint/typecheck | `git ls-files` sem `.github` |
| K5 | Isolamento multi-tenant depende do código (service_role em quase tudo); policies RLS antigas `authenticated_full_access`/`USING(true)` foram corrigidas por migration `20260820` (aplicação **[N/V]**) | `20260820_fix_rls_open_policies_tenant_isolation.sql` |
| K6 | Nuvemshop sem sincronização de preço/conteúdo/imagem após criação | G |
| K7 | Atacado sem elo pedido→venda, sem cliente/tabela de preço, sem reserva | I |
| K8 | Shopee: estoque/preço/pedidos não implementados — não usar em produção | H |

### Média
| # | Item | Evidência |
|---|---|---|
| K9 | Rotas de automação n8n (`/api/automations/post-sale/*`, `crm/*`) comparam segredo com `===` (vs. utilitário novo `requireAutomationSecret` com `timingSafeEqual`, ainda não adotado) | cabeçalho de `requireAutomationSecret.ts` |
| K10 | `/api/webhooks/mercadolivre` sem assinatura (limitação do ML, mitigada) | rota |
| K11 | Migrations com nomes mistos; muitas redefinições de `rpc_create_sale` (15) → risco de aplicar fora de ordem | `ls supabase/migrations` |
| K12 | Dois modelos de pedido de canal (`pedidos` × `channel_orders`) | B |
| K13 | `products.sku` não único + `product_variations.sku_variation` unicidade não confirmada | `202607302600` |
| K14 | Logs são `console.*` + tabelas de sync/audit; sem agregação/alerta centralizado visível | CÓDIGO |
| K15 | Scripts destrutivos versionados (apagar produtos Nuvemshop) acessíveis por `npm run` | `package.json`, `scripts/` |
| K16 | Dependência de agendador externo não documentado para jobs de canal | B |

### Baixa
| # | Item |
|---|---|
| K17 | `wholesale_checkout_idempotency` obsoleta; `DATABASE_SCHEMA.sql` e `ARCHITECTURE.md` descrevem arquitetura antiga (“Supabase hosted”) |
| K18 | Rota `/api/debug` desabilitada, mas ainda presente (e `/api/debug/intelligence-views`) |
| K19 | Muitos `(admin as any)` — tipagem do banco fraca (`database.types.ts` gerado, mas código usa `any`) |

### O que está bem (segurança)
- HMAC com `timingSafeEqual` (Nuvemshop, Chatwoot); `NUVEMSHOP_SKIP_WEBHOOK_HMAC` só vale fora de produção.
- Tokens de integração cifrados; RPCs com `REVOKE … FROM PUBLIC, anon, authenticated` e `GRANT … TO service_role` nas tabelas/RPCs de atacado, kits e canais.
- `.env` não versionado (apenas `.env.example`); nenhum segredo foi observado nos arquivos lidos (não houve varredura exaustiva de histórico git).
- Rotas marcadas pelo meu `grep` como “sem requireRole” **usam helpers próprios** (`requireChannelUser`, `requireIntegrationAdmin`, `requireNuvemshopRouteContext('gerente')`) ou são públicas deliberadas (`/api/wholesale/*`, `/api/shipping/cep|calculate`, webhooks, callbacks OAuth). Verifiquei por amostragem, **não todas as 184**; `api/variacoes/route.ts` e `api/shipping/calculate` são acessíveis por prefixo público/sessão — confirmar se `variacoes` exige sessão (o middleware exige, pois não está em `PUBLIC_PATHS`).

---

## L. Viabilidade de evolução (hipóteses — nenhuma é decisão aprovada)

| Hipótese | Reaproveita | Dependências / limitações |
|---|---|---|
| **Famílias de produtos** | `product_color_groups` + `color_group_id` (vínculo explícito, mesma empresa por FK composta); `product_models`; `category_*` | Hoje é de “cor” e voltado ao atacado; `ON DELETE SET NULL (col)` exige PG ≥ 15; não define atributos comuns da família nem herança de preço/descrição; produtos com SKU-base repetido (até 44) |
| **Agrupamento automático e manual** | Manual: já existe. Automático: `suggestColorGroups` (por nome-base) apenas sugere | Nomes carregam cor; categorias divergem; casamento por nome mistura peças — confirmação humana |
| **Relação entre cores de produtos independentes** | Idem acima; ML UP usa `family_id` (`external_group_id`) | Mapear grupo → família ML exige regra e título/atributos coerentes |
| **Catálogo mestre no ERP** | `products/variations`, PIM, Media Hub, `channel_listings` | Falta atualização de conteúdo na Nuvemshop; mídia: coexistem `photo_url` e Media Hub; Nuvemshop fora do `channel_listings` |
| **Publicação diferenciada por canal** | `channel_listings.metadata`, `channel_price`, categoria/atributos externos | Nuvemshop precisaria migrar do `produto_map` para o modelo genérico |
| **Preço por canal** | `channel_price` (ML); `wholesale_price` | Nuvemshop sem push de preço; regras (margem mínima, tarifa) hoje só informativas |
| **Anúncios ML com variações** | Modelo UP já implementado (item por variação, `family_id`) | Homologação real pendente; exige agrupar cores em uma família no canal |
| **Catálogo atacadista compartilhado** | Mesmo `products`; `wholesale_enabled` | Precisa decidir se preço de atacado é campo ou tabela; hoje um preço único |
| **Seleção qtd por cor/tamanho no atacado** | Já seleciona por `variationId`+qtd; grupo de cores já agrega cores | UX de grade (matriz cor×tamanho) **[N/V]**; pedido mínimo existe |
| **Estoque centralizado** | `stock_balances` por local + fanout + disponibilidade de kits | Sem reservas; assíncrono; legado `stock` ainda em uso no webhook Nuvemshop |
| **Pedidos e indicadores unificados** | `sales` com `sales_channel`/`sale_type`; `channel_orders` | Nuvemshop usa `pedidos`; atacado-site usa `wholesale_orders`; precisa convergir leitura |

**Evolução sem interromper a operação**: o padrão adotado nas migrations recentes (aditivas, `IF NOT EXISTS`, `NOT VALID`+`VALIDATE`, rollback comentado, tabelas `service_role`-only) é compatível com evolução incremental. O principal bloqueio operacional é a **falta de baseline/versionamento do schema** (K1) e de **CI** (K4).

---

## M. Questões que precisam ser decididas (abertas)

1. **Família ≠ cor?** A família deve cobrir só cores do mesmo modelo, ou também tamanhos/estampas/kits? Ela substitui `product_color_groups` ou o estende?
2. **Fonte oficial do conteúdo** (título, descrição, fotos) por canal: ERP único, ou override por canal (`channel_listings.metadata`)?
3. **Nuvemshop:** migrar para `channel_listings`/`channel_orders` (modelo genérico) ou manter o caminho legado e apenas adicionar atualização de preço/conteúdo?
4. **Multi-loja Nuvemshop:** haverá mais de uma loja/empresa? (hoje o webhook de pedido é single-tenant.)
5. **Reserva de estoque:** necessária para atacado (compromisso antes do faturamento) e para marketplaces? Qual a política de “estoque de segurança” por canal?
6. **Atacado:** pedido do site deve virar venda automática, ou continuar manual? Haverá **cliente lojista cadastrado**, tabelas de preço por cliente/faixa, prazo/boleto, limite de crédito?
7. **Preço de atacado:** campo único (30% de desconto inicial) ou tabela de preços/faixas?
8. **SKU:** manter SKU-mãe não único com ledger ou unificar? Como tratar os grupos históricos (até 44 produtos por SKU-base)?
9. **Exclusão:** manter DELETE físico de produto ou passar a arquivar (preservando histórico/mapeamentos)?
10. **Shopee:** é prioridade real? Se sim, definir escopo mínimo (estoque, preço, pedidos) antes de produção.
11. **Governança do schema:** gerar baseline (`pg_dump --schema-only`) e adotar tabela de controle de migrations/CI — quando e por quem?
12. **Agendador de jobs:** consolidar em `pg_cron` ou manter cron externo? Quem é dono da cadência do fanout de estoque?
13. **Indicadores unificados:** definir modelo único de “pedido” para dashboards.

---

## N. Conclusão

**Suficientemente estruturado (pode servir de base)**
- Estoque multi-local transacional; vendas/RPCs com lock; kits; fanout de estoque.
- Marketplace Hub genérico (`company_integrations`, `integration_secrets`, `channel_listings`, `channel_orders`, `inbound_events`, outbox) e o adaptador ML.
- Vínculo explícito de cores (`product_color_groups`) e catálogo/carrinho de atacado por variação.
- Suíte de testes ampla (2.597 passando).

**Corrigir antes de qualquer expansão**
1. **Baseline do schema** e confirmação de quais migrations foram aplicadas (K1, K11).
2. **Webhook de pedido Nuvemshop**: tenant por `store_id`, idempotência da venda por pedido externo, não depender de `env` (K2/F1).
3. **Dependências vulneráveis** e **CI mínimo** (typecheck + vitest + lint) (K3/K4).
4. **Decidir o destino do estoque legado `stock`** e dos itens não mapeados da Nuvemshop (F3/F4).
5. Confirmar em produção: `produto_map`, webhooks registrados, migrations 2026-09/10 aplicadas, jobs agendados.

**Pode ser adicionado de forma incremental**
- Atualização de preço/conteúdo/imagem Nuvemshop (hoje só criação).
- Conversão pedido de atacado → venda (`sale_id` já existe).
- Famílias de produto e publicação ML com variações (modelo UP já preparado).
- Shopee: estoque/preço/pedidos sobre `channel_listings`/`channel_orders` já existentes.
- Cliente/tabela de preços de atacado (campos aditivos).

**Para validar com dados reais (fora do alcance desta auditoria)**: contagem de produtos/variações, SKUs duplicados, saldos negativos/divergentes entre `stock` e `stock_balances`, `schema_migrations`, policies RLS vigentes, funções/triggers ativos, volume de pedidos Nuvemshop sem mapeamento.
