/**
 * Publicação AGRUPADA de famílias e kits.
 *
 * Camada fina sobre o núcleo existente: cada combinação é publicada por
 * `publishListings` (mesmo lease, idempotência, validação e reconciliação da
 * publicação individual). Aqui ficam só a seleção comercial, a pré-validação
 * e a conferência de que o canal de fato agrupou.
 *
 * Nada aqui move, reserva ou divide estoque.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import type { ChannelAttributeValue } from '@/lib/channels/types'
import {
  attributesForItem, buildCombinations, containsTerm, emptyConfig, familyNameFor, groupingState, partitionKeyOf,
  picturesForItem, validateFamilyNames, effectivePictureConfig, freezePublishedPictures,
  type GroupCandidate, type GroupConfig, type GroupingState, type GroupMode, type GroupModality, type GroupPhoto, type ItemState,
} from '@/lib/channels/grouping'
import { suggestAttributeValues, validatePictureUrls } from '@/lib/integrations/mercadolivre/listingPayload'
import { checkConditionalAttributes, getCategoryAttributes, getCategoryDetails, type AttributeDefinition } from '@/lib/integrations/mercadolivre/catalog'
import { detectSizeGrid } from '@/lib/integrations/mercadolivre/sizeCharts'
import { MAIN_COLOR, resolveMainColor } from '@/lib/integrations/mercadolivre/mainColor'
import { applyKitAttributes, IS_KIT_ATTRIBUTE, PACK_ATTRIBUTE } from '@/lib/integrations/mercadolivre/kitAttributes'
import { rowBelongsToChart } from '@/lib/channels/sizeRows'
import { resolveProductShippingDimensions } from '@/services/catalog/shippingDimensions'
import { loadEntityPictures, type ProductPicture } from '@/services/catalog/productPictures'
import { loadFamilyCatalog } from '@/services/catalog/familyCatalog.service'
import {
  ListingError, assertAccountCanList, assertPublishAllowed, normalizeOfferKey, publishListings, resolveDeps,
  type ChannelContext, type ListingRow, type ListingsServiceDeps, type ProductSource, type PublishOutcome,
} from './listings.service'

export interface GroupRow {
  id: number
  company_id: number
  /** null = rascunho para um canal sem conta/adapter (não publicável). */
  integration_id: number | null
  provider: string
  family_id: number
  name: string
  modality: GroupModality
  pieces: number
  mode: GroupMode
  config: GroupConfig
}

export interface GroupItemRow {
  id: number
  group_id: number
  company_id: number
  product_id: number
  product_variation_id: number
  option_key: string
  size_id: number | null
  channel_listing_id: number | null
  last_error: string | null
  last_attempt_at: string | null
}

export type NewGroupItem = Pick<GroupItemRow, 'product_id' | 'product_variation_id' | 'option_key' | 'size_id'>

export interface GroupsRepo {
  create(row: Omit<GroupRow, 'id'>, userId: string): Promise<GroupRow>
  get(companyId: number, id: number): Promise<GroupRow | null>
  list(companyId: number, familyId: number): Promise<GroupRow[]>
  listAll(companyId: number): Promise<GroupRow[]>
  update(companyId: number, id: number, patch: Partial<Pick<GroupRow, 'name' | 'modality' | 'pieces' | 'mode' | 'config'>>): Promise<void>
  remove(companyId: number, id: number): Promise<void>
  items(companyId: number, groupId: number): Promise<GroupItemRow[]>
  addItems(companyId: number, groupId: number, items: NewGroupItem[]): Promise<void>
  removeItems(companyId: number, itemIds: number[]): Promise<void>
  patchItem(companyId: number, itemId: number, patch: Partial<Pick<GroupItemRow, 'channel_listing_id' | 'last_error' | 'last_attempt_at'>>): Promise<void>
}

export interface GroupFamily {
  id: number
  name: string
  candidates: GroupCandidate[]
}

export interface GroupCategory {
  maxTitleLength: number
  attributes: AttributeDefinition[]
}

export interface ListingGroupsDeps extends ListingsServiceDeps {
  groups?: GroupsRepo
  loadFamily?: (companyId: number, familyId: number) => Promise<GroupFamily>
  loadPhotos?: (companyId: number, family: GroupFamily) => Promise<GroupPhoto[]>
  loadCategory?: (ctx: ChannelContext, categoryId: string) => Promise<GroupCategory>
  conditionalRequired?: (ctx: ChannelContext, categoryId: string, attributes: ChannelAttributeValue[]) => Promise<string[]>
}

export interface GroupItemView {
  id: number
  productId: number
  variationId: number
  sku: string
  optionKey: string
  optionLabel: string
  sizeId: number | null
  size: string | null
  partitionKey: string
  familyName: string
  price: number | null
  quantity: number
  available: number
  pictures: Array<{ url: string; kind: 'kit' | 'unit' }>
  state: ItemState
  externalListingId: string | null
  externalGroupId: string | null
  permalink: string | null
  error: string | null
  /** Impedem o envio deste item. */
  blockers: string[]
  warnings: string[]
}

