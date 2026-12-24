# Veredito técnico — ERP Santtorini (banco real × código)

**Data:** 2026-11-06 · **Base:** resultados reais das consultas `Q01A…Q12F` (arquivo `docs/sql/diagnostico-banco-santtorini.sql`) executadas manualmente pelo responsável, mais os relatórios anteriores. Nenhuma correção foi feita; nenhuma consulta foi executada por mim no banco.

**Rótulos:** **[BANCO]** confirmado por resultado de consulta · **[CÓDIGO]** confirmado no repositório · **[INDÍCIO]** inferência · **[PENDENTE]** depende de dado que ainda não temos (consultas `F01…F11` em `docs/sql/diagnostico-banco-complemento.sql`).

**Resultados que não chegaram:** `Q01C` (colunas), `Q08G`, `Q02B/C` (não aplicável: não existe tabela de histórico). `Q11A` veio cortado em 100 linhas (faltam as tabelas depois de `push_send_logs`, incluindo `sales`, `stock_*`). Isso limita as conclusões sobre RLS dessas tabelas.

---

## ⚠️ Alerta imediato (achados críticos de segurança)

1. **46 tabelas do schema `public` estão com RLS desligado e o papel `anon` tem SELECT e INSERT (e `authenticated` tem UPDATE) nelas** [BANCO: Q11A, Q11C]. Entre elas há dados pessoais e operacionais: `customer_addresses`, `customer_metrics`, `customer_preferences`, `shipments`, `sale_shipping`, `returns`, `return_items`, `sellers`, `companies`, `pedidos`, `pedidos_itens`, `produto_map`, `cashback_config`, `repasse_batches`, `backup_sales_20260408`, `backup_sale_items_20260408`, `backup_stock_movements_20260408`, `error_logs`, `nuvemshop_sync_logs`, além de catálogo (`brands`, `media`, `variation_*`…). O front-end usa a chave `anon` (variável `NEXT_PUBLIC_SUPABASE_ANON_KEY`, pública por natureza) [CÓDIGO]. **Se o schema `public` está exposto pela API REST (padrão do Supabase), qualquer pessoa com essa chave pode ler e alterar essas tabelas.** A exploração real **não foi testada** [PENDENTE]; os privilégios, sim, estão confirmados.
2. **Funções `SECURITY DEFINER` que alteram estoque, produtos e financeiro podem ser executadas por `anon`/`authenticated`** [BANCO: Q03B]: `rpc_stock_entry` (10 args), `rpc_stock_initialize`, `rpc_stock_transfer_bulk`, `rpc_transfer_stock`, `rpc_decrease_online_sale_stock`, `rpc_create_product`, `rpc_set_primary_media`, `rpc_update_products_by_sku_batch`, `rpc_pagar_repasse_motoboy`, `rpc_claim_outbox_events`, `rpc_claim_event_deliveries`, `release_stale_pedido_locks`, `rpc_find_or_create_crm_person_by_identity`, `rpc_apply_crm_message_status`, `rpc_search_crm_conversations`, `rpc_simulate_taxes`. O repositório **já tem a correção** (`supabase/migrations/20260816_fix_stock_media_repasse_rpc_grants_public.sql` faz `REVOKE … FROM PUBLIC` em várias delas) — **mas o banco real mostra que ela não está em vigor** [BANCO × CÓDIGO]. Se cada função valida o chamador internamente **[PENDENTE]**: os corpos não foram lidos (de propósito).
3. Em 7 tabelas existe a policy `authenticated_full_access` (`USING (true)`, ALL): `audit_log`, `categories`, `collections`, `marketing_costs`, `stock`, `stock_lots`, `suppliers` [BANCO: Q11B]. Qualquer usuário autenticado do projeto Supabase (inclusive de outras aplicações no mesmo projeto, ver 1.4) pode ler e escrever nelas.

**Recomendação de ordem:** tratar os itens 1 e 2 antes de qualquer expansão. Confirmar a exploração com uma chamada somente de leitura (contagem) usando a chave `anon` é opcional e deve ser decidido por você.

---

## 1. Estado real do banco

### 1.1 Estruturas confirmadas [BANCO]
- Existem **todas** as tabelas centrais testadas: catálogo (`products`, `product_variations`, `product_variation_attributes`, `variation_*`), estoque (`stock`, `stock_balances`, `stock_locations`, `stock_lots`, `stock_movements`), vendas (`sales`, `sale_items`, `sale_payments`, `finance_entries`), Nuvemshop legado (`pedidos`, `pedidos_itens`, `produto_map`, `nuvemshop_sync_logs`, `webhook_log`), Hub de canais (`company_integrations`, `integration_secrets`, `channel_listings`, `channel_orders`, `channel_order_items`, `inbound_events`, `integration_outbox`, `integration_event_deliveries`), atacado (`wholesale_orders`, `wholesale_order_items`, `wholesale_order_counters`, `wholesale_site_*`), kits (`product_kit_components`, `sale_item_components`, `variation_availability`, `stock_availability_changes`) e grupos de cores (`product_color_groups`). (Q01A, Q02D)
- `public` tem 125 tabelas, 13 views e 10 materialized views (Q01B).
- Constraints relevantes confirmadas (Q01D/E): `pedidos UNIQUE (external_id, source)`; `product_variations UNIQUE (sku_variation)` e `UNIQUE (sku_variation, company_id)`; `stock_balances PK (variação, local)` com `CHECK quantity >= 0`; `channel_orders UNIQUE (company, integration, external_order_id)` e `UNIQUE (sale_id)`; `channel_listings` com índices únicos vivos por oferta e por id externo; `produto_map` com 3 índices únicos parciais; `wholesale_orders` com unicidade de código, número e chave de idempotência; FK composta `fk_products_color_group`.

### 1.2 Estruturas ausentes ou diferentes do esperado
- **Não existe `supabase_migrations.schema_migrations`** (Q02A): o banco não tem histórico de migrations do CLI. Há só tabelas internas dos serviços (`auth`, `storage`, `realtime`). **Não é possível saber, pelo banco, quais migrations do repositório foram aplicadas** [BANCO].
- `products.weight_g` deu `false` (Q02D), mas isso foi um **nome que eu supus**; a migration usa `weight_kg` e `package_*_cm` [CÓDIGO]. **Não é evidência de migration faltando** (verificar com F09).

