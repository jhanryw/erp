# Auditoria ERP Santtorini — Marketplace (Mercado Livre)

**Data:** 23/12/2026 · **Escopo:** somente leitura. Nenhum código, migration, dado ou anúncio foi alterado.
Referências técnicas em [MAPA_TECNICO_ERP_MARKETPLACE.md](MAPA_TECNICO_ERP_MARKETPLACE.md). Contexto para nova sessão em [CONTEXTO_IMPLEMENTACAO_MARKETPLACE.md](CONTEXTO_IMPLEMENTACAO_MARKETPLACE.md).

**Rótulos:** **[CÓDIGO]** lido no repositório · **[BANCO 06/11]** resultado de produção registrado em [veredito-tecnico-erp-santtorini.md](veredito-tecnico-erp-santtorini.md) (47 dias atrás, não revalidado) · **[BUSCA]** resumo de busca web, sem leitura da página oficial · **[INFERÊNCIA]** · **[N/V]** não verificável.

## 1. Resumo executivo

1. **A fundação pedida já existe em grande parte.** Kit virtual com composição fixa e baixa atômica nos componentes, anúncios por variação com várias ofertas, OAuth, publicação, importação de pedidos, cancelamento e propagação de estoque estão implementados [CÓDIGO]. Não se deve criar um segundo módulo de kits nem um segundo hub.
2. **Quase nada disso foi usado em operação real.** Em 06/11 havia 0 kits, 4 anúncios ativos de 1 produto e 1 pedido de teste cancelado [BANCO 06/11].
3. **Não existem:** composição dinâmica, regras de cores sortidas, reserva de estoque, alocação de estoque entre ofertas, geração em massa, precificação automática com margem, métricas de visitas e Ads, código de barras/GTIN.
4. **Família comercial** pode ser feita sem mexer em IDs: `products.color_group_id` → `product_color_groups` já existe (13 grupos, 78 de 648 produtos) [BANCO 06/11].
5. **Antes de publicar em escala** é preciso tratar: permissões abertas no banco (incluindo funções de estoque), risco de venda sem estoque, agendamento dos jobs, custo cadastral incompleto e regras do Mercado Livre sobre anúncios parecidos.
6. **O Mercado Livre tem recurso próprio de kit virtual** (`/items/kits`) [BUSCA] que o ERP não usa: hoje um kit seria publicado como anúncio comum com quantidade calculada pelo ERP. É a principal decisão de arquitetura em aberto.

## 2. Arquitetura atual

| Tema | Estado [CÓDIGO] |
|---|---|
| Stack | Next.js 14 (App Router), React 18, TypeScript 5.5, Supabase (Postgres, Auth, Storage), Zod, TanStack Query, sharp, Vitest 4 |
| Organização | `src/app` (páginas e API), `src/services` (negócio), `src/lib` (integrações e utilidades), `supabase/migrations` |
| Acesso a dados | `supabase-js`, quase sempre `service_role` no servidor; escritas críticas por RPC PL/pgSQL transacional |
| Schema | Base consolidada `src/lib/db/migrations/000_schema_completo.sql` + `supabase/migrations`. Produção **não tem histórico de migrations** [BANCO 06/11]. `database.types.ts` está desatualizado |
| Autenticação | Supabase Auth; middleware só autentica, papel é exigido em cada rota (`requireRole`) |
| Multiempresa | `company_id` na maioria das tabelas; o isolamento depende do filtro em cada consulta (service_role ignora RLS) |
| Jobs | Rotas `/api/jobs/*` com `CRON_SECRET`. Só 2 agendamentos versionados em `pg_cron` (resumo diário e pagamentos agendados) |
| Filas | Tabelas: `inbound_events`, `integration_outbox`, `stock_availability_changes`, flag `channel_listings.stock_sync_pending` |
| Deploy | Docker multi-stage (`output: standalone`), EasyPanel (documentado) |
| Testes | 2.776 passaram, 8 pulados (236 arquivos, 1 pulado); `tsc --noEmit` sem erros. Executado na árvore atual, **com alterações não commitadas** |
| Integrações | Mercado Livre, Nuvemshop (legado por variáveis de ambiente), Shopee (OAuth e adapter; publicação bloqueada por flag), Focus NFe, Chatwoot, n8n |

