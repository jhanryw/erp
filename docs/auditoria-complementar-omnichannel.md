# Auditoria complementar — validação da arquitetura omnichannel (Santtorini ERP)

**Data:** 2026-11-06 · **Complementa:** `docs/auditoria-erp-santtorini.md` · **Modo:** somente leitura (nenhum código, banco, configuração ou dado alterado; este é o único arquivo criado).

## 0. Escopo, limites e rótulos

- **Nota:** o pedido original chegou truncado; as Partes 4.2 a 9 e a consolidação estão na seção "CONTINUAÇÃO" ao final deste arquivo.
- **Sem acesso ao banco** (nenhuma credencial somente-leitura disponível). Não foi possível ver grupos cadastrados, contagem de produtos nem migrations aplicadas. Tudo é **código + migrations**.
- Rótulos: **[CÓDIGO]** · **[MIGRATION]** (declarada, aplicação não confirmada) · **[TESTE]** (teste automatizado existente; neste complemento **não reexecutei** a suíte — a execução anterior está no relatório 1) · **[HIPÓTESE]** · **[N/V]** não verificável.
- Nenhum segredo foi lido.

---

## PARTE 1 — Grupos de cores existentes

### 1.1 Modelo de dados [MIGRATION `supabase/migrations/202610091300_product_color_groups.sql`]

| Item | Fato |
|---|---|
| Tabela `product_color_groups` | `id BIGSERIAL PK`, `company_id INT NOT NULL → companies`, `name TEXT NOT NULL CHECK(1–120 chars)`, `created_at`, `updated_at` (trigger de touch) |
| Unicidade | `UNIQUE (id, company_id)` — existe só para suportar a FK composta. **Não há unicidade de nome** por empresa |
| Relação com `products` | **N:1 direto**: coluna `products.color_group_id BIGINT NULL`. FK **composta** `(color_group_id, company_id) → product_color_groups(id, company_id)`, `ON DELETE SET NULL (color_group_id)` (exige PG ≥ 15) |
| Índices | `idx_product_color_groups_company (company_id)`; parcial `idx_products_color_group (company_id, color_group_id) WHERE color_group_id IS NOT NULL` |
| Produto em vários grupos? | **Não** — é uma coluna escalar. Ver também `productsAreEligible`, que devolve 409 se o produto já tem grupo |
| Relação com variantes | **Nenhuma.** O grupo é de **produto**, não de variação. As variações de cada cor continuam ligadas ao próprio produto |
| Segurança | RLS ligada; `REVOKE ALL … FROM PUBLIC, anon, authenticated`; só `service_role` |
| Nasce vazio | `color_group_id` nasce NULL; "nenhum produto é vinculado automaticamente" (cabeçalho da migration) |

**Dados reais:** [N/V]. O código tolera ausência da migration (`isMissingSchema` em `colorGroups.ts`; `loadColorFamily` em `catalog.ts` retorna `[]`; a tela `ColorGroupsManager.tsx:160` exibe aviso "migration … não está disponível"). Logo **não se sabe se a migration foi aplicada** nem se há grupos.

### 1.2 Funcionamento atual [CÓDIGO]

| Capacidade | Existe? | Evidência |
|---|---|---|
| Interface de gestão | **Sim** | `app/(dashboard)/configuracoes/atacado/cores/ColorGroupsManager.tsx` |
| API | **Sim** — `GET/POST /api/configuracoes/atacado/cores`, `PATCH/DELETE …/cores/[id]` | `app/api/configuracoes/atacado/cores/**` |
| Criar grupo | Sim: mínimo **2 produtos**, mesma empresa, nenhum já agrupado; rollback do grupo se o vínculo falhar | `createColorGroup` |
| Alterar | Renomear e **substituir** membros (zera e regrava); ≥1 produto | `updateColorGroup` |
| Excluir | Desvincula produtos e apaga o grupo; **nunca apaga produto** | `deleteColorGroup` |
| Agrupamento manual | Sim | idem |
| Sugestão automática | **Sugere, não grava**: produtos sem grupo, de atacado, com exatamente 1 cor e mesmo nome-base (`baseNameWithoutColor` remove a cor do fim do nome, sem acento/caixa). "Low" e "Low Fio" são modelos distintos | `buildSuggestions`, testes em `colorFamily.test.ts` [TESTE existente] |
| Cor de cada produto | Derivada em tempo de leitura: se o produto tem **exatamente uma** cor entre variações ativas (`loadSingleColorByProduct`) | `colorGroups.ts` |
| Ordenação dos membros | **Não há ordem persistida.** Ordena por rótulo de cor (`localeCompare pt-BR`) | `loadColorFamily` |
| Exibição de cores relacionadas | **Só no detalhe do produto do site de atacado** (`detail.family`); respeita ativo + `wholesale_enabled` + vendável | `catalog.ts` `loadColorFamily` |
| Vitrine | Cada cor continua um card próprio (sem card único) | `colorFamily.test.ts` "produtos continuam individuais" |
| Integração com relatórios, PDV, Nuvemshop, ML, Shopee | **Nenhuma.** Grep por `color_group`/`colorGroups` só encontra os 5 arquivos acima (UI, 2 rotas, service, catálogo de atacado) |

**Classificação:** *implementado com testes; sem comprovação operacional; escopo restrito ao atacado.*

### 1.3 Evolução para famílias comerciais

**Estado de partida (confirmado):** o conceito "grupo de produtos independentes, mesma empresa, vínculo explícito, sem mesclar produtos" **já existe**. O que falta para chamá-lo de família comercial: nome-base editável com significado de modelo (hoje `name` é só rótulo), ordem, escopo além de atacado, e consumo por canais.

**Lacunas relevantes à família:**
- Sem ordem persistida; sem flag por canal; sem imagem representativa da família.
- Membros "inativos" permanecem no grupo (não há tratamento — só filtragem na leitura).
- Cor = derivada da variação (não é coluna do produto): produto com 0 ou 2+ cores fica sem cor e some das sugestões.
- Nome do produto carrega a cor ("Calcinha … Preta") — não há campo "nome-base" no produto.
- SKU: o grupo não toca em SKUs. Produtos históricos podem compartilhar SKU-base (até 44; `202607302600`), então **SKU não serve de chave de família**.

#### Alternativa A — Reaproveitar integralmente `product_color_groups` + `products.color_group_id`
- **Mudanças:** nenhuma obrigatória no schema; consumir o grupo a partir dos canais (Nuvemshop, ML, Shopee). Eventualmente lógica de leitura "cores do grupo" extraída do `catalog.ts` para um serviço comum.
- **Prós:** zero migration; já tem UI, API, testes e isolamento por empresa (FK composta); alinhado à regra "um produto, um grupo".
- **Contras:** nome "color_group" amarra o conceito a cor (família com só tamanho/estampa não cabe); sem ordem, sem nome-base separado, sem metadados por canal; 2+ produtos obrigatórios (família de 1 produto não existe); gestão fica em "Configurações › Atacado".
- **Adequação:** boa se "família" = "mesmo modelo em cores diferentes", o caso descrito.

#### Alternativa B — Ampliar a estrutura atual de forma aditiva
- **Mudanças possíveis (aditivas, hipótese):** em `product_color_groups`: colunas como `base_name`, `active`; em `products`: `color_sort`/`position_in_group`. Metadados por canal, se necessários, **em `channel_listings.metadata`** ou tabela filha própria — não na família.
- **Prós:** mantém FK composta e UI; resolve ordem e nome-base; compatível com leitura atual (colunas novas nulas).
- **Contras:** migration (pequena, aditiva); precisa decidir se renomear a tabela ou manter o nome histórico.

#### Alternativa C (referência, não recomendada por padrão) — Nova entidade genérica "product_families" com herança de atributos
- Só se for necessário representar famílias por **tamanho/estampa/kit** ou **atributos compartilhados** (descrição, categoria, tabela de medidas) com herança. Duplicaria a tabela existente → exigiria justificativa e migração dos vínculos. Para o tamanho atual da operação, parece excessiva. **[HIPÓTESE]**

**Decisão final não tomada.** Perguntas que a decidem: ver Seção M.

---

## PARTE 2 — Catálogo mestre e publicação multicanal

### 2.1 Estrutura atual [MIGRATION `202609251000`, `202609260900`; CÓDIGO `services/channels/listings.service.ts`]