### 1.3 Inconsistências entre banco e repositório [BANCO × CÓDIGO]
- **Grants de funções (20260816)**: não estão em vigor (item 2 do alerta).
- **Policies abertas (20260820)**: parece aplicada para `products`, `product_variations`, `sales`, `sale_items`, `finance_entries`, `customers`, `users`, `cashback_transactions` — essas tabelas **não aparecem** em Q11B, que lista apenas policies com `USING (true)` [INDÍCIO]. Ficaram policies abertas em outras 7 tabelas, não cobertas por aquela migration.
- **Funções "sem migration"** (`set_sale_number`, `generate_sale_number`, `trigger_generate_cashback`) existem no banco e os triggers `trg_set_sale_number` e `trg_generate_cashback` estão ativos em `sales` (Q03C) — confirma o que o documento de fonte-da-verdade descreveu.

### 1.4 Há outras aplicações no mesmo banco [BANCO]
Schemas `crm` (11 tabelas), `messaging`, `attribution`, `analytics`, `capi_queue` e tabelas `form_*`/`forms` em `public`, além de `backup_*_20260408`, `error_logs`, `monthly_sales_goals` — **nenhum aparece neste repositório** [CÓDIGO]. O projeto Supabase é compartilhado; isso aumenta o raio de impacto dos achados 1–3. O conteúdo desses schemas não foi auditado [PENDENTE: F10].

---

## 2. Compatibilidade entre código e banco

| Item | Resultado |
|---|---|
| `rpc_create_sale` | **Uma única assinatura** com 20 argumentos (inclui `p_delivery_recipient`, `p_sale_type`, `p_sales_channel`, `p_earn_cashback`), `SECURITY DEFINER`, `search_path=public`, sem EXECUTE para `anon`/`authenticated` (Q03A/B). Corresponde à versão de `202609261100`. **O wrapper antigo de 12 parâmetros não existe mais.** Isso resolve a dúvida K1 do primeiro relatório. O hash do corpo (`0a6697e0…`) está registrado; a comparação com o repositório não foi feita |
| Estoque | O código usa `stock_balances`; o banco confirma que ele é o saldo vivo (Q04A) |
| Kits | Estrutura presente e consistente; **nunca usada** (0 kits) |
| Hub de canais | Presente e consistente com a migration; ML usado uma vez em teste |
| Grupos de cores | Presente, aplicada e em uso |
| Atacado | Presente; `wholesale_orders` com contato obrigatório em par (constraint `chk_wholesale_orders_contact_pair` aceita ambos nulos — migration `202610131000` aplicada) |
| Nuvemshop | O código novo prevê `company_integrations`; **não existe linha `nuvemshop` lá** (Q08A) → a loja roda no **caminho legado por variáveis de ambiente** [INDÍCIO forte] |
| Sequências | Várias sequences do atacado dão SELECT a `anon` (Q11D); impacto baixo |

---

## 3. Integridade do estoque

| Verificação | Resultado |
|---|---|
| Saldo oficial | 1.379 linhas (variação×local), **0 negativos, 0 órfãos, 0 sem local, 0 duplicados** (Q04C/D) [BANCO] |
| Saldo vendável | 779 variações com saldo positivo; 58 das 1.437 variações não têm linha de saldo (derivado de Q06A × Q04A) |
| Ledger | 4.678 movimentos, 0 órfãos, 0 apontando para venda inexistente (Q05D). **Convenção confirmada: saídas negativas, entradas positivas** (Q05B), então a reconciliação é válida |
| Saldo × ledger | **1.376 de 1.379 variações batem** (99,8%); 3 divergem por 1 a 3 unidades (variações 247, 618, 56; líquido −3) (Q05E/F). A 618 tem ledger −1 contra saldo 0 |
| `stock` (legado) | 622 linhas, **última atualização 2026-06-13**, enquanto `stock_balances` foi atualizada em 2026-11-06 → **tabela congelada, confirmado**. 361 das 622 variações diferem do saldo oficial (Q04A, Q05G) |
| Views | `vw_stock_live` e `vw_data_quality_issues` usam `stock_balances`; **`vw_stock_divergence` não existe** (Q05A) — o monitor antigo foi removido ou nunca foi aplicado |
| Custo médio | 65 linhas com `avg_cost` zero/nulo, **nenhuma delas com saldo** (Q04C) |
| Kits | 0 linhas de saldo em kit (Q04E) |
| Locais | 2 locais ativos, 1 principal (Q04B) |

**Custo das vendas** (Q12A, últimos 180 dias) [BANCO]:
- Canal `(nulo)` (vendas antigas, antes da coluna `sales_channel`): 1.546 itens, **410 com custo zero (26,5%)**, 1.125 iguais ao custo cadastral atual.
- Canal `pos`: 982 itens, **12 com custo zero (1,2%)**, 970 iguais ao custo cadastral.
- O custo gravado é essencialmente o **custo cadastral** (`cost_override ?? base_cost`), não o custo médio do saldo (apenas 29 e 97 itens coincidem com `avg_cost` oficial). Isso confirma a divergência de fontes de custo descrita antes, mas o efeito "Nuvemshop usa `stock.avg_cost` legado" **não pôde ser isolado** (poucas vendas e canal nulo) [INDÍCIO; PENDENTE F05/F06].

**Veredito do estoque:** a base é **íntegra e confiável** para a escala atual. Os pontos de atenção são (a) a tabela legada congelada, (b) 3 pequenas divergências, (c) custo zero histórico e (d) a ausência de monitor contínuo de divergência.

---

## 4. Integridade das vendas

- Vendas por tipo/canal (Q10D): 659 `paid` + 14 `cancelled` + 1 `returned` com canal nulo; 467 `paid` + 2 `cancelled` em `pos`; 1 `cancelled` em `mercadolivre`; **1 atacado** (`wholesale`/`pos`, 2026-09-14). A atividade recente está no PDV (última venda 2026-11-06).
- Integridade referencial (Q12F): 0 itens sem venda, 0 itens sem variação, 0 lançamentos financeiros sem venda; **1 venda sem itens** (a identificar).
- **Nuvemshop** (Q09A–H): 7 pedidos ao todo (2026-06-18 a **2026-08-18**), 5 processados com venda vinculada, 2 abertos/sem venda (1 deles sem itens). **Nenhum pedido duplicado, nenhuma venda ligada a mais de um pedido, nenhum pedido processado sem venda, nenhum lock preso, nenhum item não mapeado.**
- **Risco de venda duplicada (webhook Nuvemshop): não há ocorrência observada**, mas **a evidência é fraca**: com 5 vendas, a ausência de duplicidade não prova a robustez do desenho. E Q09E retornou 0 porque filtrou `sales_channel='nuvemshop'`, e essas vendas têm canal nulo (a coluna só existiu depois). Q09E **não é conclusivo**; F05 refaz a busca pelo texto "Pedido Nuvemshop #" sem filtrar canal [PENDENTE].
- **Sem pedidos novos da Nuvemshop há ~80 dias**, apesar de 110 produtos publicados e sincronização de estoque ativa até hoje. Pode ser baixa venda **ou** webhook não registrado/falhando. Só dá para distinguir olhando os pedidos no painel da Nuvemshop e os webhooks cadastrados lá [PENDENTE — ação sua].
- **Cancelamentos:** Q09H sem dados (nenhuma venda Nuvemshop cancelada). O fluxo ML (cancelamento de teste) aparece íntegro (Q12C).
- **Fila de eventos de domínio parada:** `integration_outbox` com **551 eventos `pending` desde 2026-08-17**, e `integration_event_deliveries` **sem nenhuma linha** (Q12D) [BANCO]. Os eventos de venda/cancelamento nunca foram entregues às integrações (n8n/Chatwoot). Possíveis causas: job `/api/jobs/integrations/run` não agendado, ou sem rota de entrega configurada [INDÍCIO; PENDENTE F03/F04]. Crescimento ilimitado da fila é um risco.