**Árvore não commitada** (conta como "no repositório", não como "em produção"): cancelamento parcial (migrations `202611231000/1100`), widget de família da Nuvemshop e `services/catalog/productFamilies.ts`.

## 3. Diagnóstico por módulo

### 3.1 Cadastro de produtos
- Criação por `rpc_create_product`/importação em lote; kit por `rpc_create_kit_product`. SKU: `products.sku` + `product_variations.sku_variation` (único).
- Cor e tamanho **são estruturados** (`variation_types` → `variation_values` → `product_variation_attributes`). Há também texto livre (`tipo`, `modelo`, `ano`) e taxonomia `product_types`/`product_models`.
- Pai/filho: produto → variações. Em geral **cada cor é um produto** e as variações são tamanhos; `product_color_groups` une as cores.
- **Não há coluna de código de barras/EAN/GTIN** em nenhuma migration.
- Custo: `products.base_cost`, `product_variations.cost_override`; `stock_balances.avg_cost`. Preço: `base_price`, `price_override`, `wholesale_price(_override)`.
- Exclusão: `deleteProductCascade` apaga lotes, saldo legado e variações; `stock_balances` e `stock_movements` caem por cascata. Vendas e composição de kit bloqueiam. A trava de "há estoque" consulta a tabela legada `stock`, congelada: um produto **com saldo em `stock_balances`** e sem venda pode ser excluído, levando saldo e histórico (`produtos.service.ts:73-90`).
- **Agrupar em famílias sem alterar IDs, histórico, custo ou movimentações: sim**, basta preencher `color_group_id`. Limites: um grupo por produto; o grupo não tem atributos (categoria ML, descrição, fotos, tabela de medidas); família ≠ cor quando um produto tiver várias cores.
- Riscos de reestruturar (fundir produtos em um pai): quebra `produto_map`, `channel_listings`, SKUs publicados, relatórios e composições. **Não recomendado.**

### 3.2 Kits — respostas objetivas [CÓDIGO]
| # | Pergunta | Resposta |
|---|---|---|
|1| Físico ou virtual | Virtual (`products.product_kind='kit'`, imutável) |
|2| Componentes | `product_kit_components` (variação do kit → variação física), via RPC |
|3| Quantidade > 1 | Sim, inteiro > 0, sem teto |
|4| Estoque próprio | Não; trigger `trg_block_kit_stock_balances` impede |
|5| Calculado dos componentes | Sim: mínimo de `disponível / quantidade` |
|6| SKU próprio | Sim, por variação |
|7| Preço e custo | Preço próprio; custo = soma dos componentes, gravado na venda |
|8| Venda | Item único do kit em `sale_items`, pela mesma `rpc_create_sale` |
|9| Baixa | Componentes, na mesma transação; snapshot em `sale_item_components` |
|10| Cancelamento/devolução | Revertem pelo snapshot, só kits inteiros. Cancelamento parcial **bloqueia** kit |
|11| Componente em vários kits | Sim |
|12| Variações de kit | Sim (cor/tamanho como atributos do kit) |
|13| Composição dinâmica | Não |
|14| Regras de seleção | Não |
|15| Venda simultânea | Sim: `FOR UPDATE` nos saldos dos componentes, em ordem fixa |
|16| Mercado Livre | Parcial: publica e sincroniza como item comum (quantidade derivada); não usa `/items/kits` |
|17| PDV | Sim |
|18| Financeiro | Receita e CMV entram pelo item do kit. **Nenhum código lê `sale_item_components`** para relatórios |
|19| Incompleto | Sem edição em massa; atacado e publicação Nuvemshop leem `stock_balances` direto, onde o kit não tem saldo (atacado o trataria como indisponível) [INFERÊNCIA] |
|20| Reaproveitável | Tudo do núcleo: tabelas, RPCs, snapshot, disponibilidade derivada, fila de recálculo, telas |