export interface GroupView {
  group: GroupRow
  offerKey: string
  channel: { provider: string; model: string; accountLabel: string | null; isTestAccount: boolean }
  items: GroupItemView[]
  partitions: Array<{ key: string; familyName: string; state: GroupingState; externalGroupIds: string[]; published: number; total: number }>
  /** Impedem qualquer publicação do agrupamento. */
  errors: string[]
  warnings: string[]
  missing: string[]
}

const filled = (a: ChannelAttributeValue) => Boolean((a.value_id ?? '').toString().trim() || (a.value_name ?? '').toString().trim())

function resolve(deps: ListingGroupsDeps) {
  return {
    listings: resolveDeps(deps),
    groups: deps.groups ?? createSupabaseGroupsRepo(),
    loadFamily: deps.loadFamily ?? loadGroupFamily,
    loadPhotos: deps.loadPhotos ?? loadGroupPhotos,
    loadCategory: deps.loadCategory ?? loadOfferCategory,
    conditionalRequired: deps.conditionalRequired ?? offerConditionalRequired,
  }
}
type Resolved = ReturnType<typeof resolve>

/** Listagens (vínculos) das variações do grupo nesta conta, vivas. */
async function liveListings(d: Resolved, companyId: number, integrationId: number, productIds: number[]): Promise<ListingRow[]> {
  const lists = await Promise.all([...new Set(productIds)].map((id) => d.listings.repo.listByProduct(companyId, id)))
  return lists.flat().filter((l) => l.integration_id === integrationId && l.local_status !== 'closed')
}

interface Prepared {
  view: GroupView
  ctx: ChannelContext
  /** Entrada pronta para publishListings, por item. */
  payloads: Map<number, {
    productId: number; variationId: number; familyName: string; common: ChannelAttributeValue[]; specific: ChannelAttributeValue[]
    pictureUrls: string[]; price: number | null; requiredAttributeIds: string[]
  }>
}

/** A categoria exige a tabela de medidas? `requiredIds` = obrigatórios fixos + condicionais, em maiúsculas. */
export function sizeGridRequired(categoryId: string, requiredIds: Set<string>, grid: { grid_attribute_id: string; row_attribute_id: string }): boolean {
  return categoryId === 'MLB4954' || requiredIds.has(grid.grid_attribute_id) || requiredIds.has(grid.row_attribute_id)
}