---

## 5. Situação dos grupos de cores [BANCO: Q07A–E]

| Indicador | Valor |
|---|---|
| Tabela e coluna | existem (migration `202610091300` aplicada) |
| Grupos | **13** (todos com 2+ produtos, nenhum vazio, nenhum de 1 produto, nenhum inativo) |
| Produtos agrupados | **78** (média 6,0; maior grupo 12) |
| Sem grupo | 570 produtos (29 deles ativos e habilitados no atacado) |
| Inconsistências | **0** (nenhum produto com grupo inexistente ou de outra empresa; nenhum grupo com produto de outra empresa) |
| Tipos de variação | `Cor` (46 valores), `Modelo` (45), `Tamanho` (18) |

**Leitura:** a estrutura está **aplicada, usada e íntegra**. Pode ser a base da família. Pontos a esclarecer: a regra "produto com exatamente 1 cor" não foi medida; e `Modelo` aparece como **tipo de variação** (45 valores), não só como classificação do produto — precisa ser entendido antes de desenhar a família [PENDENTE]. Também há **12 nomes de produto repetidos (24 produtos)** apesar do índice único por nome+tipo+modelo+ano, provavelmente porque `tipo/modelo/ano` nulos não colidem em índice único [INDÍCIO]; revisar manualmente.

---

## 6. Situação das integrações

| Integração | Evidência no banco | Estado |
|---|---|---|
| **Nuvemshop** | Sem linha em `company_integrations` (legado por env); 110 produtos mapeados (395 linhas: 110 de produto + 285 de variação), **0 inconsistências** de mapeamento; **sincronização de estoque ativa**: último sync às 14:50:57 de hoje, 2 segundos após uma venda do PDV | Estoque: **operacional**. Pedidos: **dormente desde 18/08** (verificar). Preço/conteúdo: não sincronizados (código) |
| **Mercado Livre** | 1 integração ativa; **4 anúncios `active`** de **1 produto**; 8 eventos recebidos (12 notificações), todos `processed`, máx. 3 tentativas; 1 pedido de canal (**teste**, cancelado, com venda e cancelamento íntegros) | Fluxo completo **comprovado uma vez em teste**; sem operação real |
| **Shopee** | Nenhuma integração cadastrada | Não conectada |
| **Chatwoot / Focus NFe / certificado fiscal** | 1 integração ativa cada | Configuradas |
| **Publicação** | De 648 produtos ativos: 110 na Nuvemshop, 1 no ML, **537 sem nenhuma publicação** | Cobertura baixa |
| **Kits** | 0 kits, 0 componentes; fila de disponibilidade com 780 registros | Estrutura pronta, **sem uso** |

---

## 7. Situação do atacado [BANCO: Q10A–F]

- Há **1 pedido de atacado** (`pending`, R$ 583,70, 6 itens, criado em 2026-11-04) → o site está recebendo pedidos. Totais e subtotal batem com os itens (0 divergências). **Nenhum pedido tem `sale_id`**, não há movimento de estoque nem lançamento financeiro ligados (esperado pelo desenho).
- **71 produtos habilitados no atacado**, todos com preço de atacado; 563 produtos com preço de atacado; 6 variações com preço próprio; **nenhum preço de atacado ≥ varejo**.
- Não existem tabelas de **cliente atacadista, tabela de preços ou reserva** (Q10F lista só as 8 tabelas `wholesale_*`) [BANCO].
- A RLS e os privilégios das tabelas `wholesale_*` estão corretos: `anon` não lê nem escreve (Q11C) [BANCO]. (Exceção menor: sequences com SELECT para `anon`.)
- A tabela `wholesale_checkout_idempotency` ainda existe (obsoleta).

**Conclusão:** o volume de atacado é mínimo (1 pedido, 1 venda no PDV). Qualquer investimento em reserva, tabela de preços ou conversão automática deve ser medido contra esse volume real.

---

## 8. Riscos confirmados e não confirmados

### Confirmados no banco [BANCO]
| # | Fato | Gravidade |
|---|---|---|
| C1 | 46 tabelas sem RLS acessíveis por `anon` (SELECT/INSERT) e `authenticated` (UPDATE), incluindo PII e backups | **Crítica** |
| C2 | ~16 funções `SECURITY DEFINER` mutáveis executáveis por `anon`/`authenticated`; migration corretiva do repositório não está em vigor | **Crítica** |
| C3 | 7 tabelas com policy `USING(true)` para `authenticated` (`stock`, `stock_lots`, `suppliers`, `audit_log`, `marketing_costs`, `categories`, `collections`) | Alta |
| C4 | Outbox com 551 eventos pendentes desde 17/08; 0 entregas | Alta |
| C5 | Custo zero em 410 itens vendidos (26,5% do canal antigo) e 12 no PDV | Média |
| C6 | Sem histórico de migrations no banco; migrations do repositório não verificáveis | Média |
| C7 | `stock` legado congelado desde 13/06; 361 variações divergem do oficial | Baixa (se ninguém o lê) |
| C8 | 3 variações com saldo ≠ ledger (−3 un.) | Baixa |
| C9 | Pedidos Nuvemshop parados desde 18/08 | A verificar |
| C10 | 12 nomes de produto repetidos; 1 venda sem itens; 1 pedido Nuvemshop sem itens | Baixa |

### Não confirmados / indícios
- Duplicação de vendas no webhook Nuvemshop (janela existe no código; **nenhuma ocorrência observada**; amostra de 5 vendas).
- Que o webhook da Nuvemshop esteja de fato registrado e ativo.
- Que as funções expostas a `anon` não validem o chamador internamente.
- Que o custo da Nuvemshop venha de `stock.avg_cost` (cenário R9) — não isolado.
- Que a policies de `sales`, `stock_balances`, `stock_movements` etc. sejam seguras (Q11A cortou; F01/F02).

