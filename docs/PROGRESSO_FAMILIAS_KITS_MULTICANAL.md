# Progresso — Famílias, kits virtuais e catálogo multicanal

Atualizado em 23/12 após a revisão técnica. **Tudo local**: sem commit, push, deploy, migration em produção,
publicação, dado real ou job ativado. Aguardando autorização para a homologação.

## Modelo de estoque (confirmado por teste)
Fonte única `stock_balances`. Kit não tem saldo, não reserva nem divide peças; cada oferta mostra a disponibilidade
teórica sobre as mesmas peças. Só venda, cancelamento, devolução ou movimentação de estoque mudam o saldo.
O limite por anúncio é só um teto de exposição. Exemplo das 10 calcinhas: 10/5/3/2/2/1/1/1 → vende 2× kit 3 → 4 →
vende 1 unidade → 3 (unitário 3, kit 2 = 1, kit 3 = 1, demais 0); reposição recompõe.

## Problemas encontrados na revisão e correções
1. Vários sortidos no mesmo pedido eram alocados em sequência e podiam ser recusados com estoque suficiente →
   alocador conjunto e exato (`fn_mix_feasible_multi` / `fn_mix_plan_multi` / `fn_mix_allocate_order`): por kit, máximo
   da cor de maior saldo que ainda mantém o restante viável. N kits no pedido = N vendas seguidas, quando isso é possível.
2. A expansão de dependentes usada no envio direto à Nuvemshop ignorava sortidos (não têm componente fixo) →
   `getAffectedSellableVariationIds` passa a incluir os sortidos da família.
3. Não havia filtros de anúncios. **O ERP não tem tela global de anúncios**: a seção "Anúncios vinculados" (com
   família, produto/kit, modalidade e peças, e colunas disponível/limite/anunciável/publicado) está em
   `/produtos/familias` e `/produtos/familias/[id]`.
4. Criação da matriz sem confirmação; lista de famílias sem estado de carregamento; cabeçalho apertado no celular;
   filtros esticados → corrigidos.
5. Mensagem da troca parcial de sortido agora orienta o tratamento manual.

## Regra nova a conhecer
Estoque de segurança: num mesmo pedido, em cada cor vale a **maior** reserva entre os sortidos que podem usá-la.

## Arquivos (desta entrega)
- Migration `supabase/migrations/202612231000_family_kits_catalog.sql`
- `src/lib/kits/{matrix,listingFilters}.ts`; `src/services/catalog/{familyCatalog,catalogListings}.service.ts`;
  `src/services/inventory/{availability.service,saleComponents}.ts`; `src/services/channels/listings.service.ts`;
  `src/services/wholesale/colorGroups.ts`
- API: `familias/[id]/matriz`, `produtos/kits/[id]/regras`, `produtos/kits/variacoes/[variationId]/simulacao`,
  `channels/listings/[id]/limite`
- Telas: `produtos/familias/**`, `produtos/page.tsx`, `produtos/[id]/page.tsx`, `vendas/[id]/page.tsx`,
  `vendas/marketplace/page.tsx`, `ColorGroupsManager.tsx`, `components/produtos/mix-kit-panel.tsx`,
  `components/channels/{catalog-listings,channel-listings-panel}.tsx`
- Testes: `supabase/tests/family_kits*.{sql,sh}`, `*.test.ts(x)` ao lado dos módulos
- `docs/sql/familias-kits-{pre,pos}-validacao.sql`

A árvore também tem alterações anteriores não commitadas (cancelamento parcial, widget de famílias etc.), preservadas.
Alguns arquivos acima misturam as duas coisas: separar no commit.

## Testes executados
- `vitest run`: 2.792 passaram, 8 ignorados (e2e de importação, opcional). `tsc` e `next build`: sem erros.
- SQL (Postgres 17 descartável), todos os `supabase/tests/*.test.sql` antes e depois da migration: únicas diferenças
  são `family_kits` e `family_kits_stock`, que passam. 15 arquivos falham **igualmente sem** a migration (fixtures
  ausentes, dados esperados ou grants do baseline local); não foram corrigidos.
- Concorrência: os 4 `.sh` passaram (inclui pedido multi-kit × multi-kit e venda física × multi-kit).
- Alocador: 7.500 casos aleatórios contra força bruta, 0 divergências; 100 kits num pedido em ~50 ms,
  caso fragmentado (6 perfis, 12 cores) em ~0,5 s.
- Navegador, ambiente descartável (Postgres + PostgREST + autenticação mínima local): login, famílias, matriz de
  18 kits sem movimentar estoque, simulação, limite por anúncio, venda com 3 sortidos pela API (15 peças),
  composição na venda, cancelamento devolvendo 270/270, celular.