**`channel_listings`** (grão = 1 variação vendável × 1 integração × 1 oferta):
- Chaves de vínculo interno: `company_id`, `integration_id → company_integrations`, `provider`, `product_id`, `product_variation_id`, `seller_sku` (= `sku_variation`; kit: SKU do kit).
- Identificadores externos: `external_listing_id`, `external_variant_id`, `external_product_id` (ML `user_product_id`), `external_group_id` (ML `family_id`), `external_ids JSONB`, `external_category_id`, `permalink`.
- Estados: `local_status` (`draft|publishing|active|paused|error|closed`) separado de `external_status/external_sub_status`; lease de publicação (`publish_attempt_id`, `publish_lease_until`); `stock_sync_pending` (migration `202609261100`); `last_error`, `last_synced_at`.
- Comercial: `channel_price` (NULL = herda preço do ERP), `last_sent_price`, `synced_quantity`; multi-oferta (`listing_type_id`, `offer_key`; unicidade `(integration, variation, offer_key)` entre vivos).
- Conteúdo específico do canal: `metadata JSONB` (tipo de anúncio, atributos, descrição, `family_name`, modelo UP/legado).
- Integridade: triggers `fn_channel_listings_validate` (integração, produto e variação da mesma empresa; provider coerente); índices únicos para o anúncio externo (por listing e por variante); idempotência por `rpc_begin/complete/fail_channel_listing_publish`; reconciliação por `seller_sku` (`202609271000`).
- **Estoque nunca pertence ao anúncio**; preço e status pertencem (cabeçalho de `202609260900`).

**Contas/canais:** `company_integrations` (provider + `external_account_id`, índice único global provider+conta); Shopee multi-loja (uma integração por `shop_id`); ML uma conexão por empresa.

**Produtos em apenas alguns canais:** natural — a ausência de linha em `channel_listings` = não publicado. Para a Nuvemshop, a ausência de linha em `produto_map` (estado `not_published|published|inconsistent` em `mappings.service.ts`).

**Nuvemshop fora do modelo genérico:** usa `produto_map` (produto + variação, sem `company_id` nem loja) e `pedidos`/`pedidos_itens`. [CÓDIGO]

### 2.2 Representações diferentes por canal

| Canal | Representação desejada | O que a estrutura atual suporta | Lacuna |
|---|---|---|---|
| **Nuvemshop** | Cada cor = produto; página mostra outras cores com link | Publicação cria 1 produto Nuvemshop por produto ERP (cada cor já seria um produto remoto). `produto_map` guarda `external_id` do produto remoto | **Não há nenhum mecanismo para exibir "outras cores" na loja**: sem integração de tema, scripts, metacampos ou descrição enriquecida (grep em `lib/integrations/nuvemshop.ts` e `services/nuvemshop`). Também não há `PUT` de produto para atualizar descrição/links depois de publicado |
| **Mercado Livre** | Opcional: 1 anúncio com variações cor×tamanho; ou publicar cores separadas | Modelo "User Products" já implementado: **cada variação = um item**; ML agrupa por `family_id`/`family_name`; `listings.service.ts` aceita `familyName` (padrão = nome do produto). O legado (item com N variações) é representável por `external_variant_id` | Hoje `familyName` e a variação pertencem a **um produto ERP**. Para juntar cores de **produtos diferentes** numa mesma família ML, bastaria publicar variações de produtos distintos com o **mesmo `family_name`** — **não verificado** que o ML aceite isso para cada categoria; depende das regras da categoria [HIPÓTESE]. Também não há UI/serviço que dê o mesmo `family_name` a todos os produtos de um grupo |
| **Shopee** | Famílias/modelos/variações | Adaptador cria anúncio (item) com payload próprio; `channel_listings` reaproveitável | Update de preço/estoque/pausa/pedidos **não implementados**; modelo "item com variações/tier_variation" **não investigado no código** — não há evidência de suporte a variações; tratar como [N/V] |
| **Atacado** | Família como modelo único, quantidades por cor e tamanho | Cores relacionadas já aparecem no detalhe; carrinho por `variationId`+qty; grupo já existe | UI de grade cor×tamanho **[N/V]** (não examinada); card único na vitrine **não existe de propósito** (teste confirma) |

### 2.3 Perguntas obrigatórias

1. **A estrutura suporta essas diferenças?** *Em grande parte sim no lado ML/atacado (UP + grupo); parcialmente na Nuvemshop (sem atualização nem navegação entre cores); Shopee só criação.* 
2. **É necessária camada de mapeamento?** Já existe duas: `channel_listings` (ML/Shopee) e `produto_map` (Nuvemshop). O que **não existe** é uma ligação **família → publicação**. Opção mínima: nenhuma tabela nova — resolver a família em tempo de execução por `products.color_group_id` e gravar o resultado (ex.: `family_name`, `external_group_id`) em `channel_listings`/`metadata`. **[HIPÓTESE]**
3. **Dados do produto interno vs. publicação:** *produto/variação (ERP):* nome, SKU, atributos, custo, preço base/atacado, imagens, dimensões, fiscal, estoque, grupo. *publicação (`channel_listings`/`produto_map`):* id externo, status externo, categoria/atributos do canal, tipo de anúncio, preço próprio (`channel_price`), título/descrição específicos, último erro/sync. A separação **já está desenhada** em `channel_listings` e comentada na migration.
4. **Evitar duplicação:** índices únicos por integração (variação×oferta vivo; anúncio externo); `uq_produto_map_*`; lease + reconciliação por `seller_sku` impede republicar às cegas; no ERP, unicidade de nome+tipo+modelo+ano (`20260701`, aplicação [N/V]).
5. **Alterações no catálogo:** ML: `listingsReconcile` e update de preço/quantidade; Nuvemshop: só estoque; conteúdo não propaga. Hoje, mudar nome/imagem/preço no ERP **não** atualiza Nuvemshop nem ML (conteúdo) — [CÓDIGO; ver relatório 1, G]. Preço ML: via `channel_price`.
6. **Preservar relacionamentos quando anúncios externos são recriados:** o vínculo interno (`product_variation_id` + `seller_sku`) é a âncora; `local_status='closed'` libera republicação sem apagar histórico (índice parcial `<> 'closed'`); reconciliação por SKU reencontra o anúncio. Na Nuvemshop, "invalidação" **apaga** as linhas de `produto_map` (histórico só em `nuvemshop_sync_logs.metadata.removed_rows`). Portanto, para ML a recriação preserva relações; para Nuvemshop a preservação é mais frágil.
7. **Dá para aproveitar as integrações atuais sem reescrevê-las?** **Sim, em termos de arquitetura** — o ML e o Hub genérico podem ser mantidos; a Nuvemshop pode ganhar funções novas (PUT de produto/preço) sem mexer em `rpc_create_sale`. O que **exige alteração** é: (a) o webhook de pedido Nuvemshop (single-tenant/idempotência — risco K2 do relatório 1); (b) o tratamento de "família" nos adaptadores.

### Diagrama do modelo proposto — **HIPÓTESE ARQUITETURAL (não aprovada)**

```
                 ┌─────────────────────────────┐
                 │ ERP: catálogo mestre         │  (já existe)
                 │ products ─┬─ product_variations (SKU, atributos, preço, estoque)
                 │           └─ color_group_id ──► product_color_groups  ◄── "família" (Alt. A) 
                 │               (ou colunas aditivas: base_name, ordem — Alt. B)
                 └──────┬──────────────────────┘
                        │ resolve família em tempo de publicação (sem tabela nova)
        ┌───────────────┼──────────────────────────────────────────────┐
        ▼               ▼                          ▼                    ▼
   Nuvemshop        Mercado Livre                Shopee              Atacado
 1 produto/cor     Opção 1: cada variação        (a definir; só     modelo único
 produto_map       = item, mesmo family_name     criação hoje)      c/ grade cor×tamanho
 (links entre      Opção 2: cada cor separada    channel_listings   (catálogo já lê o grupo)
 cores = lacuna)   channel_listings              
                   (external_group_id = family_id)
        └──────────── publicação por canal = channel_listings / produto_map ────────────┘
        estoque único em stock_balances → fanout → canais (já existe)
```
Legenda: caixas existentes = confirmadas; "família resolvida em publicação", "links entre cores" e "grade cor×tamanho" = **hipóteses/lacunas**.

---

## PARTE 3 — Atacado em profundidade

### 3.1 Fluxo completo [CÓDIGO + MIGRATION]

| # | Pergunta | Resposta | Evidência |
|---|---|---|---|
| 1 | Criação do pedido | Visitante monta carrinho → `POST /api/wholesale/orders` → `services/wholesale/orders.ts` valida (`cartValidation`) → `rpc_create_wholesale_order` (1 transação: idempotência por `(company_id, idempotency_key)` com advisory lock, limites anti-spam por IP/telefone/empresa/hora, contador `AT-######`, pedido + itens) | `20260921_wholesale_orders.sql` |
| 2 | Seleção de produtos | Por **variação** (`variation_id`, `product_id`); só produtos `active AND wholesale_enabled` e vendáveis | `catalog.ts`, `sellability.ts` |
| 3 | Quantidades | `wholesale_order_items.quantity` por variação; totais recalculados no banco a partir dos itens | RPC |
| 4 | Preço/desconto | Preço = `resolveSalePrice` (wholesale; sem fallback ao varejo). **Desconto não existe como mecanismo**: o "30%" foi um backfill único de `wholesale_price` (`202609041400`). Sem desconto por volume, cliente ou cupom | `resolveSalePrice.ts` |
| 5 | Mudança de status | `pending → finalized/cancelled` manual pela equipe (`PATCH /api/pedidos-atacado/[id]`, `requireRole('usuario')`, `auditLog`). Status é rótulo — **não dispara nada** | `ordersAdmin.ts`, rota |
| 6 | Pagamento | **Não registrado** no pedido (sem campos de pagamento/condição) | schema da tabela |
| 7 | Faturamento | **Não existe** a partir do pedido. A venda é lançada separadamente no PDV (`sale_type='wholesale'`) | `vendas/nova`, `api/vendas` |
| 8 | Baixa/reserva de estoque | **Nenhuma** (cabeçalho: "não baixa nem reserva estoque") | migration |
| 9 | Vínculo com `pedidos`/vendas | `wholesale_orders.sale_id INT → sales(id)` existe; **nenhum código escreve nela**. Não há ligação com `pedidos` (tabela da Nuvemshop) | grep em `services/wholesale` |
| 10 | Cancelamento/devolução | Pedido: só status. Venda real: fluxo geral (`cancelar`, `devolucao`, `troca`) — **sem relação com o pedido** | — |