async function prepare(companyId: number, groupId: number, d: Resolved): Promise<Prepared> {
  const group = await d.groups.get(companyId, groupId)
  if (!group) throw new ListingError('not_found', 'Agrupamento não encontrado.')
  const config: GroupConfig = { ...emptyConfig(), ...group.config }
  if (group.integration_id == null) throw new ListingError('validation_failed', `Rascunho para ${group.provider}: ainda não há integração para publicar neste canal.`)
  const ctx = await d.listings.resolveChannel(companyId)
  if (ctx.integrationId !== group.integration_id || ctx.provider !== group.provider) {
    throw new ListingError('not_connected', 'O agrupamento pertence a uma conta que não está mais conectada.')
  }
  const family = await d.loadFamily(companyId, group.family_id)
  const [itemRows, photos] = await Promise.all([d.groups.items(companyId, groupId), d.loadPhotos(companyId, family)])
  const listings = await liveListings(d, companyId, ctx.integrationId, itemRows.map((i) => i.product_id))
  const availability = await d.listings.availability(companyId, itemRows.map((i) => i.product_variation_id))
  const sources = new Map<number, ProductSource | null>()
  for (const id of [...new Set(itemRows.map((i) => i.product_id))]) sources.set(id, await d.listings.source.loadProduct(companyId, id))
  const byVariation = new Map(family.candidates.map((c) => [c.variationId, c]))
  const offerKey = normalizeOfferKey(config.offer_key, config.listing_type_id)

  const errors: string[] = []
  const warnings: string[] = []
  if (ctx.provider !== 'mercadolivre') errors.push('Publicação agrupada disponível apenas para o Mercado Livre nesta etapa.')
  else if (ctx.model !== 'user_products') errors.push('Esta conta usa o modelo legado do Mercado Livre: o agrupamento por variações não está implementado. Publique os produtos individualmente.')
  try { assertPublishAllowed(ctx); assertAccountCanList(ctx) } catch (err) { errors.push((err as Error).message) }
  if (config.max_quantity != null && config.max_quantity < 1) errors.push('O teto de quantidade precisa ser pelo menos 1.')

  let category: GroupCategory | null = null
  if (!config.category_id) errors.push('Escolha a categoria do canal.')
  else category = await d.loadCategory(ctx, config.category_id)

  const colors = [...new Set(family.candidates.map((c) => c.color).filter((c): c is string => Boolean(c)))]
  const candidates = itemRows.map((i) => byVariation.get(i.product_variation_id))
  const options = [...new Map(candidates.filter((c): c is GroupCandidate => Boolean(c)).map((c) => [c.optionKey, { key: c.optionKey, label: c.optionLabel }])).values()]
  const selectedColors = [...new Set(candidates.map((c) => c?.color).filter((c): c is string => Boolean(c)))]
  const selectedSizes = [...new Set(candidates.map((c) => c?.size).filter((s): s is string => Boolean(s)))]
  errors.push(...validateFamilyNames({ mode: group.mode, config, options, colors: selectedColors, sizes: selectedSizes, maxLength: category?.maxTitleLength ?? 60 }))
  if (group.modality === 'mixed') {
    const names = options.map((o) => familyNameFor(group.mode, config, o.key, o.label))
    for (const color of colors) {
      if (names.some((n) => containsTerm(n, color))) errors.push(`Kit sortido não pode prometer a cor "${color}" no nome.`)
    }
  }
  if (itemRows.length === 0) errors.push('Nenhuma combinação selecionada.')

  const hasPublished = itemRows.some((i) => listings.some((l) => l.product_variation_id === i.product_variation_id && l.offer_key === offerKey && l.external_listing_id))
  const sentNames = [...new Set(options.map((o) => familyNameFor(group.mode, config, o.key, o.label)))]
  // Cor no nome é permitida em oferta de uma cor só (com várias, validateFamilyNames já bloqueia).
  // O canal também acrescenta a cor ao título, então avisa da possível repetição.
  for (const color of group.mode === 'grouped' ? selectedColors : []) {
    if (!sentNames.some((n) => containsTerm(n, color))) continue
    warnings.push(`O nome contém a cor "${color}". O Mercado Livre também acrescenta a cor ao título e ela pode aparecer duas vezes.`)
  }
  if (group.pieces > 1) {
    const quantity = String(group.pieces)
    if (!hasPublished && sentNames.some((n) => !containsTerm(n, quantity))) errors.push(`O nome do kit precisa informar a quantidade (ex.: "Kit ${quantity} …").`)
  }

  const sizeGrid = category ? detectSizeGrid(category.attributes) : null
  const payloads: Prepared['payloads'] = new Map()
  const items: GroupItemView[] = []

  for (const row of itemRows) {
    const c = byVariation.get(row.product_variation_id)
    const source = sources.get(row.product_id) ?? null
    const listing = listings.find((l) => l.product_variation_id === row.product_variation_id && l.offer_key === offerKey) ?? null
    const published = Boolean(listing?.external_listing_id)
    const publishing = listing?.local_status === 'publishing' && new Date(listing.publish_lease_until ?? 0).getTime() > Date.now()
    const state: ItemState = published ? 'published' : publishing ? 'publishing' : listing?.local_status === 'error' || row.last_error ? 'failed' : 'pending'
    const optionLabel = c?.optionLabel ?? row.option_key
    const familyName = familyNameFor(group.mode, config, row.option_key, optionLabel)
    const info = availability.get(row.product_variation_id)
    const available = info?.sellable_quantity ?? 0
    const maxQuantity = published ? listing?.max_quantity : config.max_quantity
    const quantity = maxQuantity == null ? available : Math.min(available, maxQuantity)
    const price = config.item_prices[String(row.product_variation_id)] ?? config.price
    const variation = source?.variations.find((v) => v.id === row.product_variation_id)
    const effectivePrice = price ?? variation?.price_override ?? source?.base_price ?? null
    const pictureItem = { productId: row.product_id, variationId: row.product_variation_id, optionKey: row.option_key }
    const pictures = picturesForItem(effectivePictureConfig(config, pictureItem, published), photos, pictureItem)
    const blockers: string[] = []
    const itemWarnings: string[] = []

    const { common, specific } = attributesForItem(config, { variationId: row.product_variation_id, optionKey: row.option_key, sizeId: row.size_id })
    if (category && source) {
      // Sugestões do cadastro (marca, modelo, cor, tamanho) só onde o usuário não preencheu.
      const have = new Set([...common, ...specific].filter(filled).map((a) => a.id))
      for (const a of suggestAttributeValues(category.attributes, { brand: source.brand, model: source.model, color: c?.color ?? null, size: c?.size ?? null })) {
        if (!have.has(a.id)) (['BRAND', 'MODEL'].includes(a.id) ? common : specific).push(a)
      }
    }
    let requiredAttributeIds: string[] = []
    let invalidMainColor: string | null = null
    const mainColor = category?.attributes.find((a) => a.id === MAIN_COLOR)
    if (mainColor && !published) {
      if (c?.modality === 'mixed' && ![...common, ...specific].some((a) => a.id === MAIN_COLOR && filled(a))) {
        specific.push({ id: MAIN_COLOR, value_name: 'Multicolorido' })
      }
      for (const list of [common, specific]) {
        const at = list.findIndex((a) => a.id === MAIN_COLOR && filled(a))
        if (at < 0) continue
        const { value, converted } = resolveMainColor(list[at], mainColor.values)
        const informed = list[at].value_name ?? list[at].value_id
        if (!value) invalidMainColor = `Cor principal "${informed}" não é aceita pelo Mercado Livre. Escolha uma da lista: ${mainColor.values.map((v) => v.name).join(', ')}.`
        else {
          list[at] = value
          if (converted) itemWarnings.push(`Cor principal enviada como "${value.value_name}" (cadastro: "${informed}").`)
        }
      }
    }

    if (!published) {
      if (!c || !source) blockers.push('Variação não encontrada na família.')
      else {
        if (!source.active || !variation?.active || info?.manual_enabled === false) blockers.push('Produto/variação desativado no Qarvon.')
        if (quantity < 1) blockers.push('Sem estoque disponível para anunciar.')
        if (!(Number(effectivePrice) > 0)) blockers.push('Preço inválido.')

        const urls = validatePictureUrls(pictures.map((p) => p.url))
        if (urls.valid.length === 0) blockers.push('Sem foto válida (JPG/PNG pública). Envie uma foto do kit ou selecione fotos.')
        else if (urls.invalid.length) itemWarnings.push(`${urls.invalid.length} foto(s) recusada(s) pelo formato.`)
        if (group.pieces > 1 && pictures[0]?.kind === 'unit' && !config.allow_unit_main_photo) {
          blockers.push('A foto principal mostra uma unidade, não o kit. Use uma foto do kit ou confirme o uso.')
        }

        if (invalidMainColor) blockers.push(invalidMainColor)
        if (category) {
          const kit = applyKitAttributes([...common, ...specific], source, config.category_id!)
          if (kit.error) blockers.push(kit.error)
          for (const a of [...common, ...specific]) {
            if (/^SELLER_PACKAGE_(HEIGHT|WIDTH|LENGTH|WEIGHT)$/.test(a.id) && filled(a) && !/^\d+([.,]\d+)?\s*(cm|g|kg|mm|m)$/i.test((a.value_name ?? '').trim())) {
              blockers.push(`${a.id}: informe o número com a unidade (ex.: ${a.id.endsWith('WEIGHT') ? '200 g' : '20 cm'}).`)
            }
          }
          const all = [...common, ...specific]
          if (c.modality === 'mixed' && all.some((a) => ['COLOR', 'MAIN_COLOR'].includes(a.id) && colors.some((color) => containsTerm(a.value_name ?? '', color)))) {
            blockers.push('Kit sortido não pode informar uma cor específica.')
          }
          const ids = new Set(category.attributes.filter((a) => a.required || a.new_required).map((a) => a.id.toUpperCase()))
          for (const id of await d.conditionalRequired(ctx, config.category_id!, all)) ids.add(id.toUpperCase())
          if (sizeGrid && sizeGridRequired(config.category_id!, ids, sizeGrid)) {
            ids.add(sizeGrid.grid_attribute_id)
            ids.add(sizeGrid.row_attribute_id)
          }
          requiredAttributeIds = [...ids]
          const have = new Set(all.filter(filled).map((a) => a.id.toUpperCase()))
          if (group.pieces > 1) { have.add(PACK_ATTRIBUTE); have.add(IS_KIT_ATTRIBUTE) } // o núcleo preenche com a composição do kit
          have.add('SELLER_SKU')
          if (have.has('EMPTY_GTIN_REASON')) have.add('GTIN')
          const missingIds = requiredAttributeIds.filter((id) => !have.has(id))
          if (missingIds.length) blockers.push(`Atributos obrigatórios sem valor: ${missingIds.join(', ')}.`)
          if (sizeGrid) {
            const value = (id: string) => (all.find((a) => a.id === id)?.value_name ?? '').toString().trim()
            const chartId = value(sizeGrid.grid_attribute_id)
            const rowId = value(sizeGrid.row_attribute_id)
            if (chartId && rowId && !rowBelongsToChart(rowId, chartId)) {
              blockers.push(`A linha ${rowId} pertence a outra tabela de medidas (selecionada: ${chartId}). Escolha a linha deste tamanho novamente.`)
            }
          }
        }

        const duplicate = listings.find((l) => l.product_variation_id === row.product_variation_id && l.offer_key !== offerKey
          && l.listing_type_id === config.listing_type_id && (l.external_listing_id || l.local_status === 'publishing'))
        if (duplicate && !config.allow_duplicate) blockers.push(`Já existe anúncio desta variação com o mesmo tipo (oferta "${duplicate.offer_key}"): o Mercado Livre pode recusar ou penalizar o duplicado. Marque "permitir duplicado" se quiser tentar.`)

        // O Mercado Livre recebe o pacote pelos atributos SELLER_PACKAGE_* (não pelo cadastro do produto).
        const pack = [...common, ...specific].filter((a) => /^SELLER_PACKAGE_(HEIGHT|WIDTH|LENGTH|WEIGHT)$/.test(a.id) && filled(a)).length
        if (pack < 4) {
          itemWarnings.push(`Pacote de envio ${pack ? 'incompleto' : 'não informado'} (altura, largura, comprimento e peso do pacote final; nunca são calculados multiplicando a unidade).`)
        }
      }
    }

    const sentName = (listing?.metadata as Record<string, unknown> | undefined)?.family_name
    if (published && typeof sentName === 'string' && sentName.trim() !== familyName) {
      itemWarnings.push(`Publicado com o nome "${sentName}"; não é renomeado por este agrupamento.`)
    }

    payloads.set(row.id, {
      productId: row.product_id, variationId: row.product_variation_id, familyName, common, specific,
      pictureUrls: pictures.map((p) => p.url), price, requiredAttributeIds,
    })
    items.push({
      id: row.id, productId: row.product_id, variationId: row.product_variation_id, sku: c?.sku ?? variation?.sku ?? '?',
      optionKey: row.option_key, optionLabel, sizeId: row.size_id, size: c?.size ?? null,
      partitionKey: partitionKeyOf(group.mode, row.option_key), familyName, price: effectivePrice == null ? null : Number(effectivePrice),
      quantity, available, pictures: pictures.map((p) => ({ url: p.url, kind: p.kind })), state,
      externalListingId: listing?.external_listing_id ?? null, externalGroupId: listing?.external_group_id ?? null,
      permalink: listing?.permalink ?? null, error: published ? null : listing?.last_error ?? row.last_error,
      blockers, warnings: itemWarnings,
    })
  }

  const partitions = [...new Set(items.map((i) => i.partitionKey))].map((key) => {
    const own = items.filter((i) => i.partitionKey === key)
    const published = own.filter((i) => i.state === 'published')
    // Nome/categoria diferentes dos já publicados separariam a família no canal.
    for (const p of published) {
      const meta = (listings.find((l) => l.external_listing_id === p.externalListingId)?.metadata ?? {}) as Record<string, unknown>
      const name = typeof meta.family_name === 'string' ? meta.family_name.trim() : null
      const message = name && name !== own[0].familyName
        ? `Já há anúncio publicado com o nome "${name}": use o mesmo nome para completar o agrupamento.`
        : meta.category_id && meta.category_id !== config.category_id
          ? `Já há anúncio publicado na categoria ${meta.category_id}: use a mesma para completar o agrupamento.`
          : null
      if (message) for (const i of own) if (i.state !== 'published' && !i.blockers.includes(message)) i.blockers.push(message)
    }
    return {
      key, familyName: own[0].familyName, state: groupingState(own),
      externalGroupIds: [...new Set(published.map((i) => i.externalGroupId).filter((x): x is string => Boolean(x)))],
      published: published.length, total: own.length,
    }
  })
  for (const p of partitions) {
    if (p.state === 'divergent') errors.push(`O Mercado Livre NÃO agrupou "${p.familyName}": os anúncios ficaram em famílias diferentes (${p.externalGroupIds.join(', ')}). Confira atributos e nome; nada é excluído automaticamente.`)
  }
  const owners = new Map<string, string>()
  for (const p of partitions) {
    for (const id of p.externalGroupIds) {
      if (owners.has(id) && owners.get(id) !== p.key) warnings.push(`O canal juntou na mesma família (${id}) agrupamentos que deveriam ficar separados.`)
      owners.set(id, p.key)
    }
  }

  const { missing } = buildCombinations(family.candidates, {
    modality: group.modality, pieces: group.pieces, optionKeys: config.option_keys, sizeIds: config.size_ids,
  })
  const optionName = new Map(family.candidates.map((c) => [c.optionKey, c.optionLabel]))
  const sizeName = new Map(family.candidates.map((c) => [c.sizeId, c.size]))

  return {
    ctx, payloads,
    view: {
      group: { ...group, config }, offerKey,
      channel: { provider: ctx.provider, model: ctx.model, accountLabel: ctx.accountLabel, isTestAccount: ctx.isTestAccount },
      items, partitions, errors: [...new Set(errors)], warnings: [...new Set(warnings)],
      missing: missing.map((m) => `${optionName.get(m.optionKey) ?? m.optionKey} / ${sizeName.get(m.sizeId) ?? m.sizeId}`),
    },
  }
}