### Hipóteses refutadas ou reduzidas pelo banco
- **Duas assinaturas de `rpc_create_sale`: refutado** (existe uma só).
- **Divergência relevante entre saldo e ledger: refutada** (99,8% batem).
- **Grupos de cores sem aplicação ou com inconsistências: refutado.**
- **Duplicidade de SKU de variação: refutada** (0).

---

## 9. Matriz de prioridades

| Prio | Item | Evidência |
|---|---|---|
| **P0** | RLS desligado + privilégios `anon` nas 46 tabelas (incl. PII/backups) | Q11A, Q11C |
| **P0** | Funções `SECURITY DEFINER` mutáveis acessíveis a `anon`/`authenticated`; aplicar/validar a correção de grants que já existe no repositório | Q03B, migration 20260816 |
| **P1** | Policies `USING(true)` em 7 tabelas; policies de `sales`/`stock_*` a conferir | Q11B, F02 |
| **P1** | Outbox parado (551) e jobs não agendados | Q12D, F03/F04 |
| **P1** | Verificar se a Nuvemshop está enviando pedidos (parado desde 18/08); webhook de pedido single-tenant e idempotência (antes de ampliar o canal) | Q09A, código |
| **P1** | Baseline do schema e controle de migrations; `supabase_migrations` ausente | Q02A, doc de fonte-da-verdade |
| **P1** | Definir fonte única de custo e tratar custo zero histórico antes de indicadores unificados | Q12A |
| **P1** | Dependências vulneráveis e CI mínimo | relatório 1 |
| **P2** | Evolução de famílias sobre `product_color_groups` | Q07 |
| **P2** | Atualização de preço/conteúdo e exibição de cores na Nuvemshop | código |
| **P2** | Conversão pedido de atacado → venda; cadastro mínimo de comprador | Q10 |
| **P2** | Homologação real do ML; publicar mais produtos (1 de 648) | Q08 |
| **P3** | Aposentar `stock`; investigar 3 divergências; nomes duplicados; tabela `wholesale_checkout_idempotency`; Shopee | Q04, Q05, Q06 |

---

## 10. Plano de ação recomendado (incremental, sem interromper a operação)

> Nada abaixo foi executado. Cada ação precisa de aprovação e de testes em cópia/staging quando aplicável.

**A1 — Fechar a exposição de dados (P0)**
- *Problema:* RLS desligado e `GRANT` amplo em tabelas internas; funções executáveis por `anon`.
- *Causa:* [CONFIRMADA em parte] migrations de endurecimento (20260816) existem no repositório mas não estão em vigor; tabelas antigas nunca tiveram RLS (default privileges do Supabase) [INDÍCIO].
- *Evidência:* Q03B, Q11A, Q11C.
- *Solução possível:* (1) primeiro medir o impacto real (F01, F02, F11 e um teste de contagem com a chave `anon`); (2) revisar e aplicar a migration já existente, após conferir assinaturas; (3) para as 46 tabelas, ligar RLS e remover privilégios de `anon`/`authenticated`, preservando apenas o que o front-end realmente usa (conferir por busca no código quais tabelas o navegador acessa direto); (4) trocar `authenticated_full_access` por policies com `company_id`.
- *Dependências:* mapeamento de quais telas usam o cliente de sessão/navegador (o relatório da migration 20260820 já fez isso para 8 tabelas).
- *Riscos:* quebrar telas que leem tabelas pelo navegador; webhooks que usam `anon` (improvável, usam `service_role`).
- *Validação:* repetir Q03B/Q11A/Q11C; `anon` sem leitura; suíte de testes e navegação manual dos módulos.

**A2 — Destravar a fila de eventos (P1)**
- *Problema:* 551 eventos pendentes, 0 entregas.
- *Causa provável:* job não agendado ou sem destino configurado [INDÍCIO].
- *Evidência:* Q12D; F03/F04.
- *Solução possível:* confirmar agendamento (`cron.job`) e destino; decidir se reprocessa ou descarta eventos antigos (decisão de negócio — não reprocessar às cegas para não disparar mensagens antigas).
- *Riscos:* disparo em massa de mensagens/webhooks históricos.
- *Validação:* fila reduzindo; entregas criadas apenas para eventos novos.

**A3 — Nuvemshop: confirmar operação e endurecer o webhook (P1)**
- *Problema:* sem pedidos há 80 dias; webhook single-tenant e sem idempotência por pedido.
- *Evidência:* Q09A; código `webhooks/nuvemshop/order/route.ts`.
- *Solução possível:* verificar no painel os webhooks e pedidos recentes; depois, vincular pedido↔venda na mesma transação da venda (padrão do ML) e usar o contexto por `store_id`.
- *Riscos:* regressão no canal em produção; testar com pedido de homologação.
- *Validação:* mesmo pedido reenviado duas vezes → uma venda; F05 sem duplicidades.

**A4 — Baseline do schema e controle de migrations (P1)**
- *Problema:* sem histórico; schema base não versionado.
- *Evidência:* Q02A; doc `database-source-of-truth-plan.md`.
- *Solução possível:* `pg_dump --schema-only` datado como baseline; registrar manualmente a lista de migrations efetivamente aplicadas com base em evidência estrutural (Q02D) e nas funções (Q03).
- *Validação:* repositório consegue recriar um banco equivalente em ambiente de teste.

**A5 — Custo (P1)**
- *Problema:* três fontes; 410+12 itens com custo zero; indicadores comparáveis exigem uma regra.
- *Solução possível:* decidir regra de custo (cadastral × médio × lote) e se o histórico será corrigido; só então consolidar DRE por canal.
- *Validação:* F06 mostrando custo zero ≈ 0 em vendas novas.

**A6 — Higiene (P2/P3):** CI mínimo, atualização de dependências, adotar `requireAutomationSecret`, investigar as 3 divergências de estoque (F07), aposentar `stock` após confirmar que nada o lê, remover backups do schema `public` (ou protegê-los).

**Depois da estabilização (P2):** famílias → Nuvemshop (preço/conteúdo/cores) → atacado (pedido→venda) → ML → Shopee → consolidação (conforme Parte 9 do relatório complementar).

---

## 11. Prontidão para a arquitetura omnichannel