Observação de segurança: pedido público tem contato **opcional** (migration `202610131000`), anti-spam com HMAC de IP, tabelas só `service_role`.

### 3.2 Inventário e classificação

| Funcionalidade | Classificação |
|---|---|
| Catálogo público por variação (`wholesale_enabled`, preço de atacado, vendabilidade) | **Implementada, sem comprovação operacional** (deploy/migrations [N/V]) |
| Carrinho/validação e `rpc_create_wholesale_order` | **Implementada, sem comprovação operacional**; testes unitários existem |
| Lista/status dos pedidos no ERP (`/pedidos-atacado`) | **Operacional no ERP, mas desconectada** das vendas |
| Venda de atacado no PDV (`sale_type='wholesale'`) | **Operacional e integrada** (estoque/pagamento/financeiro/fiscal) **[código; uso real N/V]** |
| Elo pedido → venda (`sale_id`) | **Desconectada** (coluna sem escritor) |
| Reserva de estoque | **Inexistente** |
| Cadastro/classificação/aprovação de lojista | **Inexistente** (nenhuma tabela/campo de tipo de cliente) |
| Tabela de preços por cliente/faixa; desconto por volume | **Inexistente** (preço único `wholesale_price`) |
| Pedido mínimo | **Implementada** (`wholesale_site_settings`, `below_minimum`) |
| Condições de pagamento / crédito | **Inexistente** no atacado |
| Histórico comercial por cliente | **Inexistente** para atacado (pedido do site não tem `customer_id`) |
| Integração financeira a partir do pedido | **Inexistente** |
| Pedido criado pela equipe (interno) | **Parcial**: via PDV como venda; não como "pedido" |
| Relatório de atacado | **Parcial**: `relatorios/varejo-atacado` e `sales.sale_type/sales_channel` (para vendas, não para pedidos) |
| Admin do site (banners, textos, avisos, capas, cores) | **Implementada** |
| Grupos de cores | **Implementada, sem comprovação** (ver Parte 1) |

### 3.3 Integração com o catálogo central

O atacado **já usa** o mesmo catálogo (`products`, `product_variations`, `stock_balances`, `media_usages`) — o comentário de `catalog.ts` afirma "NENHUMA tabela de catálogo nova". Faltam apenas os elos transacionais (pedido→venda, reserva) e o cadastro de comprador.

**Mínimo para uma operação básica bem integrada [HIPÓTESE, não decisão]:** (i) converter pedido → venda wholesale (preenchendo `sale_id`) pelo próprio núcleo `rpc_create_sale`; (ii) um cadastro mínimo de comprador reaproveitando `customers`; (iii) decidir se há reserva. Itens como tabela de preços, volume, crédito e aprovação **podem esperar** conforme o volume real (não há dado para dimensionar).

### 3.4 Modelos de operação

| Critério | A. Atacado dentro da Nuvemshop | B. Portal próprio | C. Híbrido (portal + montagem interna) |
|---|---|---|---|
| Reaproveitamento de código | Baixo para o portal existente (`app/atacado`, `services/wholesale`); alto para conectores Nuvemshop | **Alto** — já existe o portal e o catálogo | **Alto** — soma portal atual + `vendas/nova` (wholesale) |
| Complexidade | Depende de recursos da Nuvemshop que **não foram verificados** (grupos/preços por cliente) [N/V] | Média | Média; o elo pedido→venda é o ponto central |
| Autenticação | Da Nuvemshop (contas de cliente) [N/V] | Hoje inexistente (público); exigiria login de comprador | Staff já autentica; comprador opcional |
| Preços | Depende de recurso da plataforma [N/V]; hoje não há push de preço à Nuvemshop | `wholesale_price` já resolvido | idem B |
| Estoque | Mesmo estoque, mas reservas/pedidos entram pelo webhook legado | Direto de `stock_balances`; sem reserva | idem B |
| Pedidos | Entram como pedido Nuvemshop (`pedidos`/webhook) | `wholesale_orders` | `wholesale_orders` + vendas |
| Integração financeira | Via fluxo Nuvemshop existente | Precisa criar o elo | Elo pedido→venda cobre |
| Segurança | Herdada da plataforma | Responsabilidade própria (anti-spam já existe; login a definir) | Própria |
| Manutenção | Dependente de API/planos da Nuvemshop | Própria | Própria |
| Dependência da Nuvemshop | Alta | Nenhuma | Nenhuma |
| Escalabilidade | Limitada pelo plano/loja [N/V] | Controlada por nós | Controlada por nós |

Nada decide automaticamente. Observação: **a opção B/C já está meio construída**; A exigiria validar recursos da Nuvemshop que este levantamento **não verificou**.

---

## PARTE 4.1 — Estoque central e consistência

### Fonte oficial [MIGRATION `20260610_multi_estoque.sql`]
- **Saldo oficial: `stock_balances`** (variação × local). Cabeçalho: "FONTE DE VERDADE: stock_balances; LEGADO/BACKUP: stock (preservada intacta para rollback)".
- **`stock_movements`** é o ledger (`20260521_stock_monitor.sql`: "stock_movements é o ledger oficial … correção é inserir movimento de reconciliação, nunca alterar saldo direto").
- **Achado novo:** depois de `20260610`, as RPCs passaram a debitar **`stock_balances`** ("UPDATE stock_balances em vez de UPDATE stock"). Logo a tabela **`stock` ficou congelada** [MIGRATION; grep não encontrou RPCs posteriores escrevendo em `stock`, exceto migrations anteriores a 06/10]. Consequências verificáveis no código:
  - O **webhook de pedido da Nuvemshop lê o custo médio de `stock.avg_cost`** (`route.ts` passo 10) → custo **possivelmente defasado** nas vendas Nuvemshop [CÓDIGO + inferência].
  - **`vw_stock_divergence`** (`20260521`) compara `stock.quantity` (agora congelada) com a soma do ledger → pode mostrar divergência "falsa" e **não há view equivalente para `stock_balances` no repositório** [CÓDIGO da view; ausência de equivalente = indício, busca não exaustiva]. Existem scripts manuais na raiz (`audit_estoque_reconciliacao.sql`, `audit_estoque_correcao.sql`) que sugerem reconciliação manual — conteúdo não analisado.
  - `vw_stock_live` e `vw_data_quality_issues` usam `stock_balances`/legado (`20260612_fix_vw_stock_live_balances.sql` — corrigida para balances).
  - Estado real da divergência [N/V].

### Proteção contra escrita direta
- Trigger exige `app.stock_rpc='1'` para escrever (`20260610`, linhas ~154, 210, 295, 430, 585: as RPCs fazem `set_config('app.stock_rpc','1', true)`). Pode ser contornado por quem executa SQL com `SET app.stock_rpc` (a própria migration `20260517` reconhece) — mitigação por auditoria (`rpc_caller`).
- Kits: `trg_block_kit_stock_balances` impede saldo físico de kit (`202609231000`).

### Reservas
**Não existem reservas de estoque** no ERP. A palavra "reserv" aparece em contextos de lease/idempotência/atacado (documentação), não como mecanismo de saldo (grep sem tabela de reservas). A "reserva" de publicação do canal (`rpc_begin_channel_listing_publish`) é de **publicação**, não de estoque.

### Locks, baixas e estornos
- **Locks:** `FOR UPDATE` em `stock_balances` em ordem determinística de `(product_variation_id, …)` na venda com kits (`202609231100`, cabeçalho linha 20 e `FOR UPDATE` linha 128/195); advisory locks em SKU e em pedido de atacado; `rpc_claim_integration_token_refresh` (lease); `inbound_events` com `SKIP LOCKED`.
- **Baixa:** `rpc_create_sale` (modos `main_store`/`online_priority`); importação de pedido de canal usa o mesmo core.
- **Estorno:** `rpc_cancel_sale`/`rpc_return_sale`/`rpc_process_exchange` (migrations `20260613`, `202609231200` p/ kits, `20260915*`, `20260916`); cancelamento de pedido ML idempotente (`rpc_cancel_channel_order`).
- **Kits:** sem saldo; baixa por componente com snapshot em `sale_item_components` (inclui local de origem); disponibilidade derivada `fn_variation_sellable_quantity`; fila `stock_availability_changes` → `variation_availability`.