- Lint: não configurado. Storage, Realtime, RLS real e integrações externas não existem no ambiente local.

## Exposição entre anúncios
A integridade física é garantida (transação + lock; pedido sem peça vai para atenção manual). **Overselling no
marketplace não é impossível**: há a janela entre a venda e o envio da nova quantidade.
- Bloqueador: sem o job `/api/jobs/stock-availability/run` agendado, anúncios do Mercado Livre não se atualizam
  (a Nuvemshop recebe envio direto após venda). Envio automático à Shopee não existe (fase futura).
- O limite por anúncio não protege globalmente, não vale para a Nuvemshop e só pode ser definido **depois** de
  publicar (o anúncio novo sai com a quantidade cheia).
- Proposta mínima para operação inicial (não implementada, sem movimentar estoque): (a) job a cada 1 min;
  (b) envio imediato ao Mercado Livre após venda; (c) campo de limite no formulário de publicação;
  (d) começar com poucos anúncios e limite baixo.

## Limitações restantes
- Troca parcial de sortidos com composições diferentes e cancelamento parcial de qualquer kit: bloqueados, tratar
  manualmente.
- Alocador cresce exponencialmente só com muitas cores **e** muitos perfis de exclusão diferentes no mesmo pedido.
- Cancelamento integral: a reversão no financeiro segue a regra existente (DRE considera o status da venda).

## Migrations — ordem de aplicação
Não presumir nada aplicado: rodar `familias-kits-pre-validacao.sql`. Aplicar somente o que faltar, nesta ordem:
1. 202609231000 → 1100 → 1200 → 1300 (kits)
2. 202609241000, 202609251000, 202609260900, 202609261000, 202609261100 (canais e pedidos)
3. 202610091300 (famílias)
4. **202612231000** (por último), depois `familias-kits-pos-validacao.sql`
5. Só então o deploy do código.

Conferir também as demais pendentes do repositório (202609271000, 202609281000/1100, 202610*, 202611*) conforme o
que o código a publicar exigir. **Nunca reaplicar** 202609231000 ou 202609261100 depois da 202612231000: elas
devolvem versões antigas das funções. Backup e definições atuais das funções (consulta 2) antes; reversão em `docs/sql/familias-kits-reversao.sql`
(só antes de existir kit de família ou venda de sortido).

## Pré-aplicação em produção (23/12)
Pré-validação rodada pelo usuário: 7 dependências ok; os 5 hashes são idênticos aos da base usada; 1.440 saldos /
3.978 peças. Corrigido antes de aplicar: os gatilhos `fn_kit_variation_requires_components` e
`fn_block_components_on_mixed_kit` passam a `SECURITY DEFINER` (usuário logado gravando variação recebia
`permission denied`). SHA-256 da migration a aplicar: `e05f986c38698c99a16966fc4f715f45f366f707db26c762b3e70c915151e12b`.

**202612231000 aplicada em produção pelo usuário em 23/12**; pós-validação 8/8 ok, estoque inalterado
(1.440 / 3.978). Código ainda sem commit/deploy. Onde este relatório diz "nada em produção", vale este parágrafo.

**202612231100 (leitura pública da DRE revogada) aplicada em produção em 23/12**: anon e authenticated sem leitura,
servidor com leitura. Não reaplicar.

Preparação do deploy (dependências, arquivos, roteiro): `docs/DEPLOY_FAMILIAS_KITS.md`.

## Bloqueadores de produção
Permissões `anon` pendentes; jobs/filas parados; exposição entre canais (acima); validar no Mercado Livre como
representar cores sortidas.

## Roteiro de homologação (ambiente de homologação, após autorização)
1. Pré-validação → migrations → pós-validação; anotar o total de peças.
2. Agrupar Invisible Low; conferir a grade cor × tamanho.
3. Gerar kits 2–10 (cor única, sortido, um fixo); total de peças inalterado; repetir → "já existe".
4. Simular sortidos; excluir uma cor; testar estoque de segurança.
5. Vender no PDV: unidade, kit fixo, vários sortidos; conferir "Saiu do estoque".
6. Cancelar uma venda; conferir saldos, DRE e cashback.
7. Vincular um kit a anúncio TEST; definir limite; rodar o job manualmente; conferir disponível × publicado.
8. Zerar e repor uma cor; anúncio pausado manualmente continua pausado.
9. Nuvemshop: widget de cores e estoque de um produto da família.

## Depende da conta real do Mercado Livre
Aceitação de kit sortido (categoria MLB4954, `PANTIES_NUMBER_BY_PACK`, representação de cor); comportamento com
quantidade 0 e reativação por reposição; pedido real de kit e de múltiplas ofertas; tarifas.