| Pergunta | Resposta |
|---|---|
| **Podemos usar os grupos de cores existentes?** | **Sim.** Aplicados, íntegros, em uso real (13 grupos, 78 produtos). Falta ordem/nome-base se necessário, e entender o papel do tipo "Modelo" |
| **Podemos centralizar o catálogo sem recriá-lo?** | **Sim.** O catálogo (648 produtos, 1.437 variações) é íntegro: sem SKU de variação duplicado, sem órfãos, sem produto sem variação. O que falta é publicar (537 produtos sem canal) e sincronizar conteúdo/preço |
| **O estoque atual suporta os canais?** | **Sim, para a escala atual.** Saldo oficial consistente com o ledger (99,8%); fanout de estoque funcionando (Nuvemshop em tempo quase real). Falta monitor contínuo, aposentar `stock` e decidir reserva, que o volume atual não parece exigir |
| **O atacado pode ser integrado ao núcleo de vendas?** | **Sim.** `rpc_create_sale` já aceita `sale_type='wholesale'` e `sales_channel`; falta apenas o elo pedido→venda. Volume mínimo hoje (1 pedido) |
| **O Mercado Livre pode aproveitar a estrutura atual?** | **Sim.** Ciclo completo comprovado em teste (anúncio ativo, evento, pedido, cancelamento). Falta homologação em venda real e publicar mais produtos |
| **Quais bloqueadores precisam ser resolvidos primeiro?** | (1) Exposição de dados (A1); (2) confirmar a Nuvemshop (A3); (3) fila de eventos (A2); (4) regra de custo (A5); (5) baseline do schema (A4) |

---

## 12. Decisões pendentes (dependem de informação ou de aprovação do negócio)

1. **Autorizar** o plano de A1 (inclusive um teste de contagem com a chave `anon`) e definir a janela de manutenção.
2. **Reprocessar ou descartar** os 551 eventos antigos do outbox.
3. **Confirmar no painel da Nuvemshop** se há pedidos desde 18/08 e quais webhooks estão registrados.
4. **Regra de custo** do CMV e se o histórico com custo zero será corrigido.
5. O que são os schemas `crm`, `messaging`, `attribution`, `analytics`, `capi_queue` e as tabelas `form_*`: de qual aplicação, e quem as mantém.
6. Pedidos Nuvemshop precisam migrar para o modelo genérico, ou o legado basta?
7. Família = só cor, ou também outros eixos (ver o papel de "Modelo")?
8. Atacado: quanto do volume futuro justifica reserva, tabela de preços e cadastro de comprador?
9. Quando executar o baseline do schema e quem registra as migrations aplicadas.

---

## Consultas de acompanhamento

Arquivo: `docs/sql/diagnostico-banco-complemento.sql` (F01–F11). **Prioridade:** F01, F02, F03, F04, F05, F11, depois F06, F10, F07–F09. Resultados pendentes de Q01C e Q08G estão cobertos por F09 e F08.

## Limites desta conclusão
- "Ausência de divergências encontradas" não é garantia de ausência de problemas, principalmente em Nuvemshop (5 vendas) e atacado (1 pedido).
- Privilégios foram confirmados; **exploração real, não**.
- Corpos de funções não foram lidos; não sabemos se elas validam o chamador.
- Dados de outros schemas do projeto (CRM, formulários, atribuição) não foram auditados.

---
---

# ATUALIZAÇÃO 1 (2026-11-06) — Lote 1 de segurança: R01, R02, R03, F01, F02

> Parcial. O veredito final (riscos, ordem de implantação, rollback e condições para retomar o omnichannel) só será fechado após o **Lote 2** (`docs/sql/diagnostico-seguranca-lote2.sql`). Não foram feitos testes de escrita nem tentativas de acesso. F11 não veio (foi colado o texto da consulta, não o resultado); seu conteúdo é parcialmente coberto pelo Q11C.

## A. Exposição em camadas (o que está provado e o que não está)

| Camada | Resultado | Rótulo |
|---|---|---|
| **1. Permissão no schema** | `anon` e `authenticated` têm USAGE em `public`. `crm`, `messaging`, `attribution`, `analytics`: só `authenticated`. `capi_queue`: nenhum dos dois | [BANCO R01] |
| **2. Origem dos privilégios** | `default privileges` dão ao `anon` **todos os privilégios** (`arwdDxt`) em **toda tabela nova** criada por `postgres` ou `supabase_admin` em `public`; também EXECUTE em funções e USAGE em sequences. **É o padrão do Supabase, não uma configuração do ERP.** Nos schemas `crm/messaging/attribution/analytics`, `authenticated` recebe `arw(d)` | [BANCO R02] |
| **3. Schemas publicados** | `authenticator` tem `pgrst.db_schemas = public,crm,messaging,attribution,analytics,capi_queue`. Logo `public` é publicado pela API REST | [BANCO R03]; a variável de ambiente do container pode sobrepor — [INDÍCIO forte] |
| **4. RLS** | **Desligado** em 46 tabelas de `public` (lista completa no Q11A + F01); ligado nas demais | [BANCO] |
| **5. Policies** | Núcleo comercial protegido por empresa: `sales`, `customers`, `products`, `product_variations`, `finance_entries`, `sale_payments`, `stock_balances`, `stock_movements`, `stock_locations`, `crm_*` filtram `company_id`. Tabelas com RLS ligado **e sem policy** (`sale_items`, `sale_recipients`, `users`, `wholesale_*`, `sale_item_components`, `variation_availability`, `stock_availability_changes`) estão **fechadas** para `anon`/`authenticated` (só o `service_role` acessa) | [BANCO F01, F02] |
| **6. Policies abertas** | `stock` e `stock_lots` têm `authenticated_full_access` e `select USING(true)`. Policies permissivas se somam por OR, então a abertura prevalece sobre as policies por empresa. Idem `suppliers`, `audit_log`, `marketing_costs`, `categories`, `collections` (Q11B) | [BANCO] |
| **7. Funções `SECURITY DEFINER` acessíveis** | ~16 executáveis por `anon` (Q03B) | [BANCO] |
| **8. Validação interna das funções** | **Desconhecida** — corpos não lidos. R06 (Lote 2B) devolve indicadores | [PENDENTE] |
| **9. Acesso efetivo por não autorizado** | `anon` + `public` publicado + privilégios + RLS desligado ⇒ **acesso muito provável** com a chave `anon` pública. Não testado. Possíveis barreiras não verificadas: gateway/Kong/proxy, WAF, domínio da API | [INDÍCIO forte; sem teste] |

### Correções ao que foi dito antes
- A migration `20260820` (policies por empresa) **está em vigor** nas tabelas centrais: confirmado (antes era indício).
- O risco de `authenticated` depende de quem consegue **se tornar** `authenticated` (cadastro aberto? anônimos?) — **R08** mede isso.
- `stock` (legado, congelado) é apenas leitura por policy aberta; a escrita direta é bloqueada por trigger (`trg_prevent_direct_stock_write` exige `app.stock_rpc`), reduzindo o impacto [CÓDIGO + BANCO Q03C]. `stock_lots`, que guarda **custos**, **não** tem essa proteção conhecida [PENDENTE].
- Outros schemas (`crm`, `messaging`, `attribution`, `analytics`) estão publicados e `authenticated` tem escrita por padrão; se o RLS deles estiver desligado, o alcance é maior que o do ERP. **R07** responde.