export async function getListingGroup(companyId: number, groupId: number, deps: ListingGroupsDeps = {}): Promise<GroupView> {
  return (await prepare(companyId, groupId, resolve(deps))).view
}

export interface SaveGroupInput {
  familyId: number
  name: string
  modality: GroupModality
  pieces: number
  mode: GroupMode
  config: GroupConfig
}

/** Cria ou atualiza o agrupamento e sincroniza os itens com a seleção. Não publica nada. */
export async function saveListingGroup(
  session: { companyId: number; userId: string },
  input: SaveGroupInput,
  groupId: number | null,
  deps: ListingGroupsDeps = {},
): Promise<number> {
  const d = resolve(deps)
  const family = await d.loadFamily(session.companyId, input.familyId)
  const { combinations } = buildCombinations(family.candidates, {
    modality: input.modality, pieces: input.pieces, optionKeys: input.config.option_keys, sizeIds: input.config.size_ids,
  })
  if (combinations.length === 0) throw new ListingError('validation_failed', 'Nenhum produto/kit existente corresponde à seleção.')
  const wanted = new Map(combinations.map((c) => [c.candidate.variationId, c]))

  let id = groupId
  let existing: GroupItemRow[] = []
  // Registro das fotos publicadas é só do servidor: o que vier do cliente é ignorado.
  let groupConfig: GroupConfig = { ...input.config, published_pictures: undefined }
  if (id == null) {
    const ctx = await d.listings.resolveChannel(session.companyId)
    id = (await d.groups.create({
      company_id: session.companyId, integration_id: ctx.integrationId, provider: ctx.provider, family_id: input.familyId,
      name: input.name, modality: input.modality, pieces: input.pieces, mode: input.mode, config: groupConfig,
    }, session.userId)).id
  } else {
    const current = await d.groups.get(session.companyId, id)
    if (!current || current.family_id !== input.familyId) throw new ListingError('not_found', 'Agrupamento não encontrado.')
    existing = await d.groups.items(session.companyId, id)
    const listings = current.integration_id == null ? [] : await liveListings(d, session.companyId, current.integration_id, existing.map((i) => i.product_id))
    const offerKey = normalizeOfferKey(current.config.offer_key, current.config.listing_type_id)
    const published = existing.filter((i) => listings.some((l) => l.product_variation_id === i.product_variation_id && l.offer_key === offerKey && l.external_listing_id))
    if (published.length) {
      const nextKey = normalizeOfferKey(input.config.offer_key, input.config.listing_type_id)
      if (current.modality !== input.modality || current.pieces !== input.pieces || current.mode !== input.mode || nextKey !== offerKey) {
        throw new ListingError('validation_failed', 'Já há anúncios publicados: quantidade de peças, modalidade, forma de agrupar e tipo de anúncio não mudam. Crie outro agrupamento.')
      }
      if (published.some((i) => !wanted.has(i.product_variation_id))) {
        throw new ListingError('validation_failed', 'Combinações já publicadas não podem sair do agrupamento.')
      }
    }
    const before: GroupConfig = { ...emptyConfig(), ...current.config }
    // Parcialmente publicada: a edição vale para os rascunhos; as fotos dos publicados ficam registradas.
    const hasDraft = [...wanted.keys()].some((v) => !published.some((i) => i.product_variation_id === v))
    const frozen = published.length && hasDraft
      ? freezePublishedPictures(before, published.map((i) => ({ variationId: i.product_variation_id, optionKey: i.option_key })))
      : before
    groupConfig = { ...groupConfig, published_pictures: frozen.published_pictures }
    await d.groups.update(session.companyId, id, { name: input.name, modality: input.modality, pieces: input.pieces, mode: input.mode, config: groupConfig })
    const removed = existing.filter((i) => !wanted.has(i.product_variation_id)).map((i) => i.id)
    if (removed.length) await d.groups.removeItems(session.companyId, removed)
  }

  const have = new Set(existing.map((i) => i.product_variation_id))
  const added = combinations.filter((c) => !have.has(c.candidate.variationId)).map((c) => ({
    product_id: c.candidate.productId, product_variation_id: c.candidate.variationId, option_key: c.optionKey, size_id: c.sizeId,
  }))
  if (added.length) await d.groups.addItems(session.companyId, id, added)
  return id
}