### Reconciliação
- Dados: `20260517` (movimentos "initial" de 57 variações divergentes, histórico), `20260626_fix_exchange_stock_balances`, `20260916_reconcile_historical_total_exchanges`.
- Canais: `202609271000_channel_listings_reconcile` (ML, somente leitura periódica).
- Falta, segundo o repositório: um **monitor contínuo `stock_balances` × ledger** [indício].

### Mudança de estoque → canais
`stock_availability_changes` → `rpc_process_stock_availability_changes` → `stock_sync_pending` (mesma transação) → `runStockChannelFanout` (Nuvemshop por variação; ML quantidade absoluta). Depende de **job agendado** em `/api/jobs/stock-availability/run`; o agendador real [N/V].

---

## Seção M (complementar) — Decisões em aberto

1. **Família:** reaproveitar `product_color_groups` como está (A) ou adicionar `base_name`/ordem (B)? Família precisa cobrir mais que cor? Quem mantém os grupos (staff, sugestões)?
2. **Cor do produto:** aceitar a regra "exatamente uma cor por produto" como contrato, ou criar campo explícito?
3. **Nuvemshop:** como mostrar outras cores (tema, descrição com links, outro mecanismo) — **requer verificação de capacidades da Nuvemshop, não feita aqui**; e se haverá `PUT` de conteúdo/preço.
4. **ML:** publicar família como um conjunto (mesmo `family_name`) ou sempre separado? Regras por categoria precisam ser validadas na API real.
5. **Shopee:** modelo de variações e prioridade; hoje só criação.
6. **Atacado:** modelo A, B ou C; pedido→venda automática ou manual; necessidade de cadastro/aprovação de lojista, tabela de preços, volume, crédito, reserva.
7. **Estoque legado:** aposentar `stock` ou mantê-lo? Corrigir fonte do custo médio da venda Nuvemshop e criar monitor `stock_balances` × ledger?
8. **Webhook Nuvemshop de pedido:** migrar para contexto por `store_id`/idempotência (risco do relatório 1) antes de ampliar o uso do canal.
9. **Aplicação real das migrations** (`202610091300`, kits, canais): confirmar no banco.

## Próximos passos de verificação (sem alterar nada)
1. Consulta **somente leitura** ao banco: existência de `product_color_groups`, nº de grupos/membros, `SELECT count(*) FROM wholesale_orders`, divergência `stock_balances` × ledger, `schema_migrations`.
2. Verificar nas documentações oficiais da Nuvemshop/ML/Shopee as capacidades citadas como [N/V] (grupos de clientes, scripts de tema, `family_name` multi-produto, variações Shopee).
3. Reenviar o trecho final do pedido (Parte 4.2 em diante) para completar esta auditoria.

---
---

# CONTINUAÇÃO (Partes 4.2 a 9 e consolidação)

> Acrescentada em 2026-11-06 após reenvio do pedido truncado. As Partes 1–4.1 acima foram preservadas. Mesmas regras: leitura apenas, sem acesso ao banco, nenhuma migration presumida como aplicada. Rótulos: **[CÓDIGO]**, **[MIGRATION]**, **[TESTE]**, **[HIPÓTESE]**, **[N/V]**, e **[WEB]** = documentação oficial consultada hoje (2026-11-06).

## PARTE 4.2 — Vendas por canal

### Quadro comparativo

| Aspecto | Nuvemshop | Mercado Livre | Shopee | Atacado (site) | Atacado (PDV) | Venda manual (ERP) | Kits |
|---|---|---|---|---|---|---|---|
| **Entrada** | Webhook `orders/paid` etc. → busca pedido na API (credenciais do `env`) | Webhook sem assinatura → `inbound_events` → worker relê o pedido | **Não existe importação de pedidos** | Formulário público → `POST /api/wholesale/orders` | `api/vendas` (`sale_type='wholesale'`) | `api/vendas` (varejo) | Mesmo caminho da venda do SKU do kit |
| **Tabela que recebe o pedido** | `pedidos` + `pedidos_itens` (legado, sem `company_id` no insert) | `channel_orders` + `channel_order_items` | — | `wholesale_orders` + `wholesale_order_items` | `sales` direto | `sales` direto | `sales` + `sale_items` + `sale_item_components` |
| **Gera venda interna?** | Sim, se ≥1 item mapeado | Sim (`rpc_import_channel_order`), exceto `awaiting_payment`/`needs_attention` | — | **Não** | Sim | Sim | Sim |
| **RPC** | `rpc_create_sale` (`p_sales_channel='nuvemshop'`, `online_priority`) | `rpc_import_channel_order` → core de `rpc_create_sale` | — | `rpc_create_wholesale_order` | `rpc_create_sale` (`p_sale_type='wholesale'`) | `rpc_create_sale` via `createSale` (`vendas.service.ts:500`) | `rpc_create_sale` (versão com kits) |
| **Quando move estoque** | Na criação da venda (ao pagar) | Na importação (pedido pago) | — | **Nunca** | Na criação da venda | Na criação da venda | Na venda, baixando **componentes** |
| **Tabela de saldo** | `stock_balances` (a RPC); o **custo** vem da tabela legada `stock` | `stock_balances` | — | nenhuma | `stock_balances` (`main_store`) | `stock_balances` (`main_store`) | `stock_balances` dos componentes; kit sem saldo |
| **Custo** | `stock.avg_cost` — tabela **congelada** desde `20260610` [CÓDIGO `route.ts` passo 10] | `COALESCE(cost_override, base_cost)` (`202609261100` l.1350) | — | n/a (sem CMV) | `cost_override ?? base_cost` do cadastro, recalculado no servidor (`resolveAuthoritativeItemCosts`) | idem PDV | Soma dos custos dos componentes (`202609231100` l.112; `unit_cost` do payload ignorado para kit) |
| **Anti-duplicação** | `processing_lock` (claim atômico) + `stock_processed`; **sem chave de idempotência na venda** | Lock do pedido, no-op se já importado, `inbound_events` com coalescência/`SKIP LOCKED` | — | `UNIQUE(company_id, idempotency_key)` + advisory lock | Não encontrei chave de idempotência em `api/vendas` [N/V — não aprofundado] | idem | herda |
| **Falha/retentativa** | Retorna 500 → Nuvemshop reenvia; lock liberado em 5 min (`release_stale_pedido_locks`) | Backoff, dead-letter, `needs_attention` (sem venda parcial) | — | Retorna erro tipado; cliente repete com a mesma chave | Erro da RPC → transação desfeita | idem | idem (tudo-ou-nada na RPC) |
| **Cancelamento/estorno** | `cancelSale` → `rpc_cancel_sale` + novo push de estoque (best-effort) | `rpc_cancel_channel_order` (idempotente; estorna tarifa/frete) | — | Só muda status do pedido | `rpc_cancel_sale`/`rpc_return_sale`/`rpc_process_exchange` | idem | `202609231200` restaura componentes |
| **Financeiro** | Via venda: `sale_payments` (`fee_amount: 0`, `acquirer:'nuvemshop'`) | Venda + lançamento de tarifa/frete (`finance_entries`), DRE com `tarifas_marketplace` | — | **Nenhum** | Via venda | Via venda (+ caixa) | Via venda |

Evidências principais: `src/app/api/webhooks/nuvemshop/order/route.ts`; `supabase/migrations/202609261100_channel_orders_foundation.sql`; `src/services/channels/channelOrders.service.ts`; `20260921_wholesale_orders.sql`; `src/services/vendas.service.ts` (linhas 296–352, 500, 570, 609); `src/lib/integrations/shopee/adapter.ts` (só criação).

### Convergência para uma operação transacional comum [CÓDIGO]
- **Já convergem:** Nuvemshop, ML, PDV (varejo e atacado) e venda manual terminam em **`rpc_create_sale`** (uma única assinatura vigente após `202609261100`, que faz `DROP FUNCTION` das anteriores — mas o banco real [N/V], e o doc de fonte-de-verdade cita um wrapper de 12 parâmetros).
- **Não convergem:** (a) o **custo**, com três fontes (`stock.avg_cost` legado, `cost_override ?? base_cost`, soma de componentes); nenhum usa o custo médio de `stock_balances.avg_cost` nem os lotes; (b) a **tabela de pedido** (`pedidos` × `channel_orders` × `wholesale_orders`); (c) a **idempotência** (lock próprio × RPC com chave × chave de cliente); (d) o **atacado do site**, que não chega a `sales`.
- **Conclusão (hipótese fundamentada):** converter o atacado do site em venda e migrar o webhook Nuvemshop para o padrão `channel_orders` é viável **sem criar novo core**, porque o core transacional já é comum. A divergência a decidir é de **custo** e de **modelo de pedido**, não de baixa de estoque.