## B. Impacto de futuras correções — dependências levantadas no código do ERP [CÓDIGO]

> Leitura apenas do repositório. Não cobre outras aplicações do mesmo projeto, nem n8n/Chatwoot/Nuvemshop quando acessam por outros meios.

**O que o ERP faz com cada papel**
- **`service_role` (cliente administrador):** praticamente todo o backend — todas as 184 rotas de API, webhooks (Nuvemshop, ML, Chatwoot), jobs, site público de atacado, importações. Nada disso depende de `anon`.
- **Cliente de navegador (chave `anon`, sessão do usuário = papel `authenticated`):** só 11 arquivos o usam. Tabelas lidas: `suppliers`, `stock_locations`, `product_variations`, `products`, `customers`, `vw_stock_live`. Telas: login/recuperação, nova venda, entrada/ajuste/inventário de estoque, localizações, `useAuth`.
- **Cliente de sessão no servidor (`authenticated`):** `finance_entries`, `users`, `sales`, `customers`, `cashback_transactions`, `cash_register_sessions`, `cash_movements`, `suppliers`, `stock_lots`, `products`, `exchanges`, `collections`, `cashback_config`, e views materializadas `mv_*`; RPCs `rpc_regularizar_despesa_caixa` e `refresh_analytics_views`.
- **Realtime:** nenhum uso no código do ERP.
- **Nenhuma das RPCs expostas a `anon` (stock, produto, repasse, CRM, outbox) é chamada pelo cliente de navegador ou de sessão** — só pelo cliente administrador. Logo, retirar EXECUTE de `anon` delas **não deve afetar o ERP**.

**Consequências para correções (ainda não executar)**
| Possível correção | Dependência encontrada | Cuidado |
|---|---|---|
| Retirar privilégios de `anon` nas 46 tabelas | O ERP não usa `anon` nelas | Confirmar com R04/R05 e o dono das outras aplicações; nenhum código do ERP usa essas tabelas pelo navegador, **exceto** as que `authenticated` lê (abaixo) |
| Ligar RLS nas 46 tabelas | Tabelas que o ERP lê **como `authenticated`**: `cashback_config` (RLS desligado hoje), mais `suppliers`/`collections`/`stock_lots`/`exchanges` (já com RLS) | Sem policy, a leitura passa a retornar vazio; criar policy por empresa **antes** ou manter privilégio + policy |
| Remover `authenticated_full_access` | Telas de estoque (`entrada`, `ajuste`, `inventario`, `localizacoes`) leem `suppliers`/`stock_locations` do navegador | Substituir por policy por empresa; `stock_lots` é lido pelo servidor com sessão |
| REVOKE EXECUTE nas funções de estoque/produto/repasse/CRM | ERP chama só via `service_role` | Verificar chamadas de **n8n/Chatwoot/outras apps** por R04; manter `service_role` |
| Alterar default privileges (`ALTER DEFAULT PRIVILEGES`) | Afeta **objetos futuros** e todas as aplicações do mesmo projeto | Aplicação em `public` apenas, após confirmar que nenhuma app depende de acesso padrão do `anon` |
| Debug | `app/(dashboard)/debug/page.tsx` exibe prefixo da chave `anon` em tela autenticada | Baixo; remover quando conveniente |

**Aplicações vizinhas:** `crm`, `messaging`, `attribution`, `analytics`, `capi_queue` e `form_*` não pertencem ao ERP. As dependências **delas** são desconhecidas; R04 (conexões diretas), R05 (Realtime) e R07 (RLS desses schemas) são o mínimo antes de qualquer REVOKE.

## C. Estado dos riscos após o Lote 1
| Item | Antes | Agora |
|---|---|---|
| Tabelas sem RLS com privilégio de `anon` | Confirmado (privilégio) | **+ confirmado que `public` é publicado e `anon` tem USAGE**; acesso efetivo "muito provável", sem teste |
| Funções expostas | Confirmado (EXECUTE) | Igual; validação interna ainda desconhecida (R06) |
| Policies abertas | 7 tabelas | **Confirmado**, com o agravante de OR sobre policies por empresa |
| Migration 20260820 | Indício | **Confirmada em vigor** |
| Migration 20260816 (grants) | Indício | Continua **não em vigor** |
| Raiz do problema | Desconhecida | **Default privileges do Supabase** + tabelas antigas sem RLS |

## D. Próximo passo
Lote 2 (`docs/sql/diagnostico-seguranca-lote2.sql`): **2A** F03, F03B, F04A, F04B, F05 (jobs, fila e duplicidade); **2B** R04, R05, R06, R07, R08, F11 (dependências e exposição). Depois disso fecho o veredito com ordem segura, validação e rollback de cada correção.

---
---

# ATUALIZAÇÃO 2 (2026-11-06) — Resultado do Lote 2 e conclusão de segurança/operação

> Base: F03B, F04A, F04B, F05, R04, R05, R06, R07, R08, F11. **F03 (lista de jobs) não veio** — só F03B. Nenhum teste de escrita ou exploração foi feito. Esta atualização **complementa e, onde há conflito, substitui** o texto anterior.

## 1. Correção de uma afirmação anterior
Eu disse que a migration `20260816_fix_stock_media_repasse_rpc_grants_public.sql` "não está em vigor". **Isso não pode ser concluído.** Ela revoga `FROM PUBLIC` apenas [CÓDIGO]. No Supabase, as *default privileges* (R02) concedem EXECUTE **diretamente** a `anon` e `authenticated` em funções novas; esse REVOKE de `PUBLIC` **não remove** essas concessões diretas. Portanto a migration pode ter sido aplicada **e mesmo assim ser ineficaz**. O próprio comentário da migration admite a lacuna em correções anteriores. As migrations novas (kits, canais) usam `REVOKE ALL … FROM PUBLIC, anon, authenticated`, e é por isso que `rpc_create_sale` está fechada. **Consequência prática:** reaplicar a `20260816` como está **não resolve**; o REVOKE precisa citar `anon` e `authenticated`.