export async function deleteListingGroup(companyId: number, groupId: number, deps: ListingGroupsDeps = {}): Promise<void> {
  const d = resolve(deps)
  const group = await d.groups.get(companyId, groupId)
  if (!group) throw new ListingError('not_found', 'Agrupamento não encontrado.')
  const items = await d.groups.items(companyId, groupId)
  const listings = group.integration_id == null ? [] : await liveListings(d, companyId, group.integration_id, items.map((i) => i.product_id))
  const offerKey = normalizeOfferKey(group.config.offer_key, group.config.listing_type_id)
  if (items.some((i) => listings.some((l) => l.product_variation_id === i.product_variation_id && l.offer_key === offerKey && l.external_listing_id))) {
    throw new ListingError('validation_failed', 'Há anúncios publicados neste agrupamento. Nada é excluído no canal automaticamente.')
  }
  await d.groups.remove(companyId, groupId)
}

export interface GroupPublishResult {
  results: Array<PublishOutcome & { itemId: number }>
  /** true = interrompido (conta precisa reautorizar ou canal falhando em sequência). */
  stopped: boolean
}

/**
 * Publica os itens ainda não publicados (ou o subconjunto pedido). Repetir é
 * seguro: o que já existe é pulado; o que ficou sem resposta é reconciliado
 * por SKU antes de qualquer novo envio.
 */
