# Deploy — famílias, kits e alterações acumuladas (preparado em 23/12; nada commitado)

## Dependências de banco
Rodar `docs/sql/deploy-dependencias-pre-check.sql`. Toda linha `obrigatoria = true` precisa de `ok = true`.
`202611231000/1100` (cancelamento parcial e DRE) são **opcionais**: sem elas o botão "Cancelar itens" não aparece.
Não aplicar junto deste deploy. Se um dia forem aplicadas: uma transação por arquivo (elas não têm BEGIN/COMMIT;
a 1100 derruba e recria `vw_dre_mensal`), depois de `docs/sql/diagnostico-cancelamento-parcial.sql`.

`202609281000` (Shopee) e `202609281100` (peso/medidas) **não estão em produção** e não são exigidas por este
deploy: o código já publicado desde 28/09 lê sem elas. Sem a primeira, conectar a Shopee falha; sem a segunda,
salvar um produto com peso/medidas preenchidos falha.

**Segurança (resolvido):** `anon` lia `vw_dre_mensal`. `202612231100` **aplicada em produção pelo usuário em 23/12**;
pós-validação: anon não lê, authenticated não lê, servidor lê.

## O que vai junto
1. Famílias e kits (migration já aplicada).
2. Cancelamento parcial de itens — fica inativo sem a 202611231000.
3. "Outras cores" na Nuvemshop — **cria endpoint público** `/api/public/familia` (cores, nomes, URLs, miniaturas);
   o widget só aparece na loja se o trecho for colocado no tema. `FAMILY_WIDGET_ALLOWED_ORIGINS` é opcional.
4. Ajustes na tela de agrupamento de cores.

## Fora do commit
`.claude/`, `scripts/focus-nfe-consulta-container.mjs`, todos os demais `docs/` (auditorias com números do negócio,
diagnósticos, correções de venda). Varredura dos arquivos incluídos: nenhuma chave, senha, URL de banco, CPF ou
e-mail pessoal encontrado.

## Comando de staging (após autorização)
```bash
git add src supabase/migrations/202611231000_sale_partial_cancellation.sql supabase/migrations/202611231100_vw_dre_mensal_sale_adjustments.sql supabase/migrations/202612231000_family_kits_catalog.sql supabase/migrations/202612231100_revoke_public_read_vw_dre_mensal.sql supabase/tests/family_kits.test.sql supabase/tests/family_kits_stock.test.sql supabase/tests/family_kits.concurrency.sh docs/DEPLOY_FAMILIAS_KITS.md docs/PROGRESSO_FAMILIAS_KITS_MULTICANAL.md docs/PLANO_FAMILIAS_KITS_MULTICANAL.md docs/nuvemshop/outras-cores.md docs/sql/familias-kits-pre-validacao.sql docs/sql/familias-kits-pos-validacao.sql docs/sql/familias-kits-reversao.sql docs/sql/deploy-dependencias-pre-check.sql
```

## Parecer: GO
23/12: dependências obrigatórias ok em produção; cópia limpa do `main` + os 74 arquivos passa em `tsc` e
`next build`; rotas e páginas novas exigem login (exceto o widget público, intencional).
Pendente antes do push: confirmar se `main` publica automaticamente.

## Homologação após o deploy
Os dados são reais: kits criados são produtos ativos (fora do site de atacado) e vendas entram no financeiro.
Anote o total de peças antes: `SELECT sum(quantity) FROM stock_balances;`

1. **PDV:** venda comum de 1 peça **sem documento fiscal** (com NFC-e autorizada o ERP não cancela). Conferir baixa,
   financeiro e cashback; cancelar e conferir o retorno.
2. **Famílias:** Produtos → Famílias → Organizar; criar a família de um modelo.
3. **Associação:** vincular os produtos de cada cor; conferir a grade cor × tamanho.
4. **Matriz:** começar pequena (kit 3, um tamanho ou duas cores); pré-visualizar antes de criar.
5. **Fixos e sortidos:** um kit de cor única, um fixo e um sortido; gerar de novo deve indicar "já existe".
6. **Estoque preservado:** repetir o SELECT — mesmo total.
7. **Simulação:** abrir o sortido → "Simular com o estoque atual".
8. **Prioridade:** a cor de maior saldo aparece primeiro, respeitando mínimo de cores e máximo por cor.
9. **Disponibilidade compartilhada:** anotar os disponíveis de unitário, kits e sortido; vender 1 kit sortido no PDV
   (sem documento fiscal); conferir "Saiu do estoque" e a queda nos disponíveis; cancelar e conferir a volta.
10. **Anúncios:** não há "vincular anúncio existente"; a ligação é feita publicando. **Não executar** sem autorização
    e conta TEST do Mercado Livre (o servidor bloqueia conta real). Conferir só a tela e os filtros.
11. **Nuvemshop:** salvar o estoque de um produto da família e conferir na loja.
