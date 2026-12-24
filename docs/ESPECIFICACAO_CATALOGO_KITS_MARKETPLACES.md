# Famílias, kits comerciais e central de anúncios

Estado em 24/12/2026: **implementado localmente, sem commit, push, deploy ou migration em produção.**
Nenhum anúncio real ou TEST foi publicado e nenhum job foi ativado.

**A entrega não está concluída.** Os kits de produção ("só unidade") ainda não foram recriados, há itens parciais (seção 9) e nada foi homologado no Mercado Livre.

## 1. O problema da tela que só mostrava "unidade"

**Os kits existiram e foram apagados.** Após a migration `202612241000`, produção tinha 705 produtos, 1568 variações, 35 `kit_specs` e 60 componentes. Depois ficaram 670 produtos `standard` e nenhum kit: a diferença é exatamente a dos kits (30 de cor única + 5 sortidos, 2 tamanhos). Sem kit, o gerador só tem unidade.

**Como foram apagados: confirmado pela auditoria de produção.** Os 35 foram criados em 24/12 às 10:31 e excluídos entre 11:19:14 e 11:20:32 (horário de Brasília), um a um, por um mesmo usuário com papel `admin`, pelo "Excluir" do ERP (`DELETE /api/produtos/[id]`). O kit não tem saldo, venda nem é componente, então passava por todas as travas e levava composição e `kit_specs` em cascata. Não sobraram fotos órfãs, itens de atacado anulados nem mapeamentos Nuvemshop dos kits.

Preços que tinham: kit 2 = 19,99; 3 = 29,99; 5 = 49,99; 7 = 69,99; 10 = 99,99. Família 1 (Calcinha Invisible Low), 6 cores + sortido.

**Correção:** kit de família não pode mais ser excluído nem ter variação removida (desative-o). A trava é na aplicação; SQL manual continua podendo apagar.

**Recuperação:** recriar pela matriz da família, depois do deploy. Testado em banco descartável: mesmos SKUs, IDs novos. Nomes e preços editados e ligações de fotos precisam ser conferidos (o diagnóstico lista o que sobrou). Kits que o banco deixou apagar não tinham vendas, anúncios nem itens fiscais (chaves sem cascata; a seção 6 do diagnóstico confirma em produção).

## 2. Arquitetura

| Camada | Onde vive |
|---|---|
| Produto físico | `products` / `product_variations` / `stock_balances` |
| Família | `product_color_groups` |
| Kit comercial (um por quantidade) | **visão derivada** de `kit_specs` agrupada por família × peças |
| Configuração reutilizável | `catalog_profiles` (novo): família × peças × canal |
| Oferta de marketplace | `channel_listing_groups` + itens + `channel_listings` (já existentes) |

**Consolidação sem migração de dados.** Os produtos-kit (quando existem) continuam como registros internos (mesmos IDs, SKUs, componentes, custos, histórico, vínculos e fotos). O ERP passa a apresentá-los como um kit comercial por quantidade. Não há script de movimentação, logo não há o que reverter nos dados existentes.

## 3. Fluxo de operação

0. **Produtos:** um registro por kit comercial (busca também por SKU interno). "Ver registros técnicos" mostra a lista anterior, um por cor.
1. **Produtos → Famílias → família.** Lista "Kits comerciais", um por quantidade.
2. **Criar kits** (mesma tela): tamanhos, quantidades (inclusive outra), cor única, sortido e composições fixas, em um formulário só.
3. **Abrir o kit:** nome, preço no ERP, variações, componentes, disponibilidade, fotos, modelos de texto e preços Clássico/Premium. Fotos: enviar, reaproveitar, ordenar, definir a principal e tirar da galeria (nunca apaga o arquivo).
4. **Gerar anúncios em massa:** quantidades, formatos A–F, tamanhos, tipos; padrões uma vez (família, com ajuste opcional por Kit N): categoria, atributos, motivo de GTIN vazio, tabela de medidas, modelos e fotos; matriz; salvar rascunhos.
5. **Anúncios** (menu): filtrar, expandir, selecionar, pré-visualizar e executar ações em massa.

## 4. Reutilizado e novo

**Reutilizado:** gerador de matriz de kits, publicador agrupado, `channel_listings`, adapter do Mercado Livre, cálculo de disponibilidade, fan-out de estoque, pedidos e baixa por componentes. Não há segundo sistema de anúncios nem segundo importador de pedidos.

**Novo:** `catalog_profiles`, planejador de ofertas, serviço de ofertas em massa, tela do kit comercial, gerador e central.

## 5. Arquivos