## PARTE 4.3 — Cenários de risco

| # | Cenário | Proteção existente | Lacuna | Consequência | Severidade | Evidência | Direção possível (não implementada) |
|---|---|---|---|---|---|---|---|
| R1 | **Duas vendas simultâneas do último item** | `FOR UPDATE` em `stock_balances` em ordem determinística; `CHECK quantity>=0`; `RAISE EXCEPTION` se falta saldo | O 2º pedido de marketplace/Nuvemshop já foi pago externamente: vira `needs_attention` (ML) ou erro 500 repetido (Nuvemshop) | Venda cancelada/atrasada no canal; não há estoque negativo | **Média** | `202609231100` (`FOR UPDATE`, linhas 125–195); `202609261100` (needs_attention) | Estoque de segurança por canal; tratar falta de saldo no webhook Nuvemshop de forma explícita (hoje: 500) |
| R2 | **Webhook recebido duas vezes** | Nuvemshop: claim atômico `processing_lock`; ML: coalescência + no-op | Nuvemshop: duplicidade protegida apenas enquanto o lock/`stock_processed` estiver consistente (ver R3) | Normalmente nenhuma | **Baixa** (ML) / **Média** (Nuvemshop) | `route.ts` passo 7 | Chave de idempotência por `(source, external_id)` na venda |
| R3 | **Interrupção entre criar a venda e confirmar o processamento** | Lock liberado após 5 min só se `stock_processed=false` | **Nuvemshop: a venda já existe, mas `sale_id`/`stock_processed` não foram gravados → reprocessamento cria 2ª venda e 2ª baixa de estoque** (não há vínculo `external_id` → `sales` dentro da RPC) | Venda e baixa duplicadas; financeiro e fiscal duplicados | **Alta** (hipótese forte, não reproduzida) | `route.ts` passos 13→16; `20260521_webhook_idempotency.sql`. No ML a RPC é uma transação única | Gravar o vínculo pedido↔venda na mesma transação da venda (como o ML) ou checar venda existente antes de criar |
| R4 | **Falha na sincronização do estoque externo** | Nuvemshop: retry só em 429; 404 invalida mapeamento; ML: `stock_sync_pending` restaurado se falhar | Timeout/rede na Nuvemshop **não** é repetido (comportamento deliberado); depende de job agendado para reenviar [agendador N/V] | Canal vende estoque desatualizado até o próximo ciclo | **Média** | `nuvemshop.ts` `nuvemshopFetch`; `stockFanout.service.ts` | Reenvio periódico por varredura de divergência; alerta |
| R5 | **Cancelamento depois da baixa** | `rpc_cancel_sale` devolve estoque; ML `rpc_cancel_channel_order` idempotente | Nuvemshop: push de estoque pós-cancelamento é "best-effort"; guarda impede cancelar venda já trocada (`20260915b`) | Estoque externo pode ficar defasado | **Baixa** | `route.ts` passo 5; `20260915b_guard_cancel_return_against_exchanged_sales.sql` | idem R4 |
| R6 | **Pedido de atacado aprovado sem estoque** | Catálogo só mostra vendável; carrinho revalida | O pedido **não reserva** e "finalizar" é só rótulo; a venda no PDV pode falhar por falta de saldo depois | Compromisso comercial sem lastro | **Média** (operacional) | `20260921_wholesale_orders.sql`; `ordersAdmin.ts` | Decidir: reserva, ou converter para venda ao finalizar |
| R7 | **Publicação com saldo desatualizado** | Nuvemshop: leitura de `stock_balances` (locais ativos) abortada se erro; ML: quantidade vem da camada central | Entre a leitura e a criação remota há janela; vendas no intervalo só são corrigidas pelo fanout | Overselling pontual | **Baixa** | `publish.service.ts` (`loadStockByVariation`); `stockFanout.service.ts` | Push de estoque logo após publicar |
| R8 | **Venda de kit com componentes insuficientes** | Lock de todos os componentes; `RAISE EXCEPTION` | Nenhuma relevante no ERP; no canal, kit só é vendável se disponibilidade derivada > 0 | Venda recusada, sem parcial | **Baixa** | `202609231100`; `availability.service.ts` | — |
| R9 | **Custo médio de tabela legada** | Comentário em `20260610` marca `stock` como legado | Webhook Nuvemshop lê `stock.avg_cost`, que não é mais atualizada por RPCs posteriores a 10/06 [inferência a partir de grep]; PDV/ML usam custo cadastral | CMV/margem das vendas Nuvemshop incorretos; DRE distorcido | **Média** (financeira) | `route.ts` passo 10; `20260610_multi_estoque.sql` l.7, 518 | Unificar a fonte de custo; validar no banco se `stock` está de fato congelada |

## PARTE 5 — Nuvemshop (aprofundamento)

### 5.1 Estado atual (resumo, com evidências já levantadas)
1. **Publicação inicial** — `publish.service.ts`: `POST /products` com variantes (+imagens extras via `/images`); aborta sem imagem/preço válido; 1 produto ERP = 1 produto remoto. **Confirmado no código.**
2. **Mapeamento** — `produto_map` (linha de produto + linha por variação; índices únicos parciais `uq_produto_map_*`). Sem `company_id`/loja → isolamento por código (`mappings.service.ts`). Estado `not_published|published|inconsistent`.
3. **Atualização de nome/preço/imagens/atributos** — **inexistente**: o client exporta apenas `create`, `createFull`, `addImage`, `updateVariantStock`, `get`, `getBySku`, `listAll`. Não há `PUT /products` nem `PUT /variants` de preço.
4. **Variantes** — criadas junto com o produto; reconciliação e pareamento (`variantPairing.ts`, `reconcile.service.ts`); variante deletada remotamente invalida só a linha da variante.
5. **Estoque** — implementado (por variação, batch/stream), 404 invalida vínculo, erro de leitura aborta (fail-safe: nunca zera por erro).
6. **Webhook de pedidos** — HMAC `timingSafeEqual`; allowlist de eventos; **credenciais e empresa do `env`**; ignora `store_id` do payload. O webhook de produto (`product/deleted`) já usa o contexto por `store_id` — **dois padrões convivendo**.
7. **Idempotência** — ver R2/R3.
8. **Erros e retentativas** — timeout 20 s; 3 tentativas só para 429; erros ambíguos viram `NuvemshopTransportError`.
9. **Múltiplas lojas** — o contexto novo recusa >1 loja ativa por empresa (409); o webhook de pedido é single-tenant. **Não suporta multi-loja hoje.**
10. **Imagens × variantes** — a imagem vem de `products.photo_url`/mídia (`productPictures.ts`); associação de imagem a variante específica **não verificada** [N/V].

Há uma observação de versão: o client usa `https://api.tiendanube.com/v1/{store}`; a documentação oficial hoje descreve URL **versionada** (menção a "2025-03") [WEB]. Se `v1` ainda é suportada ou foi descontinuada **fica pendente de verificação externa** (pode falhar no futuro de forma silenciosa).