## 2. Riscos críticos CONFIRMADOS
| # | Fato | Evidência |
|---|---|---|
| **K1** | **Funções que gravam dados aceitam `anon`, sem checagem do chamador.** Nenhuma das RPCs de escrita (`rpc_stock_entry`, `rpc_stock_initialize`, `rpc_transfer_stock`, `rpc_stock_transfer_bulk`, `rpc_decrease_online_sale_stock`, `rpc_pagar_repasse_motoboy`, `rpc_update_products_by_sku_batch`, `rpc_set_primary_media`, `rpc_create_product`, CRM, `release_stale_pedido_locks`, `rpc_claim_*`) menciona `auth.uid()`, `auth.role()` ou JWT. Elas confiam em parâmetros fornecidos pelo chamador (`p_company_id`, `p_user_id`/`p_system_user_id`). `rpc_stock_entry` não tem sequer `RAISE EXCEPTION` | [BANCO Q03B + R06: indicadores de texto, corpos não lidos] — a *ausência de menção* é indício forte, não prova formal |
| **K2** | **Leitura de conversas CRM por RPC aberta:** `rpc_search_crm_conversations(p_company_id, p_search)` executável por `anon`, sem validação nem checagem de usuário | [BANCO R06] — indício forte; retorno não inspecionado |
| **K3** | `refresh_materialized_view(view_name text)` é `SECURITY DEFINER` e executável por `anon`; **se o nome for concatenado em SQL dinâmico, há risco de injeção** | [BANCO R06]; corpo **não inspecionado** — ver §5 |
| **K4** | **46 tabelas sem RLS, `anon` com SELECT/INSERT/UPDATE/DELETE** (confirmado agora também UPDATE e DELETE) em schema publicado e com USAGE para `anon` | [BANCO Q11C, F11, R01, R03] |
| **K5** | **Dados pessoais entre elas:** `customer_addresses`, `customer_preferences`, `customer_metrics` (~420 linhas), `shipments` (~924), `sale_shipping`, `returns`, `sellers`, `companies`, e `pedidos` com `customer_name`/`customer_email` [CÓDIGO: insert em `webhooks/nuvemshop/order/route.ts`]; mais três tabelas `backup_*_20260408`. Várias com estimativa nula (nunca analisadas), logo o tamanho real é desconhecido | [BANCO F11] |
| **K6** | **Fila de eventos nunca foi consumida:** `integration_outbox` com 551 eventos `pending` (546 `sale.completed`, 3 `sale.cancelled`, 2 `sale.refunded`), **0 tentativas em todos**, chegando até hoje (14:50), e `integration_event_deliveries` **vazia**. O `pg_cron` só tem o job `daily-sales-summary-17h` (executa 14/14 dias com sucesso). O runner (`/api/jobs/integrations/run`) depende de agendador externo e **nunca reivindicou nada** | [BANCO F04A/B, F03B, R04] |
| **K7** | **Tabelas fora do ERP sem RLS acessíveis a `authenticated`:** `analytics.agent_daily_metrics`, `analytics.creative_daily_metrics`, `crm.contact_merges` (leitura e escrita) | [BANCO R07] |
| **K8** | `stock` e `stock_lots` (custos) com policy `USING(true)` para `authenticated` que prevalece sobre as policies por empresa | [BANCO F02] |

## 3. Riscos AINDA NÃO COMPROVADOS
| Item | Por que não está comprovado |
|---|---|
| Acesso efetivo anônimo via API REST | Privilégios + schema publicado (`pgrst.db_schemas`) + RLS desligado tornam o acesso **muito provável**, mas não houve teste. Gateway/proxy/WAF não verificados; a lista de schemas pode ser sobreposta pela variável de ambiente do container |
| Que as funções do K1 aceitem qualquer `p_user_id` | Podem validar internamente que o usuário pertence à empresa; os ids necessários (UUID de usuário/vendedor) não são triviais de adivinhar, **mas** a tabela `sellers` está legível por `anon` e pode expô-los [INDÍCIO] |
| Quem consegue ser `authenticated` | R08: só **3 usuários**, todos confirmados, **0 anônimos**, último cadastro em 2026-03-31 e último login em 2026-11-04. Isso reduz o risco de abuso por `authenticated`, **mas** não mostra se o cadastro público (signup) está habilitado (configuração do GoTrue, fora do banco) |
| Escrita direta em `stock_lots` por `authenticated` | Policy aberta confirmada; trigger de proteção para `stock_lots` não confirmado |
| Duplicação de vendas da Nuvemshop | **Sem evidência**: 5 vendas com o texto "Pedido Nuvemshop #", 5 pedidos externos distintos, 0 duplicados (F05), consistente com `pedidos`. Amostra pequena; o risco de desenho continua teórico |
| Se pedidos da Nuvemshop pararam | Última venda em 2026-08-18; não dá para distinguir "sem vendas" de "webhook inativo" pelo banco |
| Que jobs externos (EasyPanel) existam | Não aparecem no banco. **F03** (lista de `cron.job`) ainda é necessária para confirmar que não há outros jobs inativos |
| Divergências de estoque | 3 variações (−3 un.): F07 ainda não executada |
| Custo | Confirmado: custo zero (410 itens no canal antigo; 12 no PDV). Não confirmado: efeito do custo legado da Nuvemshop (F06 pendente) |

**Observações sobre R04/R05:** nenhum serviço externo (n8n, Chatwoot, outras apps) mantém conexão direta ao Postgres; só serviços do Supabase (Realtime, PostgREST, pg_cron, pg_net, postgres-meta, storage). Foi um *instantâneo*: não prova que não haja acesso via API REST com chaves. O Realtime publica `public.crm_conversations` e `public.crm_messages`; o código do ERP não assina canais, então o consumidor é **outra aplicação** ou uso futuro — exige manter as policies por empresa e o privilégio de SELECT dessas duas tabelas para `authenticated`.

## 4. Dependências entre aplicações
| Consumidor | Usa | Se for restrito |
|---|---|---|
| **ERP (servidor, `service_role`)** | Quase tudo: 184 rotas, webhooks, jobs, atacado público | Nada muda (o `service_role` ignora RLS e mantém EXECUTE) |
| **ERP (navegador/sessão, `authenticated`)** | `suppliers`, `stock_locations`, `products`, `product_variations`, `customers`, `vw_stock_live`; `finance_entries`, `sales`, `users`, `stock_lots`, `exchanges`, `collections`, `cashback_*`, `cash_*`, `mv_*`; RPCs `rpc_regularizar_despesa_caixa`, `refresh_analytics_views` | **Não revogar** `authenticated` dessas tabelas e RPCs; `cashback_config` hoje sem RLS e lido por sessão exige policy antes de ligar RLS |
| **Funções auxiliares de policy** (`current_company_id`, `current_user_role`, `get_user_role`) | Usadas dentro de policies | Manter EXECUTE para `authenticated` |
| **Apps `crm`, `messaging`, `attribution`, `analytics`, `capi_queue`, `form_*`** | Mesmo projeto; `authenticated` e `service_role` | Dependências **desconhecidas**; tocar apenas em `public` e no que for confirmado como do ERP |
| **Realtime** | `crm_conversations`, `crm_messages` | Manter policies por empresa |
| **n8n / Chatwoot / Nuvemshop / ML** | Chegam ao ERP por rotas de API com segredo/HMAC (backend `service_role`) | Sem dependência de `anon` identificada; confirmar nos logs do gateway |
| **PostgREST/Supabase Studio/postgres-meta** | Papéis de serviço | Sem efeito |