Novos:
- `src/lib/catalog/offerPlanner.ts`, `src/lib/api/json.ts`
- `src/services/catalog/catalogCommercial.service.ts`, `src/services/channels/catalogOffers.service.ts`
- `src/services/channels/catalogCommercial.e2e.test.ts`
- `src/app/api/catalog/**`
- `src/app/(dashboard)/anuncios/**`, `.../produtos/familias/[id]/gerar/**`, `.../kits/[pieces]/**`
- `supabase/migrations/202612251000_catalog_commercial.sql`
- `supabase/checks/202612251000_{pre,post,rollback}.sql`, `diagnostico_kits_na_tela.sql`, `diagnostico_kits_ausentes.sql`
- `.../anunciar/SizeChartPicker.tsx`, `.../gerar/FamilyDefaults.tsx`, `.../kits/[pieces]/KitGallery.tsx`, `src/lib/channels/grouping.photos.test.ts`

Alterados: `grouping.ts`, `channels/types.ts`, adapter e simulador do Mercado Livre, `listings.service.ts`, `listingGroups.service.ts` (e teste), `channels/groups/schema.ts`, `GroupPublisher.tsx`, lista de Produtos (`adminList.ts`, `products-table.tsx`, `page.tsx`), `catalog-listings.tsx`, páginas da família e de oferta individual, `nav-config.ts`.

Mudanças de comportamento: rascunho novo recebe descrição inicial só com dados cadastrados; fotos padrão da família complementam as da cor (na oferta manual, fotos comuns continuam substituindo); anúncio encerrado deixa de ser sincronizado; aviso do canal não conta como erro.

## 6. Migration 202612251000

Aditiva: cria `catalog_profiles` (RLS; sem acesso para `anon`/`authenticated`), aceita a modalidade `combined` e rascunho sem conta para canais sem adapter (Mercado Livre continua exigindo conta).

Os pedidos complementares **não alteraram a migration nem os SQLs de pré, pós e reversão** (só JSON em colunas `config` e o status `closed`, que já existia). A pré-validação enviada de produção veio com todos os requisitos atendidos; rode-a de novo na hora de aplicar.

Ensaiada em banco descartável: aplicada duas vezes; contagens e hashes de produtos, variações, componentes, `kit_specs`, saldos, anúncios e ofertas idênticos antes e depois; reversão volta ao estado anterior e **aborta** se existir rascunho que só o schema novo aceita.

**Ordem em produção (só com autorização):** pré → migration → pós → deploy.
**Compatibilidade:** o código publicado hoje convive com o schema novo, desde que ainda não existam rascunhos `combined` ou sem conta (só o código novo os cria). Para voltar atrás: publicar o código anterior, excluir esses rascunhos e rodar o rollback. Os padrões salvos em `catalog_profiles` se perdem na reversão.

## 7. Testes

| Verificação | Resultado |
|---|---|
| `vitest run` | 2817 passaram, 21 pulados (o 21º é o novo cenário de exclusão, rodado à parte) |
| `tsc --noEmit` / `next build` | sem erros / compilou |
| `catalogCommercial.e2e` (PostgreSQL descartável, Mercado Livre simulado) | 9/9 (inclui exclusão e recriação dos kits) |
| `groupedListings.e2e` com a migration nova | 4/4 |
| `import.e2e` | **não validado**: 1 passou, 1 pulado, 6 falham porque o CSV de 27 linhas que o teste espera não está no repositório (rodei com o CSV mínimo) |

**Os pulados.** Antes eram 8 (`import.e2e`, já existiam). Os 10 a mais eram 4 de `groupedListings.e2e` (entraram no commit 9945a50) e 6 de `catalogCommercial.e2e` (novos). Agora são 20 porque acrescentei 2 cenários. Todos são pulados só por falta das variáveis de banco descartável. Nenhum teste existente foi desativado: a única mudança em teste antigo é um método a mais no repositório falso de `listingGroups.service.test.ts`.

Os testes de ponta a ponta dependem de massa de dados e harness que **não estão no repositório**.

## 8. Homologação no navegador (local, Mercado Livre simulado, dados fictícios)

Parte dos cliques foi feita por script na própria página.

| Passo | Resultado | Captura |
|---|---|---|
| 1. Kit 3 como um único cadastro em Produtos | Passou | 12 |
| 2. Fotos: envio, reaproveitamento, principal, ordem, remoção, persistência | Passou | 13 |
| 2. Variações (preço, ativa) | Listagem vista; edição coberta por teste | 02 |
| 3. Padrões da família com tabela de medidas | Passou | 14 |
| 4–5. Unidade e kits 2, 3, 5, 7, 10: todas as cores, por cor, neutras, sortido | Passou | 15 |
| 6. Clássico e Premium separados | Passou | 16 |
| 7. Rascunhos persistidos (58) | Passou | 15, 16 |
| 8. Preço e descrição em massa | Passou | — |
| 9. Publicar no simulador (24 variações) | Passou, com aviso de tamanho do simulador (tabela P/M/G × tamanhos P/M e G/GG) | — |
| 10. Individual: pausar, reativar, sincronizar, encerrar | Passou | 17 |
| 10. Em massa: preço, descrição, fotos, atributo, pausar, reativar, sincronizar, reprocessar | Passou; título recusado com o motivo | 18 |