### 3.3 Motor de estoque
**Fonte de verdade:** `stock_balances` (variação × local, `quantity >= 0`), ledger `stock_movements`. `stock` é legado congelado desde 13/06 [BANCO 06/11]. Em 06/11 o saldo batia com o ledger em 99,8%.

| Fluxo | Caminho | Atômico | Observação |
|---|---|---|---|
| Entrada / compra | `rpc_stock_entry`, `rpc_stock_initialize`, importação | Sim | Não há módulo de pedido de compra com recebimento (só sugestão de compra) |
| Ajuste / inventário | `rpc_stock_adjust` | Sim | |
| Transferência | `rpc_transfer_stock`, `..._bulk` | Sim | |
| PDV e venda manual | `rpc_create_sale`, modo `main_store` | Sim | Só o local principal |
| Atacado | pedido não baixa estoque; venda manual depois | — | Sem elo pedido→venda |
| Nuvemshop | webhook → `rpc_create_sale` `online_priority` | Venda sim, fluxo não | Lock em `pedidos.processing_lock` |
| Mercado Livre | `rpc_import_channel_order` → `rpc_create_sale` | Sim | Idempotente |
| Cancelar / devolver / trocar | `rpc_cancel_sale`, `rpc_return_sale`, `rpc_process_exchange` | Sim | |
| Cancelamento parcial | `rpc_partial_cancel_sale` | Sim | Não commitado; recusa kit e canal externo |

- **Reservado/disponível:** não existe reserva. Disponível = saldo físico.
- **Momento da baixa:** criação da venda (no ML, quando o pedido está `paid`).
- **Proteção:** `FOR UPDATE`, `CHECK >= 0`, trigger que só permite escrita via RPC.
- **Eventos:** triggers enfileiram `stock_availability_changes` (incluindo kits dependentes) → `variation_availability` → `stock_sync_pending` → push.

**Cenário 30 unidades (unitário, kit 3, kit 5, kit 10).** Suportado **parcialmente**:
- Venda de um kit 5 baixa 5 unidades na mesma transação e marca os quatro anúncios para recálculo (25 / 8 / 5 / 2). ✔
- Cada anúncio anuncia o **total** possível (30, 10, 6, 3 antes da venda), sem cota: a soma exposta é várias vezes o estoque. Entre a venda e o push, o canal pode vender o que não existe. ✖
- O push depende de job agendado (ou de novo webhook). Venda no PDV não dispara o fan-out de imediato: a Nuvemshop é atualizada pelos serviços de venda; os anúncios ML dependem do job [INFERÊNCIA a partir de `runStockChannelFanout` só ser chamado por job/webhook]. ✖

**Duas vendas concorrentes:** a segunda espera o lock, recalcula e falha com "estoque insuficiente". No ML, o pedido **já está pago no canal** e fica em `needs_attention`/`insufficient_stock` para tratamento manual.

### 3.4 Mercado Livre

| Funcionalidade | Situação | Observação |
|---|---|---|
| OAuth, PKCE, refresh com lease, segredos AES-256-GCM | Implementado; usado em teste | Job de refresh depende de agendador |
| Conta vendedora, tag `user_product_seller` | Implementado | Define modelo UP ou legado |
| Categorias, atributos, condicionais | Implementado | Cache em memória 1 h |
| Tabela de medidas (buscar e criar) | Implementado | Homologação real N/V |
| Validar antes de publicar (`/items/validate`) | Implementado | |
| Publicar (1 item por variação), várias ofertas | Implementado | Só conta de teste, salvo `CHANNEL_LISTINGS_ALLOW_REAL_ACCOUNTS=true` |
| Variações legadas (`variations[]`) | Não usado | Só lê quando há exatamente 1 |
| Clássico / Premium | Implementado (`listing_type_id` + `offer_key`) | Padrão `gold_special` |
| Preço por oferta, tarifa estimada | Implementado | Preço alterado no ML vira preço próprio |
| Estoque (quantidade absoluta) | Implementado | Via `PUT /items`; não usa estoque por User Product/multiorigem |
| Pausar / ativar | Implementado | |
| Encerrar anúncio | Inexistente | |
| Editar título, fotos, atributos, descrição | Parcial | `updateListing` existe no adapter e **não tem chamador** |
| Importar anúncios existentes | Inexistente | Só reconciliação por SKU de anúncios que o ERP tentou criar |
| Pedidos, pagamentos, custos de envio, liberação | Implementado | Teste único |
| Envio | Parcial | Lê status e rastreio; **sem etiqueta nem despacho** |
| Cancelamentos | Implementado | Devolve estoque imediatamente |
| Devoluções, reclamações, reembolso parcial | Inexistente / manual | `partially_refunded` → atenção |
| Webhooks | `orders_v2`, `shipments` | Sem assinatura (o ML não envia); relê na API |
| Filas e retentativas | Entrada: backoff 1-180 min, 6 tentativas. Saída: só flag, sem backoff | |
| Limite de requisições | Trata 429 na fila de entrada; **sem controle de vazão** na publicação | |
| Logs | Estruturados em console, redigidos | Sem tabela de auditoria de chamadas |
| Visitas, impressões, Ads | Inexistente | |

