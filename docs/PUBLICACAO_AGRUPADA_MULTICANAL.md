# Publicação agrupada de famílias e kits (multicanal)

Situação em 24/12/2026: implementado e validado **localmente**. Sem commit, deploy, migration em produção ou anúncio real/TEST.

## Arquitetura

```
Família → agrupamento comercial (channel_listing_groups + _items)
        → publishListings (núcleo existente: lease, idempotência, validação, reconciliação)
        → ChannelAdapter (Mercado Livre) → channel_listings (1 linha por variação × oferta)
```

- O agrupamento é só configuração: referencia variações existentes. Não cria produto, kit, saldo, reserva nem movimento.
- O status de cada combinação é derivado de `channel_listings`; o agrupamento guarda apenas o último erro.
- "Agrupado" só é declarado quando o canal devolve o **mesmo `family_id`** para todos os itens. Ids diferentes = "canal NÃO agrupou"; sem id = "não confirmado". Nada é excluído no canal.
- A camada é genérica no modelo de dados; a publicação agrupada está habilitada só para o Mercado Livre (User Products). Nenhum adapter novo.

## O que foi implementado

- Tela `/produtos/familias/[id]/anunciar` (botão "Criar anúncios agrupados" na família; atalho na integração do Mercado Livre).
- Peças (1 = unidade, ou kit N), modalidade (unidade, cor única, fixo, sortido), cores/composições e tamanhos com seleção em massa.
- Agrupado, separado por cor/composição, ou só cores escolhidas. Sortido nunca promete cor (nome e atributo são recusados).
- Dados comuns informados uma vez; ajuste por cor, por tamanho e por combinação (preço, cor, tamanho, GTIN).
- Fotos: escolhe e ordena fotos já cadastradas (produtos, componentes, kits) sem copiar; envio de foto no próprio kit pela mesma tela; cada foto aparece como "Kit N" ou "Unidade". Foto de unidade como principal de kit exige confirmação.
- Teto de quantidade aplicado **já na criação** do anúncio e mantido pelo fan-out. É limite comercial, não garantia contra venda simultânea.
- Pré-visualização com bloqueios por combinação (estoque zero, sem foto, atributo/tabela de medidas, anúncio duplicado) e do agrupamento (nome com cor/tamanho, conta real bloqueada, conta legada).
- Publicação confirmada, em lotes de 3; falha parcial e nova tentativa sem recriar; resposta perdida é reconciliada por SKU.
- Botão "Conferir agrupamento no canal" (somente leitura no canal).

## Fluxo operacional

1. Família → **Criar anúncios agrupados**.
2. Escolher peças, modalidade, forma de agrupar, cores e tamanhos.
3. Sugerir categoria; informar nome genérico (sem cor/tamanho), tipo (Clássico/Premium), preço, teto, descrição, atributos, tabela de medidas.
4. Conferir/selecionar fotos.
5. **Salvar e pré-visualizar**, resolver os bloqueios, marcar a confirmação e **Publicar**.
6. Conferir o selo de agrupamento. Pausar, preço e sincronização continuam no produto ("Canais de venda").

Depois de publicar: peças, modalidade, forma de agrupar, tipo de anúncio e nome não mudam (crie outro agrupamento). Alterar preço aqui não atualiza anúncio já publicado.

## Mercado Livre: o que a documentação diz e o que falta confirmar

As páginas oficiais recusaram leitura direta (HTTP 403); o abaixo vem de trechos retornados por busca:

- User Products: cada variação é um item (`POST /items`) com `family_name` comum, sem `title` e sem `variations`; cor/tamanho vão em atributos. ([Preço por variação](https://developers.mercadolivre.com.br/pt_br/preco-variacao), [Price per variation](https://developers.mercadolibre.com.ar/en_us/price-per-variation))
- Cada item tem `user_product_id`; o `family_id` é lido em `GET /user-products/{id}` e é calculado pelo ML.
- Cada User Product pode ter preço e tipo de anúncio próprios.
- Moda: `SIZE_GRID_ID` + `SIZE_GRID_ROW_ID` ([Gerenciar tabela de medidas](https://developers.mercadolivre.com.br/pt_br/gerenciar-tabela-de-medida)).

**Não confirmado** (só a conta TEST responde): quais atributos o ML exige iguais para formar a família; regras e atributos obrigatórios reais da MLB4954; se P/M e G/GG são aceitos como linhas da tabela; se o `family_id` já vem na criação ou só depois (use "Conferir agrupamento").

## Limitações

- **Modelo legado (item com `variations`) não implementado**: a tela bloqueia e orienta a publicar individualmente. Implementá-lo exige mudar adapter, sincronização de estoque e pausa por variação.
- Shopee/Nuvemshop/Amazon/TikTok: sem agrupamento.
- Peso/dimensões: o adapter do ML não os envia; se a categoria pedir atributos de embalagem, preencha nos atributos comuns. Nada é multiplicado por quantidade de peças. O cadastro no produto depende da migration `202609281100`, **não aplicada** em produção (o agrupamento não depende dela).
- Um agrupamento criado numa conta não migra para outra.
- O estoque nos anúncios só se atualiza com o job `/api/jobs/stock-availability/run` ativo (não ativado nesta etapa) ou sincronização manual.

## Arquivos

Novos: `src/lib/channels/grouping.ts`, `src/services/channels/listingGroups.service.ts` (+ teste), `src/app/api/channels/groups/**`, `src/app/(dashboard)/produtos/familias/[id]/anunciar/**`, `supabase/migrations/202612241000_channel_listing_groups.sql`, `supabase/tests/channel_listing_groups.test.sql`.

Alterados:
- `listings.service.ts`: fotos escolhidas e teto por variação; teto gravado passa a valer também ao republicar pelo painel do produto.
- `familyCatalog.service.ts`: cor e ativo nas variações de kit.
- `channels/types.ts` e `mercadolivre/adapter.ts`: `resolveGroupId`.
- `channel-listings-panel.tsx`: exporta dois componentes.
- `fakeMlMarket.testutil.ts`: agrupamento por nome (opcional).
- Página da família e da integração: link.

## Migration

`202612241000_channel_listing_groups.sql`: duas tabelas, triggers de isolamento por empresa, acesso só `service_role`. Aditiva, reaplicável. Depende de `202612231000` (já em produção). Sem ela, só as telas novas falham com aviso; o restante do ERP não muda. **Aplicar antes do deploy.**

Antes: `supabase/checks/202612241000_pre.sql`. Depois: `..._post.sql`. Reversão: `..._rollback.sql`. A migration usa `lock_timeout` de 5 s. Aplicar antes do deploy. `202609281100` não é necessária.

## Testes

| O quê | Como | Resultado |
|---|---|---|
| Suíte completa | `vitest run` | 2810 passaram, 8 ignorados (já eram) |
| Tipos e build | `tsc --noEmit`, `next build` | sem erros |
| Migration | PostgreSQL 17 descartável, aplicada 2× + teste SQL | OK |
| Cenários do agrupamento | adapter real do ML contra simulador | 18 testes |
| Navegador | ERP local + banco descartável + ML simulado, kit 3, 5 cores × P/M | 8 publicados, 2 retidos sem foto, completados depois; 10/10 agrupados; estoque e movimentos inalterados |

Pedido → estoque: coberto por `groupedListings.e2e.test.ts` (serviços e RPCs reais em banco descartável, só o Mercado Livre simulado): baixa exata, reprocessamento sem nova baixa, cancelamento integral, kit sortido e kits dependentes conferidos anúncio a anúncio. O teste é pulado sem as variáveis `E2E_*` e precisa de uma carga de dados local que não está no repositório. Separado por cor com cores escolhidas foi percorrido no navegador. Não percorridos no navegador: tabela de medidas e envio de foto.

## Homologação pendente (conta TEST, exige sua autorização)

1. Aplicar a migration e publicar o código.
2. Conectar usuário TEST; confirmar que a conta é User Products.
3. MLB4954: tabela de medidas com P/M e G/GG, atributos obrigatórios.
4. Publicar 2 cores × 2 tamanhos; conferir o `family_id` e a página do anúncio (seletores de cor e tamanho).
5. Comprar com comprador TEST: pedido na variação certa, baixa das peças, demais ofertas atualizadas.
6. Só então ampliar para as seis cores.

Conta real segue bloqueada até `CHANNEL_LISTINGS_ALLOW_REAL_ACCOUNTS=true`.

## Riscos

- O ML pode não agrupar mesmo com nomes iguais; o sistema acusa, mas os anúncios criados permanecem (encerrar é manual).
- Kits novos sem foto própria ficam bloqueados até receberem foto.
- Publicar sem o job de estoque ativo deixa quantidades desatualizadas após vendas na loja: risco de vender o que não há.