## 5. Correções urgentes propostas (NADA foi executado)
**Ordem segura, do menor para o maior risco de regressão:**

**C0 — Preparação (somente leitura).**
- Rodar `docs/sql/snapshot-permissoes-antes-da-correcao.sql` (S01–S04) e guardar a saída: é o *rollback*.
- Rodar F03, F06, F07 pendentes.
- Verificar nos **logs do gateway/Kong/EasyPanel** se há requisições `anon` às 46 tabelas ou às RPCs (para identificar consumidores não mapeados).
- Verificar no painel do GoTrue se o cadastro público está desabilitado.
- Ler **somente** o corpo de `refresh_materialized_view` (K3). (Não exige ler as outras funções.)

**C1 — Fechar EXECUTE das funções (maior ganho, menor risco).**
- *Ação:* `REVOKE ALL ON FUNCTION … FROM PUBLIC, anon, authenticated` + `GRANT EXECUTE … TO service_role` nas funções de K1/K2/K3, **exceto** `rpc_regularizar_despesa_caixa` e `refresh_analytics_views` (manter `authenticated`, tirar `anon`) e as três auxiliares de policy (manter).
- *Dependências:* só o ERP via `service_role` (confirmado no código).
- *Validação:* repetir Q03B/R06 (anon = false); smoke test do ERP: venda PDV, entrada/ajuste/transferência de estoque, importação de produtos, repasse, entrada CRM por webhook, push de estoque da Nuvemshop.
- *Rollback:* `GRANT EXECUTE … TO <papéis>` conforme S02.
- *Observação:* a assinatura precisa ser exata (há sobrecargas de `rpc_stock_entry` e `rpc_stock_adjust`).

**C2 — Retirar `anon` das 46 tabelas.**
- *Ação:* `REVOKE ALL ON TABLE … FROM anon` (e `authenticated` onde não for usado). **Não** tocar ainda em RLS.
- *Dependências:* ERP não usa `anon` nelas. `authenticated` precisa continuar com SELECT em `cashback_config` e nas tabelas do §4.
- *Validação:* F11 retorna vazio; telas de configuração e cashback funcionam; site público de atacado (usa `service_role`) segue normal.
- *Rollback:* `GRANT` conforme S01.

**C3 — Ligar RLS nas tabelas que o ERP lê como `authenticated`** (`cashback_config`, e as que forem lidas pelo navegador) com policy por empresa **antes** de ligar. Tabelas só acessadas via `service_role` podem ter RLS ligado sem policy (padrão já usado em `wholesale_*`).
- *Validação:* ERP navega nas telas afetadas; Q11A sem tabelas sem RLS.
- *Rollback:* `ALTER TABLE … DISABLE ROW LEVEL SECURITY` + remover policies criadas.

**C4 — Substituir as policies `authenticated_full_access` e `USING(true)`** (`stock`, `stock_lots`, `suppliers`, `audit_log`, `marketing_costs`, `categories`, `collections`) por policies por empresa. *Cuidado:* as telas de estoque leem `suppliers`/`stock_locations`/`stock_lots`. *Rollback:* recriar a policy a partir de S03.

**C5 — Schemas de outras aplicações** (K7): decidir com o dono; tocar só se confirmado que não são do ERP e que nenhuma app depende do acesso atual.

**C6 — Default privileges (`ALTER DEFAULT PRIVILEGES`)** para impedir que novas tabelas/funções nasçam abertas. Só depois de C1–C4 e com acordo entre todas as aplicações do projeto.

**C7 — Fila de eventos (K6).** Decisão de negócio primeiro: reprocessar ou descartar os 551 eventos (risco de disparo em massa de mensagens antigas). Depois, agendar `/api/jobs/integrations/run` (pg_cron + pg_net, como o job diário, ou o agendador externo) e definir retenção.
- *Validação:* F04A passa a mostrar `processed` para eventos novos; F04B > 0 entregas.
- *Rollback:* desativar o job.

**C8 — Higiene:** remover/proteger `backup_*_20260408`; debug page; CI; dependências (relatórios anteriores).

## 6. Estado dos blocos de verificação operacional
| Pergunta | Resposta |
|---|---|
| A fila de 551 eventos está parada? | **Sim** — 0 tentativas, 0 entregas, sem outro mecanismo visível (conexões, cron). Eventos novos continuam entrando |
| Jobs necessários agendados e habilitados? | `pg_cron`: só o resumo diário, rodando. Outros jobs (outbox, fanout de estoque, reconcile ML, tokens ML, cashback, refresh de views) **não estão no pg_cron**; podem existir em agendador externo (**F03 e logs do EasyPanel**). O estoque da Nuvemshop sincroniza no ato da venda (inline); o ML processa webhook inline |
| Vendas duplicadas da Nuvemshop? | **Sem evidência** (F05: 0 em 5) |
| Divergências de estoque a investigar | Variações 247, 618 e 56 (F07 pendente); 58 variações sem linha de saldo; `stock` legado |
| Problemas de custo confirmados | Custo zero em 410 itens (canal antigo) e 12 (PDV); custo gravado = custo cadastral; Nuvemshop/legado não isolado |

## 7. Condições para retomar o projeto omnichannel
1. **C1 e C2 concluídos e validados** (nenhuma função de escrita nem tabela de PII acessível a `anon`).
2. **C3/C4** concluídos para as tabelas que o ERP usa; policies por empresa no estoque.
3. **Outbox decidida** (reprocessar/descartar) e runner agendado ou formalmente desativado.
4. **Webhook Nuvemshop verificado** (pedidos desde 18/08?) e plano de idempotência/tenant aprovado antes de ampliar o canal.
5. **Regra de custo** definida.
6. **Snapshot/baseline de schema e lista de migrations aplicadas** registrada.
7. Acesso confirmado ao **gateway/logs** para provar que o fechamento não quebrou consumidores desconhecidos.
8. Só então: famílias de produtos → Nuvemshop (preço/conteúdo/cores) → atacado → ML → Shopee (ordem do relatório complementar).

## 8. Consultas e arquivos
- `docs/sql/diagnostico-seguranca-lote2.sql` (executado, exceto F03).
- `docs/sql/snapshot-permissoes-antes-da-correcao.sql` (**a executar antes de qualquer correção**).
- Pendentes: **F03** (jobs), **F06** (custo zero por mês), **F07** (3 divergências), **F08–F10** (arquivo `diagnostico-banco-complemento.sql`).