**Identificadores guardados:** item (`external_listing_id`), variation, user_product (`external_product_id`), family (`external_group_id`), `SELLER_SKU`, `catalog_product_id` e `inventory_id` (em `external_ids`). Não há fluxo de publicação em catálogo.

**Compatibilidade com a documentação.** As páginas oficiais responderam 403 ao acesso automatizado; o que segue é [BUSCA] e precisa de conferência manual:
- User Products: um User Product por variação, sem array `variations`, com `family_name`. O payload do ERP segue esse modelo.
- Contas multiorigem exigem estoque por `/user-products/{id}/stock/...` com `x-version`; o ERP não cobre.
- Kits virtuais: exclusivos de User Products; 2 a 6 componentes distintos e até 10 unidades por componente (fontes de integradores); composição imutável; Premium exigiria componentes Premium. Kit de **cor única** (um só componente) pode não se enquadrar no mínimo de 2.
- Anúncios duplicados: a ajuda oficial proíbe anúncios iguais e anúncios separados que diferem só por variação; Clássico + Premium do mesmo item aparece como exceção citada por terceiros.
- **Se a conta tem User Products habilitado: N/V** (não houve consulta à conta).

**Limitações por origem**
| Tema | API | Categoria (moda íntima) | ERP |
|---|---|---|---|
| Unidades por kit | `SALE_FORMAT`/`UNITS_PER_PACK` coerentes [BUSCA] | N/V | Não preenche nenhum dos dois (só sugere BRAND, MODEL, COLOR, SIZE) |
| GTIN | Pode exigir ou aceitar `EMPTY_GTIN_REASON` | N/V | Sem cadastro de GTIN |
| Cor sortida | Valor livre depende do atributo | N/V | Precisa de valor de cor próprio |
| Fotos por variante | Cada item tem as suas | Máximo por categoria | Usa fotos do produto + variação; só JPG/PNG (o upload aceita WEBP, que será recusado) |
| Título | UP gera o título | `max_title_length` | `family_name` truncado em 60 |

### 3.5 Fluxo de pedidos
Webhook → `inbound_events` → worker relê `/orders`, envio, custos e billing → `mapOrderItems` (item_id exato → user_product_id → SELLER_SKU) → `channel_orders`/`items` → `paid`: `rpc_import_channel_order` → venda, baixa, pagamentos, despesas de tarifa e frete → cancelado: `rpc_cancel_channel_order` cancela a venda e estorna despesas.

- Kit é reconhecido pela variação vinculada ao anúncio; a venda gera movimentações por componente. ✔
- Composição enviada: registrada em `sale_item_components`, mas é a composição **cadastrada** no momento, não a separada fisicamente. Não há separação nem substituição.
- Sem reserva entre pedido criado e pagamento aprovado.
- Custo do item: `cost_override ?? base_cost` (kit: soma dos componentes). `avg_cost` não é usado.
- Duplicidade: `UNIQUE (company, integration, external_order_id)`, `UNIQUE (sale_id)`, `FOR UPDATE`.
- Data da venda = data da importação, não do pedido.
- **Carrinho (pack):** cada pedido vira uma venda; o frete do vendedor é lido pelo envio e lançado em cada pedido, podendo duplicar quando dois pedidos compartilham o envio [INFERÊNCIA].