export async function publishListingGroup(
  session: { companyId: number; userId: string },
  groupId: number,
  options: { itemIds?: number[] } = {},
  deps: ListingGroupsDeps = {},
): Promise<GroupPublishResult> {
  const d = resolve(deps)
  const { view, ctx, payloads } = await prepare(session.companyId, groupId, d)
  assertPublishAllowed(ctx)
  // Divergência já ocorrida também bloqueia: completar só aumentaria a bagunça.
  if (view.errors.length) throw new ListingError('validation_failed', view.errors.join(' | '))

  const wanted = options.itemIds ? new Set(options.itemIds) : null
  const targets = view.items.filter((i) => i.state !== 'published' && i.state !== 'publishing' && (!wanted || wanted.has(i.id)))
  const { config } = view.group
  const results: GroupPublishResult['results'] = []
  let consecutive = 0

  for (const item of targets) {
    const p = payloads.get(item.id)!
    const now = new Date().toISOString()
    let outcome: PublishOutcome
    if (item.blockers.length) {
      outcome = { productVariationId: item.variationId, status: 'failed', reason: 'validation_failed', message: item.blockers.join(' ') }
    } else {
      try {
        const res = await publishListings(session, {
          productId: p.productId,
          categoryId: config.category_id!,
          domainId: config.domain_id,
          listingTypeId: config.listing_type_id,
          offerKey: view.offerKey,
          familyName: p.familyName,
          description: config.description,
          commonAttributes: p.common,
          requiredAttributeIds: p.requiredAttributeIds,
          variations: [{
            productVariationId: p.variationId, channelPrice: p.price, attributes: p.specific,
            pictureUrls: p.pictureUrls, maxQuantity: config.max_quantity,
          }],
        }, { ...d.listings, resolveChannel: async () => ctx })
        outcome = res.results[0]
      } catch (err) {
        if (err instanceof ListingError && (err.code === 'real_account_blocked' || err.code === 'needs_reauth' || err.code === 'account_blocked')) throw err
        outcome = { productVariationId: item.variationId, status: 'failed', reason: 'channel_error', message: err instanceof Error ? err.message : 'Falha inesperada.' }
      }
    }
    const listingId = 'listingId' in outcome ? outcome.listingId : undefined
    const ok = outcome.status === 'published' || outcome.status === 'reconciled' || (outcome.status === 'skipped' && outcome.reason === 'already_published')
    await d.groups.patchItem(session.companyId, item.id, {
      ...(listingId ? { channel_listing_id: listingId } : {}),
      last_error: ok || !('message' in outcome) ? null : outcome.message.slice(0, 1000),
      last_attempt_at: now,
    })
    results.push({ ...outcome, itemId: item.id })
    // Publicado agora com a configuração atual: um registro antigo (anúncio encerrado) não vale mais.
    if (ok && config.published_pictures?.[String(item.variationId)]) {
      delete config.published_pictures[String(item.variationId)]
      await d.groups.update(session.companyId, groupId, { config })
    }

    consecutive = outcome.status === 'failed' && outcome.reason === 'channel_error' ? consecutive + 1 : 0
    if ((outcome.status === 'failed' && (outcome.reason === 'needs_reauth' || outcome.reason === 'account_blocked')) || consecutive >= 3) return { results, stopped: true }
  }
  return { results, stopped: false }
}