### 5.2 Mostrar "outras cores" na página do produto — alternativas (não implementar)
Fontes [WEB]: [NubeSDK](https://dev.nuvemshop.com.br/en/docs/applications/nube-sdk/overview), [Scripts](https://tiendanube.github.io/api-documentation/resources/script), [Metafields](https://tiendanube.github.io/api-documentation/resources/metafields), [Product Variant](https://tiendanube.github.io/api-documentation/resources/product-variant), [DevHub](https://tiendanube.github.io/devhub-apps/en/). Algumas páginas redirecionam para `nuvemshop.dev`; **confirmar nas páginas vigentes antes de decidir**.

| Alternativa | O que a documentação indica [WEB] | Aderência | Pontos de atenção |
|---|---|---|---|
| **1. Personalização do tema** (Liquid/Twig do tema da loja) | Não consultei a doc de temas em detalhe | Controle total do HTML | Depende do tema usado; alteração manual fora do ERP; **dados do grupo precisam chegar ao tema** (metafield ou chamada externa). Pendente de verificação externa |
| **2. Metafields** (pares chave/valor por produto/variante, via API) | Existem metafields em produto/variante/categoria/pedido/cliente; lista filtrável | Boa para **guardar** "ids das outras cores"/URLs por produto | Metafield **não renderiza sozinho**: precisa de tema ou script para exibir; exige escrita (PUT/POST) hoje inexistente no client do ERP |
| **3. Scripts** (JS injetado na loja) | Carregam JS em páginas de produto/loja/checkout; expõem objeto global `LS`; devem ser independentes do tema; registro pelo Partners Portal | Viável para um widget que consulta a API do ERP | Segurança/CORS (endpoint público do ERP); desempenho; **registro e aprovação** no portal; erro no script quebra a página |
| **4. NubeSDK** | Toolkit oficial para apps em storefront/checkout; roda em Web Worker **sem DOM**; UI em slots predefinidos; eventos/estado tipados | Caminho "oficial" moderno | Relato comunitário: a loja precisa estar **liberada** pela Nuvemshop para receber o runtime e falhas são silenciosas [WEB, fonte comunitária]; slots disponíveis na página de produto **não verificados** |
| **5. Componente alimentado por API do ERP** | — (arquitetura nossa) | O ERP já tem a regra de "outras cores" no atacado (`loadColorFamily`) e API pública do atacado | Precisa de endpoint público somente-leitura (dados já "seguros" no DTO atacadista); autenticação/cache; carrega via script ou SDK (alternativas 3/4) |

Observação [HIPÓTESE]: a combinação mínima seria **fonte = grupo do ERP (alt. 5)** + **entrega = tema, script ou NubeSDK** (decisão pendente). **Metafields** servem para evitar chamada ao ERP em tempo de página. Nada disso foi testado.

## PARTE 6 — Banco e migrations

### 6.1 Achados confirmados no repositório
| Tema | Fato | Evidência |
|---|---|---|
| Tabelas centrais sem criação rastreada | `companies`, `products` (original), `customers`, `pedidos`, `pedidos_itens` | `docs/database-source-of-truth-plan.md` |
| Funções ativas sem migration | `set_sale_number`, `generate_sale_number(date)`, `trigger_generate_cashback` | idem |
| `rpc_create_sale` | Redefinida em ≥15 migrations; `DROP FUNCTION` explícito em 8 delas (`20260522_*`, `20260617`, `20260627_v4`, `20260828`, `202608311201`, `202609261100`); a mais recente no repositório é `202609261100` (adiciona `p_earn_cashback`). O doc de fonte-de-verdade registra um **wrapper de 12 parâmetros ainda instalado** no banco real [anterior à 202609261100 — **estado atual N/V**] | `grep` nas migrations |
| Ordem de execução | Prefixos mistos (`YYYYMMDD_` e `YYYYMMDDHHMM_`); no mesmo dia a ordem lexical pode divergir da cronológica (ex.: `202608101300_*` ordena **antes** de `20260810_*`) | `ls supabase/migrations` |
| `stock` × `stock_balances` | `stock` congelada após `20260610`; `vw_stock_divergence` compara `stock` ao ledger | Parte 4.1 |
| SKU | `products.sku` sem UNIQUE; `sku_variation` unicidade a validar; ledger `product_sku_identities`; unicidade por nome+tipo+modelo+ano (`20260701`, aborta se há duplicados) | `202607302600`, `20260701` |
| Grupos × produtos | FK composta, `ON DELETE SET NULL (color_group_id)` | `202610091300` |
| Produtos × publicações | `channel_listings` (FKs a `products`/`product_variations`, sem `ON DELETE` → apagar produto publicado é bloqueado); `produto_map.produto_id` com histórico de correção de tipo (`20260515_fix_produto_map_produto_id_type`) | migrations |
| Exclusão de produto | `deleteProductCascade` faz DELETE físico — pode colidir com FKs de `channel_listings`/`sale_items` [HIPÓTESE; não testado] | `produtos.service.ts` |
| RLS | `20260820` remove policies abertas em 8 tabelas; atacado/kits/canais são `service_role`-only | migrations |
| Pedidos atacadistas | `wholesale_orders`: `ON DELETE SET NULL` nos itens p/ produto; `sale_id` sem escritor | `20260921` |

### 6.2 Consultas SQL somente leitura (para executar fora desta auditoria)
> Todas são `SELECT`. Nenhuma foi executada. Rodar com um papel de leitura.

```sql
-- A. Controle de migrations aplicado (Supabase CLI)
SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;
-- Se a tabela não existir, listar objetos para comparar manualmente:
SELECT to_regclass('public.product_color_groups') AS color_groups,
       to_regclass('public.channel_listings')      AS channel_listings,
       to_regclass('public.channel_orders')        AS channel_orders,
       to_regclass('public.wholesale_orders')      AS wholesale_orders,
       to_regclass('public.product_kit_components') AS kits,
       to_regclass('public.stock')                 AS stock_legacy,
       to_regclass('public.stock_balances')        AS stock_balances;

-- B. Assinaturas vigentes de rpc_create_sale (e se há mais de uma)
SELECT p.oid::regprocedure AS assinatura, pg_get_function_identity_arguments(p.oid) AS args,
       md5(pg_get_functiondef(p.oid)) AS hash_corpo
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname='public' AND p.proname='rpc_create_sale';
-- Corpo (para leitura): SELECT pg_get_functiondef('public.rpc_create_sale'::regproc);  -- falha se houver sobrecarga

-- C. Funções/triggers sem migration conhecida
SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND proname IN ('set_sale_number','generate_sale_number','trigger_generate_cashback');
SELECT event_object_table, trigger_name, action_statement FROM information_schema.triggers
WHERE trigger_schema='public' AND trigger_name IN ('trg_set_sale_number','trg_generate_cashback','trg_prevent_direct_stock_write');

-- D. stock (legado) vs stock_balances vs ledger
SELECT count(*) AS stock_rows, max(last_updated) AS stock_ultima_atualizacao FROM public.stock;
SELECT count(*) AS balances_rows, max(last_updated) AS balances_ultima_atualizacao FROM public.stock_balances;
SELECT sb.product_variation_id, sb.stock_location_id, sb.quantity AS saldo,
       COALESCE(SUM(sm.quantity),0) AS soma_movimentos
FROM public.stock_balances sb
LEFT JOIN public.stock_movements sm
  ON sm.product_variation_id = sb.product_variation_id
 AND (sm.stock_location_id IS NOT DISTINCT FROM sb.stock_location_id OR sm.stock_location_id IS NULL)
GROUP BY 1,2,3 HAVING sb.quantity <> COALESCE(SUM(sm.quantity),0) LIMIT 100;  -- ajustar nome da coluna de local se diferir
SELECT count(*) FROM public.stock_balances WHERE quantity < 0;

-- E. SKUs
SELECT sku, count(*) AS produtos FROM public.products GROUP BY sku HAVING count(*)>1 ORDER BY 2 DESC LIMIT 50;
SELECT sku_variation, count(*) FROM public.product_variations GROUP BY 1 HAVING count(*)>1;
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid IN ('public.products'::regclass,'public.product_variations'::regclass);
SELECT company_id, lower(trim(name)), tipo, modelo, ano, count(*), array_agg(id)
FROM public.products GROUP BY 1,2,3,4,5 HAVING count(*)>1;

-- F. Grupos de cores
SELECT g.id, g.name, count(p.id) AS produtos,
       count(*) FILTER (WHERE p.active) AS ativos,
       count(*) FILTER (WHERE p.wholesale_enabled) AS atacado
FROM public.product_color_groups g LEFT JOIN public.products p ON p.color_group_id=g.id
GROUP BY 1,2 ORDER BY 3 DESC;
SELECT count(*) FILTER (WHERE color_group_id IS NOT NULL) AS agrupados, count(*) AS total FROM public.products;

-- G. Produtos × publicações
SELECT provider, local_status, count(*) FROM public.channel_listings GROUP BY 1,2 ORDER BY 1,2;
SELECT source, count(*) FILTER (WHERE product_variation_id IS NULL) AS linhas_produto,
       count(*) FILTER (WHERE product_variation_id IS NOT NULL) AS linhas_variacao
FROM public.produto_map GROUP BY 1;
SELECT count(*) FROM public.pedidos_itens WHERE mapped = false;     -- itens sem mapeamento
SELECT processing_lock, stock_processed, count(*) FROM public.pedidos GROUP BY 1,2;
SELECT source, external_id, count(*) FROM public.pedidos GROUP BY 1,2 HAVING count(*)>1;
-- possível duplicidade de venda da Nuvemshop (mesmo número de pedido nas notas):
SELECT notes, count(*) FROM public.sales WHERE sales_channel='nuvemshop' GROUP BY 1 HAVING count(*)>1;

-- H. RLS e permissões
SELECT schemaname, tablename, rowsecurity FROM pg_tables WHERE schemaname='public' ORDER BY rowsecurity, tablename;
SELECT tablename, policyname, roles, cmd, qual, with_check FROM pg_policies
WHERE schemaname='public' AND (qual='true' OR with_check='true');
SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
WHERE table_schema='public' AND grantee IN ('anon','authenticated') AND table_name LIKE ANY (ARRAY['wholesale_%','channel_%','company_integrations','integration_%']);
SELECT p.oid::regprocedure, r.rolname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a ON true
JOIN pg_roles r ON r.oid=a.grantee
WHERE n.nspname='public' AND p.proname LIKE 'rpc_%' AND r.rolname IN ('anon','authenticated','public');

-- I. Atacado
SELECT status, count(*), count(sale_id) AS com_venda FROM public.wholesale_orders GROUP BY 1;
SELECT count(*) AS pedidos, min(created_at), max(created_at) FROM public.wholesale_orders;
SELECT count(*) FILTER (WHERE wholesale_enabled) AS habilitados,
       count(*) FILTER (WHERE wholesale_enabled AND wholesale_price IS NULL) AS sem_preco FROM public.products;

-- J. Kits
SELECT product_kind, count(*) FROM public.products GROUP BY 1;
SELECT count(*) FROM public.stock_balances sb JOIN public.product_variations pv ON pv.id=sb.product_variation_id
JOIN public.products p ON p.id=pv.product_id WHERE p.product_kind='kit';   -- deve ser 0
```

## PARTE 7 — Segurança e confiabilidade (validação)

| # | Achado anterior | Resultado da validação | Classe | Severidade |
|---|---|---|---|---|
| S1 | Duplicação de vendas no webhook Nuvemshop | **Confirmado no código** que a janela existe (venda criada antes de gravar `sale_id`/`stock_processed`; lock zumbi liberado em 5 min; nenhuma checagem de venda pré-existente). Não reproduzido; probabilidade depende de falhas após a RPC (push de estoque/fiscal são não fatais e antes do `UPDATE` final — qualquer exceção ali cai no `catch` e devolve 500) | **Risco operacional real** | Alta |
| S2 | Single-tenant do webhook | **Confirmado** (`env` de loja/token/usuário-sistema; `produto_map` consultado sem empresa; `pedidos` sem `company_id`) | Risco operacional **condicional** (só quando houver 2ª empresa/loja) | Média |
| S3 | Vulnerabilidades em dependências | `npm audit` (prod): 13 (1 crítica, 11 altas, 1 moderada), incluindo `axios`, `sharp`; `xlsx@0.18.5` no importador. Exposição efetiva depende do uso (ex.: SSRF do `axios` requer URL controlada pelo atacante; `sharp`/libvips requer imagem maliciosa — upload de mídia é autenticado) — **exploração real não avaliada** | Melhoria recomendável urgente | Alta (por volume) / Média (exploração) |
| S4 | Ausência de CI | **Confirmado** (sem `.github`/`.gitlab-ci`/`.circleci`) | Melhoria recomendável | Média |
| S5 | Segredo comparado com `===` | **Confirmado** em `automations/post-sale/context` e `automations/crm/inbound-message` (`Authorization === \`Bearer ${secret}\``). Há utilitário seguro `requireAutomationSecret` ainda não adotado | Melhoria recomendável (risco prático baixo) | Baixa |
| S6 | Proteção de autenticação | Middleware exige sessão fora de `PUBLIC_PATHS`; autorização por role nas rotas e helpers dedicados. Exceções públicas deliberadas e comentadas. **Verificado por amostragem, não nas 184 rotas** | Ponto forte; verificação completa pendente | — |
| S7 | Autorização | Banco quase sempre acessado via `service_role`; isolamento de tenant depende do filtro `company_id` no código. RLS é segunda camada e foi reforçada (`20260820`, estado real [N/V]) | Risco **estrutural** | Média |
| S8 | Webhook ML sem assinatura | Mitigado (payload mínimo, `application_id`, conta no banco, pedido relido na API) | Limitação da plataforma | Baixa |
| S9 | Tratamento de erros | ML e Shopee têm erros tipados e logs que removem campos sensíveis (`log.ts` com lista de campos permitidos); Nuvemshop usa `console.*` e `nuvemshop_sync_logs`; sem agregação/alerta central visível | Melhoria | Média |
| S10 | Scripts destrutivos | `delete-nuvemshop-products*` acessíveis por `npm run` | Melhoria (guarda de confirmação) | Média |

**Riscos operacionais reais:** S1, S2 (condicional), R9/custo, R6. **Melhorias recomendáveis:** S3–S5, S8–S10.

## PARTE 8 — Matriz de reaproveitamento

Complexidade: **B** baixa · **M** média · **A** alta (relativa, sem estimativa de prazo).

| Funcionalidade | Já existe | Reaproveitável | Falta | Dependências | Cx | Riscos |
|---|---|---|---|---|---|---|
| Famílias de produtos | `product_color_groups`, `color_group_id`, UI/API/serviço, testes | Tudo | Nome-base, ordem, escopo além do atacado, consumo pelos canais | Decisão A/B/C (Parte 1) | B | Nome "cor" restritivo; migration `202610091300` não confirmada |
| Agrupamento automático/manual | Manual completo; sugestão por nome-base | Ambos | Sugestões fora do atacado; tratar produtos inativos | Cor derivada da variação | B | Nome-base por texto é frágil |
| Seletor de cores na Nuvemshop | Regra "outras cores" no catálogo atacado | `loadColorFamily` e DTO público | Endpoint público + entrega na loja (tema/script/SDK/metafield) | Verificação externa; escrita em produto Nuvemshop | M | Dependência de tema/aprovação de app; desempenho |
| ML com variações cor×tamanho | Modelo User Products, `family_name`, `external_group_id`, multi-oferta | Hub inteiro | Publicar variações de **produtos distintos** sob a mesma família; UI | Regras por categoria (API real); homologação TEST | M | Rejeição por categoria; recriação de anúncios |
| Shopee com variações | OAuth, catálogo, criação | `channel_listings`, ponte `shopeeChannel` | Variações, estoque, preço, pausa, pedidos | Documentação Shopee; conta de teste | A | Muita área `notImplemented` |
| Catálogo de atacado | Completo (publico, preço, estoque, cores) | Todo | Validação em produção; grade cor×tamanho [N/V] | Migrations/deploy | B | Pendências operacionais |
| Pedidos atacadistas cor×tamanho | Pedido por variação com snapshot | RPC e tabelas | UI de grade (a verificar) | Catálogo | B/M | — |
| Conversão pedido→venda | `sale_id`, `rpc_create_sale` com `sale_type='wholesale'`, `sales_channel='wholesale_site'` | Core de venda | Orquestração, cliente, validação de estoque/preço, vínculo | Decisão de negócio (automática/manual, reserva) | M | Preço mudou desde o pedido; falta de estoque |
| Estoque central | `stock_balances`, ledger, fanout, kits | Todo | Aposentar `stock`; monitor de divergência de `stock_balances` | Validação no banco | B/M | Legado ainda lido (custo Nuvemshop) |
| Reservas de estoque | Nada (só leases de publicação) | Locks e `stock_availability_changes` | Modelo de reserva, expiração, impacto no fanout | Decisão: precisa? | A | Complexidade desproporcional se o volume for baixo |
| Preço específico por canal | `channel_listings.channel_price` (ML); `wholesale_price` | Ambos | Nuvemshop/Shopee; regras de margem | Atualização de preço Nuvemshop | M | Preço divergente entre canais |
| Sincronização de preços | ML ok; Nuvemshop só na criação | Padrão do ML | PUT de preço Nuvemshop; Shopee | API Nuvemshop (versão) | M | Rate limit; preços promocionais |
| Importação de pedidos | ML completo; Nuvemshop legado; Shopee não | `inbound_events`, `channel_orders` | Migrar Nuvemshop; Shopee | Fix S1/S2 | M | Regressão no canal principal |
| Indicadores unificados | `sales` com `sales_channel`/`sale_type`; DRE com tarifas ML; relatório varejo×atacado | `sales` como base | Pedidos de atacado do site; custo único | Convergência de custo | M | CMV inconsistente entre canais |

## PARTE 9 — Sequência de evolução (hipótese inicial)

> Sem prazos (dados insuficientes). Ordem ajustada pelas evidências: **o ponto de maior risco é a Nuvemshop (canal em produção)**, então a estabilização vem antes de qualquer família.

**Etapa 0 — Estabilização e integridade**
- *Pré-requisitos:* acesso de leitura ao banco; rodar as consultas da Parte 6.
- *Funcionalidades:* baseline do schema e lista de migrations aplicadas; decidir o destino de `stock`; custo único (fonte do CMV); idempotência do webhook Nuvemshop; multi-tenant do webhook; atualizar dependências críticas; CI mínimo; adotar `requireAutomationSecret`.
- *Reaproveitado:* `requireAutomationSecret`, `vw_stock_divergence` (adaptar a `stock_balances`), padrão de `channel_orders`, scripts de reconciliação existentes.
- *Novo:* baseline de schema versionado; workflow de CI; monitor de saldo.
- *Riscos:* mexer em `rpc_create_sale` com assinaturas concorrentes; regressão no webhook em produção.
- *Aceite:* consultas A–D sem surpresas; webhook processado 2× não cria 2ª venda (teste); CI verde; audit sem vulnerabilidades altas exploráveis.
- *Gradual:* sim, item a item.

**Etapa 1 — Catálogo e famílias**
- *Pré-requisitos:* migration `202610091300` confirmada; decisão A/B.
- *Funcionalidades:* usar o grupo como família (nome-base/ordem se B); sugestões; tratar membros inativos.
- *Reaproveitado:* `colorGroups.ts`, UI, FK composta, testes.
- *Novo:* possivelmente 2–3 colunas aditivas.
- *Riscos:* nomes irregulares; produtos sem cor única.
- *Aceite:* grupo criado/ordenado; leitura única "cores da família" usada por atacado e por um endpoint genérico.
- *Gradual:* sim (colunas nulas).

**Etapa 2 — Nuvemshop**
- *Pré-requisitos:* Etapa 0; verificação externa da versão da API e da alternativa de exibição.
- *Funcionalidades:* PUT de preço/nome/imagens; (opcional) metafield; exibição de outras cores; mapeamentos por loja.
- *Reaproveitado:* client, `mappings.service`, `publish.service`, `variantPairing`, fanout.
- *Novo:* funções de atualização; endpoint público de família; mecanismo de entrega na loja.
- *Riscos:* rate limit; sobrescrever edições manuais feitas na loja; aprovação de app/script.
- *Aceite:* alteração de preço no ERP reflete na loja; página mostra as cores da família; teste de reprocessamento.
- *Gradual:* por produto/grupo.

**Etapa 3 — Atacado**
- *Pré-requisitos:* decisão de modelo (A/B/C), de reserva e de cadastro de lojista; Etapa 0 (custo).
- *Funcionalidades:* pedido→venda (preenche `sale_id`); cliente mínimo; (se decidido) reserva/preço por cliente; relatório.
- *Reaproveitado:* `rpc_create_wholesale_order`, `rpc_create_sale`, `resolveSalePrice`, `customers`, `sales.sale_type`.
- *Novo:* orquestração de conversão; eventual tabela de reserva/preço.
- *Riscos:* divergência de preço/estoque entre pedido e venda.
- *Aceite:* pedido finalizado gera venda e baixa de estoque rastreáveis, sem duplicar.
- *Gradual:* conversão manual assistida antes da automática.

**Etapa 4 — Mercado Livre**
- *Pré-requisitos:* migrations ML aplicadas, DevCenter, conta TEST.
- *Funcionalidades:* homologação (anúncio, pedido, cancelamento, kit); família via `family_name`.
- *Reaproveitado:* quase tudo.
- *Novo:* ligação grupo→publicação.
- *Riscos:* regras por categoria; trava só-TEST.
- *Aceite:* compra TEST importada, estoque baixado e sincronizado, cancelamento idempotente.
- *Gradual:* por categoria.

**Etapa 5 — Shopee**
- *Pré-requisitos:* escopo e prioridade decididos; conta de teste.
- *Funcionalidades:* estoque, preço, pausa/ativação, reconciliação, pedidos; variações.
- *Reaproveitado:* `channel_listings`, `channelOrders` (modelo), `inbound_events`.
- *Novo:* implementação dos métodos `notImplemented`; importador de pedidos.
- *Riscos:* complexidade da API; manutenção.
- *Aceite:* ciclo completo em loja de teste.
- *Gradual:* por capacidade.

**Etapa 6 — Consolidação omnichannel**
- *Pré-requisitos:* Etapas 0, 3 e pelo menos um canal estável.
- *Funcionalidades:* indicadores unificados; monitoramento (saldo, filas `inbound_events`/outbox, anúncios divergentes); agendador único de jobs.
- *Reaproveitado:* `sales`, `vw_*`, `inbound_events`, outbox, reconciliações.
- *Novo:* painéis/alertas.
- *Riscos:* custo/margem inconsistentes se Etapa 0 incompleta.
- *Aceite:* um painel mostra vendas, custo e margem por canal com mesma regra de custo.
- *Gradual:* sim.

---

# CONSOLIDAÇÃO FINAL

## 1. Resumo executivo consolidado
O ERP tem um **núcleo transacional comum e sólido** (`rpc_create_sale`, estoque por variação×local com locks, kits derivados, fila de disponibilidade) e um **Hub de canais genérico** já usado pelo Mercado Livre. O que existe de "família" (`product_color_groups`) é pequeno, bem isolado e reaproveitável. As maiores fragilidades estão **nas bordas antigas**: webhook de pedido da Nuvemshop (single-tenant, sem idempotência forte, custo vindo de tabela congelada), schema base fora de versionamento, e um atacado do site que ainda não toca vendas nem estoque. Expansão omnichannel é viável de forma **incremental**, mas só depois de estabilizar a Nuvemshop e confirmar o estado real do banco.

## 2. Os 10 achados técnicos mais relevantes
1. Webhook Nuvemshop pode **duplicar venda** se o processo cair após `rpc_create_sale` (R3/S1) — `webhooks/nuvemshop/order/route.ts`.
2. Webhook Nuvemshop é **single-tenant** (`env`), enquanto o de produto já usa contexto por `store_id`.
3. **Custo de venda com 3 fontes**; Nuvemshop usa `stock.avg_cost`, tabela congelada desde `20260610` (inferência a validar no banco).
4. `stock` legado × `stock_balances`: `vw_stock_divergence` ainda observa a tabela congelada; não há monitor equivalente para o saldo oficial.
5. **Schema base e funções ativas sem migration**; `rpc_create_sale` redefinida ≥15 vezes; estado real das sobrecargas desconhecido.
6. **Nuvemshop só publica na criação**: sem atualização de preço, nome ou imagens.
7. `product_color_groups` já resolve "vínculo explícito de cores", mas só é lido no atacado e sem ordem/nome-base.
8. **Atacado do site não vira venda** (`sale_id` sem escritor), sem reserva, cliente nem tabela de preços.
9. ML completo em código (pedido transacional, idempotente, tarifas no financeiro), mas **sem comprovação operacional**; Shopee só cria anúncios.
10. Dependências vulneráveis (13), sem CI, e URL `v1` da Nuvemshop a verificar frente à documentação versionada atual.

## 3. Riscos que bloqueiam a expansão
- Idempotência/tenant do webhook Nuvemshop (S1/S2).
- Fonte de custo inconsistente (R9) — contamina indicadores unificados.
- Desconhecimento do estado real do banco/migrations (K1).
- Ausência de CI e dependências vulneráveis antes de ampliar superfície de integração.

## 4. Estruturas que devem ser reaproveitadas
`rpc_create_sale` (núcleo), `stock_balances` + `stock_availability_changes` + fanout, kits, `channel_listings`/`channel_orders`/`inbound_events`/outbox, `company_integrations` + `integration_secrets` + OAuth com lease, `product_color_groups` + `colorGroups.ts`, `rpc_create_wholesale_order` (idempotência, contador), `resolveSalePrice`, `requireAutomationSecret`, `loadColorFamily`.

## 5. Alternativas arquiteturais em aberto
- Família: A (reusar como está), B (colunas aditivas), C (entidade nova — só se precisar herdar atributos/outros eixos).
- Exibição de cores na Nuvemshop: tema, metafields, script, NubeSDK ou componente via API do ERP (verificação externa pendente).
- ML: família única × cores separadas, por categoria.
- Atacado: dentro da Nuvemshop (A), portal próprio (B) ou híbrido (C).
- Nuvemshop: manter `produto_map`/`pedidos` ou migrar para o modelo genérico.
- Custo: custo cadastral × médio ponderado × lote.

## 6. Decisões de negócio necessárias
Família = só cor? · Quem mantém os grupos? · Atacado: lojista cadastrado/aprovado, tabela de preços, volume, prazo, reserva, conversão automática ou manual? · Preço por canal e sobrescrita de edições manuais na loja · Prioridade e escopo da Shopee · Política de estoque de segurança por canal · Qual custo vale para CMV/margem · Multi-loja Nuvemshop · Exclusão física × arquivamento de produtos.

## 7. Validações pendentes no banco real
Consultas A–J da Parte 6.2: migrations aplicadas (especialmente `202610091300`, kits `2026092310–1300`, canais, `202609261100`); assinaturas de `rpc_create_sale`; `stock` × `stock_balances` × ledger; SKUs duplicados; grupos existentes; vendas Nuvemshop duplicadas; itens `mapped=false`; policies RLS e grants; `wholesale_orders` e uso real; saldos negativos; kit com saldo.

## 8. Sequência recomendada
Etapa 0 (estabilização) → 1 (famílias sobre `product_color_groups`) → 2 (Nuvemshop: atualização e exibição de cores) → 3 (atacado: pedido→venda) → 4 (ML homologação) → 5 (Shopee) → 6 (consolidação). As Etapas 3 e 4 podem andar em paralelo após a 0, pois usam estruturas distintas.

**Fontes externas consultadas:** [NubeSDK](https://dev.nuvemshop.com.br/en/docs/applications/nube-sdk/overview) · [Scripts](https://tiendanube.github.io/api-documentation/resources/script) · [Metafields](https://tiendanube.github.io/api-documentation/resources/metafields) · [Product Variant](https://tiendanube.github.io/api-documentation/resources/product-variant) · [DevHub Nuvemshop](https://tiendanube.github.io/devhub-apps/en/). Resultado de busca, não leitura integral das páginas; conferir as páginas vigentes antes de decidir.