Não verificado na tela: composição fixa nesta rodada (vista antes, capturas 03 e 04), fotos padrão da família, ajuste por Kit N, oferta individual já preenchida com os padrões, filtro agrupado na página da família e largura de celular das telas alteradas agora.

Cenários que só têm teste automatizado: estoque compartilhado [10,5,3,2,1,1] → [3,1,1,0,0,0], pedido sortido com cancelamento, falhas parciais e retentativa.

Capturas em [`docs/capturas-catalogo/`](capturas-catalogo/).

## 9. Rastreabilidade

**H** implementado e conferido localmente · **E** implementado, depende do canal real · **P** parcial · **N** não implementado.

| § | Requisito | Estado | Observação |
|---|---|---|---|
| 4–5 | Um kit comercial por quantidade, preservando registros | H | Produtos, família, gerador, central e filtro de vinculados. PDV, importação, histórico e financeiro não foram alterados |
| 6 | Criação em massa de quantidades e variações | H | O botão ainda diz "Criar 8 kits" (conta registros internos) |
| 7 | Cor única, sortido e fixas | H | |
| 8 | Interface por quantidade, desktop e celular | H | Celular não reconferido nesta rodada |
| 9 | Galeria centralizada | H | Principal/ordem por cor ou composição, não por tamanho |
| 10 | Central de anúncios | E | |
| 11 | Gerador em massa, A–F; geração individual | E | |
| 12 | Clássico e Premium independentes | E | |
| 13 | Padrões por família × canal | **P** | Logística só via atributos que a categoria expõe (nada de frete/garantia); GTIN é por variação, na oferta; material só se a categoria tiver |
| 14 | Títulos e descrições automáticos e editáveis | H | Sem variável "características" |
| 15 | Preços por canal, tipo, oferta e variação | E | |
| 16 | Listagem, filtros, busca | **P** | Sem filtro por conta (há uma só); 50 ofertas por ação |
| 17 | Operações em anúncios | E / **P** | Ver seção 10. Título só no modelo antigo |
| 18 | Estoque compartilhado, sem reserva nem cotas | E | Depende do job (seção 11) |
| 19 | Pedido de kit: identidade, componentes, CMV | H | `groupedListings.e2e`; componentes exibidos em Vendas |
| 20 | Replicar para outros canais, edição independente | E | Só o Mercado Livre publica; os demais ficam em rascunho |
| 21 | Agrupamento no Mercado Livre | E | Confirmado só no simulador |
| 22 | Investigar "só unidade" | **P** | Causa confirmada: kits excluídos pelo ERP (seção 1). Falta recriá-los após o deploy |
| 27 | Sincronização em produção | **N** | Nada ativado |

Reativação após reposição preservando pausa manual e quantidade anunciada integral (sem cotas): já existiam e têm teste (`listings.test.ts`, `listings.service.test.ts`, `kitMultichannel.test.ts`).

## 10. Operações em anúncios publicados

| Operação | Como | Base |
|---|---|---|
| Pausar, reativar, preço, estoque | já existia | |
| Encerrar (definitivo) | `PUT /items/{id}` `status: closed` | documentação, lida só por trechos de busca |
| Descrição | `PUT /items/{id}/description?api_version=2` | idem |
| Fotos e atributos | `PUT /items/{id}` | idem; no modelo User Products a mudança se propaga aos itens do mesmo produto, com atraso |
| Título | só conta no modelo antigo | no modelo atual o canal gera o título; alterar o nome de família não está confirmado |
| Cor, tamanho, SKU, GTIN | bloqueados | identificam a variação |

As páginas de documentação recusaram leitura automática (403). Fontes a conferir manualmente: [sincronização de anúncios](https://developers.mercadolivre.com.br/en_us/products-sync-listings), [descrição](https://developers.mercadolibre.com.ar/es_ar/api-docs-es/descripcion-de-articulos), [User Products](https://developers.mercadolibre.com.co/en_us/user-products).

Outras limitações: aceitação de categoria, atributos e agrupamento não validados no canal real; contas reais bloqueadas sem `CHANNEL_LISTINGS_ALLOW_REAL_ACCOUNTS=true`; não há promessa de zero venda acima do estoque.

## 11. Pendências de produção

**Homologação externa (com autorização):** uma oferta em conta TEST, conferir agrupamento e seleção de cor/tamanho, um pedido sortido e seu cancelamento.

**Ativar a atualização de estoque (procedimento controlado):**
1. Só leitura: contar o que está na fila.
   ```sql
   SELECT count(*) FROM stock_availability_changes;
   SELECT count(*) FROM channel_listings WHERE stock_sync_pending;
   ```
2. O job envia o **saldo atual**, não os eventos antigos, mas escreve na loja Nuvemshop real e nos anúncios. Decidir sobre a fila antes de ligar.
3. Com autorização, uma chamada manual: `POST /api/jobs/stock-availability/run` com `Authorization: Bearer <CRON_SECRET>`; conferir o retorno (`nuvemshopPushed`, `listingsSynced`, `errors`).
4. Só então agendar (sugestão: a cada 1–5 min) e observar os erros.