**Nuvemshop (mesmo estoque, afeta o ML)** [CÓDIGO]:
- custo vem da tabela legada congelada `stock.avg_cost` (`webhooks/nuvemshop/order/route.ts:448`);
- com item não mapeado, a venda é criada só com os mapeados, mas o pagamento registra o total do pedido, e o pedido é marcado como processado.

### 3.6 Precificação
| Item | Situação |
|---|---|
| Custo de aquisição / médio | Existe; `avg_cost` não alimenta vendas |
| Custo do kit | Derivado dos componentes |
| Preço varejo / atacado | `resolveSalePrice` |
| Preço por canal | Só ML/Shopee: `channel_listings.channel_price ?? price_override ?? base_price` |
| Tarifa marketplace | Estimativa por `/sites/{site}/listing_prices` (exibida; não entra no preço) |
| Margem de contribuição ML (custo + tarifa + frete + embalagem + imposto) | **Inexistente** |
| Frete, embalagem, imposto por oferta | Inexistentes; `rpc_simulate_taxes` é independente |
| Preço promocional | Inexistente no canal |
| Clássico × Premium com preços distintos | Sim, manual |

Em 180 dias, 26,5% dos itens das vendas antigas e 1,2% das do PDV tinham custo zero [BANCO 06/11]. Precificação automática sobre `base_cost` exige sanear isso antes.

### 3.7 Conteúdo e mídia
Media Hub (`media`, `media_usages`; buckets `media-public`/`media-private`), vínculo com produto e variação, principal + galeria ordenada, limite 5 MB em público. `media_renditions` existe sem gerador localizado. Descrição e título são digitados na publicação; **não há** templates, gerador, SEO ou persistência de conteúdo por família. Fotos de kit: enviadas no próprio produto kit. Reaproveitável: `productPictures.ts`, `validatePictureUrls`, `suggestAttributeValues`, `buildItemBody`.

### 3.8 Performance comercial
Há relatórios de vendas, margem, ABC, RFM, produto por modalidade e DRE; métricas por oferta do canal (unidades, bruto, tarifas) em `aggregateOfferMetrics`. Não há visitas, impressões, conversão, Ads nem histórico temporal de anúncio. Agrupar por tamanho/cor/tipo de anúncio é possível com os dados atuais; por **família** via `color_group_id` (sem tela); por **formato de kit** só derivando da composição; por composição enviada, via `sale_item_components` (nenhum relatório lê).

### 3.9 Telas
| Rota (`src/app/(dashboard)`) | Funções | API/fonte | Limitação |
|---|---|---|---|
| `/produtos`, `/produtos/[id]`, `/editar`, `/novo`, `/importar` | CRUD, mídia, painel de anúncios e composição | `/api/produtos*`, `/api/media*`, `/api/channels/listings` | Publicação produto a produto |
| `/produtos/kits/novo` | Cria kit e composição | `/api/produtos/kits*` | Um kit por vez |
| `/configuracoes/atacado/cores` | Grupos de cores (família) | `/api/configuracoes/atacado/cores` | Sob "atacado" |
| `/estoque/*` (11 telas) | Saldo, entrada, ajuste, inventário, transferência | `/api/estoque/*` | `inteligencia/giro` mistura empresas |
| `/vendas`, `/vendas/nova`, `/vendas/[id]` | PDV, troca, cancelamento | `/api/vendas*` | |
| `/vendas/marketplace` | Pedidos de canal, reprocessar | `/api/channels/orders` | Sem separação/etiqueta |
| `/pedidos-atacado` | Pedidos do site | `/api/pedidos-atacado` | Não vira venda |
| `/configuracoes/mercadolivre` | Conectar, status | `/api/integrations/mercadolivre/*` | |
| `/inteligencia/simulador`, `/calculadora-compras` | Imposto; compras | RPC/serviço | Não calculam preço ML |

