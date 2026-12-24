# Contexto para implementação — Marketplace (Santtorini)

Base: auditoria de 23/12/2026. Detalhes em `AUDITORIA_ERP_MARKETPLACE.md` e `MAPA_TECNICO_ERP_MARKETPLACE.md`. **Nada deve ser implementado sem autorização expressa.**

## Stack
Next.js 14 · TypeScript · Supabase/Postgres · escritas críticas por RPC · servidor usa `service_role` (filtrar `company_id` sempre) · Docker/EasyPanel · Vitest (2.776 ok em 23/12).

## Estado confirmado
- Kits virtuais de composição fixa: completos no código; 0 kits em produção (06/11).
- ML: OAuth, categorias, medidas, validar, publicar, várias ofertas, preço, estoque, pausar, pedidos, cancelamento. Publicação só em conta de teste por padrão. Em 06/11: 4 anúncios, 1 pedido teste.
- Família: `product_color_groups` (13 grupos, 78/648 produtos, 06/11).
- Árvore com trabalho não commitado: cancelamento parcial, widget de família, `productFamilies.ts`.
- Produção sem histórico de migrations.

## Preservar
- IDs, SKUs e variações existentes; cada cor continua produto próprio.
- `rpc_create_sale` como único caminho de venda.
- `stock_balances` como fonte de verdade; `stock` é legado.
- `sale_item_components` como base de reversão.
- `ChannelAdapter` + `channel_listings` (sem segundo hub).

## Invariantes de estoque
1. Saldo ≥ 0; escrita só por RPC (`app.stock_rpc`).
2. Kit nunca tem saldo; disponibilidade = mínimo dos componentes.
3. Kit não contém kit; tipo do produto é imutável; variação de kit tem ≥ 1 componente.
4. Baixa e snapshot na mesma transação; locks ordenados por variação e local.
5. Reversão usa o snapshot, nunca a composição atual.
6. Canal recebe quantidade absoluta; importador de pedido não empurra estoque.
7. Pedido de canal gera no máximo uma venda.

## Reaproveitar
Kits (RPCs, telas), disponibilidade e fila de recálculo, hub de canais, adapter ML, Media Hub, `productFamilies`, `estimateOfferFee`, `resolveSalePrice`, ledger.

## Lacunas reais
Composição dinâmica e regras de cores · reserva/cota por oferta · separação e substituição · geração e publicação em lote · preço com margem · templates de título/descrição · atributos de família · `SALE_FORMAT`/`UNITS_PER_PACK` · GTIN · edição/encerramento de anúncio · etiquetas · devoluções/claims · visitas e Ads.

## Riscos a resolver antes de publicar
1. Permissões `anon` no banco (06/11; revalidar).
2. Venda sem estoque (sem reserva; cada oferta anuncia o total).
3. Jobs sem agendamento versionado.
4. Custo zero/desatualizado.
5. Política de anúncios duplicados.
6. Nuvemshop: custo legado e venda parcial.
7. Exclusão de produto confere estoque na tabela legada (não usar para reorganizar o catálogo).

## Dependências entre módulos
`estoque → disponibilidade → fan-out → anúncios` · `kit → disponibilidade, custo, reversão` · `pedido → mapeamento por anúncio → venda → financeiro/DRE` · `preço automático → custo saneado + tarifa` · `composição dinâmica → reserva → separação → snapshot`.

## Arquivos-chave
| Área | Caminho |
|---|---|
| Venda/kit SQL | `supabase/migrations/2026092310–1300*`, `202609261100*` |
| Kits | `src/services/kits.service.ts`, `src/lib/inventory/`, `src/services/inventory/` |
| Anúncios/pedidos | `src/services/channels/` |
| ML | `src/lib/integrations/mercadolivre/` |
| Contrato de canal | `src/lib/channels/types.ts` |
| Família | `src/services/catalog/productFamilies.ts` |

## Pendências de validação
- Migrations aplicadas e jobs agendados em produção (mapa §9).
- Conta ML: tags `user_product_seller` e multiorigem; elegibilidade a kit virtual.
- Documentação oficial (403 para leitura automática): kits, duplicados, atributos de moda íntima, GTIN.
- Estado das permissões do banco.

## Decisões do negócio em aberto
1. Kit nativo do ML (`/items/kits`) ou item comum com quantidade do ERP?
2. Família = grupo de cor atual, ou entidade com atributos?
3. Sortido: cores fixadas na publicação, na venda ou na separação?
4. Cota/margem de segurança por canal e por oferta.
5. Regra de preço e margem mínima para Clássico e Premium.
