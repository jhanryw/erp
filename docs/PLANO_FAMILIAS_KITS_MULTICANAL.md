# Plano — Famílias, kits virtuais e catálogo comercial multicanal

## Decisões técnicas
- **Família** = `product_color_groups` + `products.color_group_id` (sem estrutura nova). Kit nunca é membro de família.
- **Kit de família** = produto `product_kind='kit'` + 1 linha em `kit_specs` (família, modalidade, peças, regras, `signature` única → geração idempotente).
- **Cor única / fixa**: composição estática em `product_kit_components` (fluxo atual, sem mudança).
- **Sortido**: sem componentes; candidatos derivados da família + tamanho na hora. Composição escolhida dentro de `rpc_create_sale`, sob lock.
- **Algoritmo** (`highest_available_stock_first`): por kit, enche com a cor de maior estoque respeitando máx./mín.; se isso inviabilizar os kits seguintes, usa distribuição construtiva. Capacidade exata: maior K com `Σmin(s,K·M) ≥ K·n` e `Σmin(s,K) ≥ K·mín`.
- **Snapshot**: `sale_item_components` ganha `kit_unit_index` (0 = composição fixa; 1..N = cada kit sortido vendido).
- **Canal**: vínculo continua em `channel_listings`; novo `max_quantity` opcional por oferta (teto anunciado, não movimenta estoque).

## Migration
`supabase/migrations/202612231000_family_kits_catalog.sql` — aditiva. **Não aplicada em produção.**

## Fora do escopo (bloqueadores antes de ativar em produção)
Permissões `anon` no banco · filas/jobs parados · reserva/cota entre canais · representação de sortido no Mercado Livre (validação externa).