/** Somente leitura no canal: relê o id de família de cada anúncio publicado. */
export async function verifyListingGroup(companyId: number, groupId: number, deps: ListingGroupsDeps = {}): Promise<GroupView> {
  const d = resolve(deps)
  const { view, ctx } = await prepare(companyId, groupId, d)
  const adapter = d.listings.adapterFor(ctx)
  if (adapter.resolveGroupId) {
    const listings = await liveListings(d, companyId, ctx.integrationId, view.items.map((i) => i.productId))
    for (const item of view.items) {
      const listing = listings.find((l) => l.external_listing_id && l.external_listing_id === item.externalListingId)
      if (!listing?.external_product_id) continue
      const groupIdOnChannel = await adapter.resolveGroupId(listing.external_product_id)
      if (groupIdOnChannel && groupIdOnChannel !== listing.external_group_id) {
        await d.listings.repo.update(companyId, listing.id, { external_group_id: groupIdOnChannel })
      }
    }
  }
  return getListingGroup(companyId, groupId, deps)
}

export async function listFamilyListingGroups(companyId: number, familyId: number, deps: ListingGroupsDeps = {}) {
  const groups = await resolve(deps).groups.list(companyId, familyId)
  return groups.map((g) => ({ id: g.id, name: g.name, modality: g.modality, pieces: g.pieces, mode: g.mode }))
}

/** Dados do formulário: o que existe na família para vender, e as fotos disponíveis. */
export async function getListingGroupOptions(companyId: number, familyId: number, deps: ListingGroupsDeps = {}) {
  const d = resolve(deps)
  const family = await d.loadFamily(companyId, familyId)
  return { family: { id: family.id, name: family.name }, candidates: family.candidates, photos: await d.loadPhotos(companyId, family) }
}

// ─── Implementações de produção ──────────────────────────────────────────────

export async function loadGroupFamily(companyId: number, familyId: number): Promise<GroupFamily> {
  const res = await loadFamilyCatalog(companyId, familyId)
  if (!res.ok) throw new ListingError(res.status === 404 ? 'not_found' : 'channel_error', res.error)
  const f = res.data
  const units: GroupCandidate[] = f.products.flatMap((p) => p.variations.map((v) => ({
    productId: p.productId, productName: p.name, variationId: v.id, sku: '', modality: 'unit' as const, pieces: 1,
    optionKey: String(v.colorId ?? 0), optionLabel: v.color ?? p.name, colorId: v.colorId, color: v.color,
    sizeId: v.sizeId, size: v.size, available: v.stock, active: p.active && v.active,
  })))
  if (units.length) {
    const admin = createAdminClient() as any
    const { data } = await admin.from('product_variations').select('id, sku_variation').in('id', units.map((u) => u.variationId))
    const sku = new Map(((data ?? []) as Array<{ id: number; sku_variation: string }>).map((r) => [r.id, r.sku_variation]))
    for (const u of units) u.sku = sku.get(u.variationId) ?? `#${u.variationId}`
  }
  const kits: GroupCandidate[] = f.kits.flatMap((k) => k.variations.map((v) => ({
    productId: k.productId, productName: k.name, variationId: v.id, sku: v.sku, modality: k.type, pieces: k.pieces,
    // Cor única: a opção é a cor. Fixo/sortido: a opção é a própria composição (o kit).
    optionKey: k.type === 'single_color' ? String(v.colorId ?? 0) : `kit${k.productId}`,
    optionLabel: k.type === 'single_color' ? v.color ?? k.name : k.name,
    colorId: v.colorId, color: k.type === 'mixed' ? null : v.color, sizeId: v.sizeId, size: v.size,
    available: v.available, active: k.active && v.active,
  })))
  return { id: f.id, name: f.name, candidates: [...units, ...kits] }
}