## 4. Matriz de aderência

Status: ✅ implementado · 🟡 parcial · ❌ inexistente · ❔ N/V. "Implementado" = código e testes; não significa homologado em produção.

| # | Requisito | St. | Evidência / reaproveitar | Lacuna | Risco / dependência |
|---|---|---|---|---|---|
|1|Famílias de produtos|🟡|`product_color_groups`, `productFamilies.ts`|Sem atributos de família; serviço não commitado|Definir se família = grupo de cor|
|2|Agrupar produtos existentes|✅|`color_group_id`|570 sem grupo|Trabalho de cadastro|
|3|Cor e tamanho estruturados|✅|`product_variation_attributes`|Cobertura N/V|Consulta V5|
|4|Venda unitária|✅|`rpc_create_sale`|—|—|
|5|Kits de várias quantidades|✅|`product_kit_components`|Criação manual|Regras `/items/kits`|
|6|Kit cor única|✅|1 componente × N|—|Mínimo de componentes no kit nativo|
|7|Composição fixa|✅|idem|—|—|
|8|Composição dinâmica|❌|—|Modelo, seleção, snapshot|Decisão: quando escolher|
|9|Diversidade de cores|❌|—|Regras|#8|
|10|Seleção automática|❌|—|Algoritmo|#8, #12|
|11|Priorizar excedente|❌|`purchaseSuggestions` (giro)|Critério|#10|
|12|Reserva|❌|—|Tabela, expiração, efeito no disponível|Mexe em `rpc_create_sale` e disponibilidade|
|13|Estoque compartilhado|✅|disponibilidade derivada|Sem cota por oferta|Oversell|
|14|Concorrência|✅|`FOR UPDATE`, `CHECK`|Só interna|Canal fora do lock|
|15|Recalcular dependentes|✅|`stock_availability_changes`|Depende de job|Agendamento|
|16|Sync automático ML|🟡|`stockFanout.service`|Sem backoff; Shopee fora; cron não versionado|#15|
|17|Variações comerciais|✅|item por variação, várias ofertas|Sem agrupamento entre produtos (kits)|Política de duplicados|
|18|User Products|🟡|`listingPayload`, `family_name`|Estoque por UP, confirmação da conta|[BUSCA]|
|19|Geração em massa|❌|`publishListings` (um produto)|Lote, fila, rascunhos|#23-25, limite de API|
|20|Publicação Clássico|✅|`gold_special`|Só teste|Flag de conta real|
|21|Publicação Premium|✅|`listing_type_id`|Idem|Idem|
|22|Precificação automática|❌|`estimateOfferFee`|Fórmula e parâmetros|Custo saneado|
|23|Biblioteca de fotos|🟡|Media Hub|Sem fotos por família/composição|—|
|24|Títulos e descrições|❌|`title = nome+cor+tamanho`|Templates|—|
|25|Validação pré-publicação|🟡|atributos, imagens, `/items/validate`|Sem margem, estoque mínimo, duplicidade, UNITS_PER_PACK|—|
|26|Importar pedidos|✅|`channelOrders.service`|Homologação real|Jobs|
|27|Identificar variante|✅|`mapOrderItems`|Sem vínculo → manual|—|
|28|Separar kits sortidos|❌|`sale_item_components`|Separação/conferência|#8|
|29|Substituição de componente|❌|—|Fluxo auditável|Snapshot é base da reversão|
|30|Baixa física|✅|`_consume_kit_components`|—|—|
|31|Cancelamento/devolução|🟡|RPCs de cancelar/devolver|Claims ML, parcial de kit/canal|Restock antes do retorno físico|
|32|CMV real|🟡|`sale_items.unit_cost`|Usa custo cadastral; zeros históricos|Sanear custo|
|33|Dashboard de performance|🟡|relatórios, métricas por oferta|Visitas, Ads, família|Coleta nova|
|34|Reconciliação de estoque|🟡|`rpc_reconcile_stock_divergence`, reconcile ML (só leitura)|Sem monitor contínuo; 3 divergências em 06/11|—|
|35|Outros marketplaces|🟡|`ChannelAdapter`, adapter Shopee|Fan-out só ML; check de `sales_channel`|—|

## 5. Riscos

### Críticos
| ID | Risco | Evidência | Antes de publicar |
|---|---|---|---|
|C1|Banco: 46 tabelas sem RLS acessíveis por `anon` e ~16 funções de escrita (inclusive de estoque) executáveis por `anon`|[BANCO 06/11]; nenhuma correção versionada depois ([2027-ERP-SECURITY-STATUS.md](2027-ERP-SECURITY-STATUS.md)). Estado atual N/V|Verificar e corrigir|
|C2|Venda sem estoque: sem reserva e cada oferta anuncia o total|[CÓDIGO]|Definir cota/margem de segurança por canal|
|C3|Jobs de estoque/pedido/refresh sem agendamento versionado; `integration_outbox` tinha 551 eventos nunca consumidos|[CÓDIGO] + [BANCO 06/11]. Cron de produção N/V|Agendar e monitorar|

### Altos
| ID | Risco |
|---|---|
|A1|Kits/cores publicados como anúncios independentes podem ser tratados como duplicados [BUSCA]|
|A2|Custo zero/desatualizado → preço e margem errados|
|A3|Nuvemshop: custo legado e venda parcial com pagamento total|
|A4|`/api/debug/intelligence-views` sem checagem de papel: qualquer usuário logado lê amostras com `service_role`|
|A5|Views/matviews sem filtro de empresa (latente com uma empresa; acesso `anon` N/V)|
|A6|Sem devoluções/claims do ML|
|A8|Exclusão de produto valida estoque na tabela legada e pode apagar produto com saldo e histórico|
|A7|Aplicação de migrations não rastreável em produção; há migrations pendentes e código não commitado|

### Médios
Frete duplicado em pack [INFERÊNCIA] · estoque devolvido no cancelamento mesmo se já despachado · sem controle de vazão da API em lote · conta multiorigem não suportada · anúncios Shopee/atacado fora do fan-out · venda ML no modo `online_priority` consome outros locais enquanto o PDV usa só a loja.

### Baixos
`database.types.ts` desatualizado · `checkPriceChange` lê `stock` legado sem filtro de empresa · `stock` legado divergente · WEBP aceito no upload e recusado no ML · log sem persistência.

## 6. Dependências e ordem sugerida

1. Verificar e fechar permissões (C1).
2. Confirmar migrations aplicadas e agendar jobs (C3, A7).
3. Sanear custo e cadastro (cor, tamanho, grupo) (A2).
4. Conferir na documentação oficial e na conta: User Products, kit virtual nativo, duplicados, atributos da categoria.
5. Decidir: kit nativo ML × item comum; política de cota; momento da escolha de cores no sortido.
6. Família → geração de ofertas/kits → precificação → publicação em lote.
7. Só então composição dinâmica, separação e métricas.

## 7. Limitações da auditoria

- **Banco de produção não consultado.** `.env.local` aponta para localhost (desligado); o MCP do Supabase recusou o login. Fatos de banco são de 06/11. Consultas de revalidação no mapa técnico, §9, **não executadas**.
- **Conta Mercado Livre não consultada.** Nenhuma chamada à API.
- **Documentação oficial do ML não lida diretamente** (HTTP 403).
- Painel da Nuvemshop, EasyPanel e agendadores externos não inspecionados.
- Segurança: não foi revisada cada uma das consultas com `service_role`; sem testes de invasão.
- Módulos fiscal, CRM, caixa e frete vistos apenas como dependências.

## 8. Conclusões

O ERP suporta hoje, no código, kits de composição fixa (inclusive cor única) sobre estoque físico compartilhado e o ciclo ML de um anúncio. Para a operação pretendida faltam escala (famílias completas, geração e publicação em lote, preço), proteção contra venda sem estoque e composição dinâmica. Os três riscos críticos independem das novas funcionalidades e vêm antes delas. Nada foi implementado; aguarda autorização.