export async function loadGroupPhotos(companyId: number, family: GroupFamily): Promise<GroupPhoto[]> {
  const [products, variations] = await Promise.all([
    loadEntityPictures(companyId, 'product', family.candidates.map((c) => String(c.productId))),
    loadEntityPictures(companyId, 'product_variation', family.candidates.map((c) => String(c.variationId))),
  ])
  if (!products.ok) throw new ListingError('channel_error', products.error)
  if (!variations.ok) throw new ListingError('channel_error', variations.error)
  const out: GroupPhoto[] = []
  const add = (list: ProductPicture[] | undefined, c: GroupCandidate, variationId: number | null) => {
    for (const p of list ?? []) {
      if (out.some((o) => o.publicId === p.publicId && o.productId === c.productId && o.variationId === variationId)) continue
      out.push({
        publicId: p.publicId, url: p.url, kind: c.pieces > 1 ? 'kit' : 'unit', productId: c.productId, variationId,
        optionKey: c.optionKey, label: c.pieces > 1 ? `Kit ${c.pieces} · ${c.optionLabel}` : `Unidade · ${c.optionLabel}`,
      })
    }
  }
  for (const c of family.candidates) {
    add(variations.data.get(String(c.variationId)), c, c.variationId)
    add(products.data.get(String(c.productId)), c, null)
  }
  return out
}

export async function loadOfferCategory(ctx: ChannelContext, categoryId: string): Promise<GroupCategory> {
  const channel = { integrationId: ctx.integrationId, companyId: ctx.companyId }
  const [details, attributes] = await Promise.all([getCategoryDetails(channel, categoryId), getCategoryAttributes(channel, categoryId)])
  if (!details.listing_allowed || details.children_count > 0) throw new ListingError('missing_attributes', 'Escolha uma categoria final (folha) que aceite anúncios.')
  return { maxTitleLength: details.max_title_length ?? 60, attributes }
}

export async function offerConditionalRequired(ctx: ChannelContext, categoryId: string, attributes: ChannelAttributeValue[]): Promise<string[]> {
  try {
    return await checkConditionalAttributes({ integrationId: ctx.integrationId, companyId: ctx.companyId }, categoryId, { attributes })
  } catch {
    return [] // best-effort: o POST /items ainda recusa o que faltar
  }
}

export function createSupabaseGroupsRepo(): GroupsRepo {
  const admin = createAdminClient() as any
  const check = (error: { message: string; code?: string } | null) => {
    if (!error) return
    if (error.code === '42P01' || error.code === 'PGRST205' || /channel_listing_group/.test(error.message) && /not (find|exist)/.test(error.message)) {
      throw new ListingError('channel_error', 'Migration 202612241000_channel_listing_groups ainda não foi aplicada neste banco.')
    }
    throw new ListingError('channel_error', `Falha no agrupamento: ${error.message}`)
  }
  return {
    async create(row, userId) {
      const { data, error } = await admin.from('channel_listing_groups').insert({ ...row, created_by: userId }).select('*').single()
      check(error)
      return data as GroupRow
    },
    async get(companyId, id) {
      const { data, error } = await admin.from('channel_listing_groups').select('*').eq('company_id', companyId).eq('id', id).maybeSingle()
      check(error)
      return (data ?? null) as GroupRow | null
    },
    async list(companyId, familyId) {
      const { data, error } = await admin.from('channel_listing_groups').select('*').eq('company_id', companyId).eq('family_id', familyId).order('id')
      check(error)
      return (data ?? []) as GroupRow[]
    },
    async listAll(companyId) {
      const { data, error } = await admin.from('channel_listing_groups').select('*').eq('company_id', companyId).order('family_id').order('pieces').order('id').limit(1000)
      check(error)
      return (data ?? []) as GroupRow[]
    },
    async update(companyId, id, patch) {
      check((await admin.from('channel_listing_groups').update(patch).eq('company_id', companyId).eq('id', id)).error)
    },
    async remove(companyId, id) {
      check((await admin.from('channel_listing_groups').delete().eq('company_id', companyId).eq('id', id)).error)
    },
    async items(companyId, groupId) {
      const { data, error } = await admin.from('channel_listing_group_items').select('*').eq('company_id', companyId).eq('group_id', groupId).order('id')
      check(error)
      return (data ?? []) as GroupItemRow[]
    },
    async addItems(companyId, groupId, items) {
      check((await admin.from('channel_listing_group_items').insert(items.map((i) => ({ ...i, company_id: companyId, group_id: groupId })))).error)
    },
    async removeItems(companyId, itemIds) {
      check((await admin.from('channel_listing_group_items').delete().eq('company_id', companyId).in('id', itemIds)).error)
    },
    async patchItem(companyId, itemId, patch) {
      check((await admin.from('channel_listing_group_items').update(patch).eq('company_id', companyId).eq('id', itemId)).error)
    },
  }
}
