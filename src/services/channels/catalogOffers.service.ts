/**
 * Central de ofertas: gerador em massa, listagem por oferta comercial e
 * operações em lote. Camada fina sobre os agrupamentos e o núcleo de anúncios
 * existentes — não há segundo sistema de anúncios, e nada aqui move estoque.
 *
 * Uma oferta = um channel_listing_group. Rascunho = oferta ainda não publicada.
 */
import {
  applyPriceOperation, attributeText, mergeProfiles, planOffers, renderTemplate, withColorDefaults, LISTING_TYPES,
  type OfferSelection, type PlannedOffer, type PriceOperation,
} from '@/lib/catalog/offerPlanner'
import { emptyConfig, groupingState, partitionKeyOf, picturesForItem, attributesForItem, effectivePictureConfig, freezePublishedPictures, type GroupAttribute, type GroupConfig, type GroupingState, type GroupModality, type ItemState } from '@/lib/channels/grouping'
import { loadProfiles, type FamilyProfiles } from '@/services/catalog/catalogCommercial.service'
import {
  createSupabaseGroupsRepo, getListingGroup, loadGroupFamily, loadGroupPhotos, loadOfferCategory, offerConditionalRequired, publishListingGroup, sizeGridRequired, saveListingGroup, deleteListingGroup,
  type GroupItemRow, type GroupRow, type ListingGroupsDeps,
} from './listingGroups.service'
import {
  ListingError, activateListing, capListingQuantity, closeListing, updateListingContent, normalizeOfferKey, pauseListing, resolveDeps, syncListing, updateListingPrice,
} from './listings.service'
import { detectSizeGrid, type SizeGridAttributes } from '@/lib/integrations/mercadolivre/sizeCharts'
import { dropForeignRows, rowBelongsToChart, GRID_ID_ATTRIBUTE, GRID_ROW_ATTRIBUTE } from '@/lib/channels/sizeRows'

export interface CatalogOffersDeps extends ListingGroupsDeps {
  loadProfiles?: (companyId: number, familyId: number) => Promise<FamilyProfiles>
}

const resolve = (deps: CatalogOffersDeps) => ({
  listings: resolveDeps(deps),
  groups: deps.groups ?? createSupabaseGroupsRepo(),
  loadFamily: deps.loadFamily ?? loadGroupFamily,
  loadPhotos: deps.loadPhotos ?? loadGroupPhotos,
  loadCategory: deps.loadCategory ?? loadOfferCategory,
  conditionalRequired: deps.conditionalRequired ?? offerConditionalRequired,
  loadProfiles: deps.loadProfiles ?? (async (companyId: number, familyId: number) => {
    const res = await loadProfiles(companyId, familyId)
    if (!res.ok) throw new ListingError('channel_error', res.error)
    return res.data
  }),
})

// ─── Gerador ──────────────────────────────────────────────────────────────────

export async function planFamilyOffers(companyId: number, familyId: number, selection: OfferSelection, deps: CatalogOffersDeps = {}): Promise<PlannedOffer[]> {
  const d = resolve(deps)
  const family = await d.loadFamily(companyId, familyId)
  const [profiles, existing] = await Promise.all([d.loadProfiles(companyId, familyId), d.groups.list(companyId, familyId)])
  return planOffers({
    familyName: family.name, candidates: family.candidates, profiles, selection,
    existingKeys: existing.map((g) => g.config.offer_key).filter((k): k is string => Boolean(k)),
  })
}

export interface OfferCreateResult { key: string; name: string; groupId: number | null; status: 'created' | 'exists' | 'failed'; message: string | null }

/** Cria RASCUNHOS das ofertas marcadas. O plano é recalculado no servidor; repetir não duplica. */
export async function createFamilyOffers(
  session: { companyId: number; userId: string }, familyId: number, selection: OfferSelection, keys: string[], deps: CatalogOffersDeps = {},
): Promise<OfferCreateResult[]> {
  const offers = await planFamilyOffers(session.companyId, familyId, selection, deps)
  const wanted = new Set(keys)
  const results: OfferCreateResult[] = []
  for (const o of offers.filter((x) => wanted.has(x.key))) {
    const base = { key: o.key, name: o.name }
    if (o.status === 'exists') { results.push({ ...base, groupId: null, status: 'exists', message: 'Já existe.' }); continue }
    if (!o.combinations) { results.push({ ...base, groupId: null, status: 'failed', message: o.issues.join(' ') }); continue }
    try {
      const groupId = await saveListingGroup(session, {
        familyId, name: o.name, modality: o.modality, pieces: o.pieces, mode: 'grouped', config: o.config,
      }, null, deps)
      results.push({ ...base, groupId, status: 'created', message: o.issues.join(' ') || null })
    } catch (err) {
      results.push({ ...base, groupId: null, status: 'failed', message: err instanceof Error ? err.message : 'Falha.' })
    }
  }
  return results
}

// ─── Listagem por oferta ──────────────────────────────────────────────────────

export interface OfferItem {
  itemId: number
  variationId: number
  sku: string
  option: string
  size: string | null
  state: ItemState
  status: string
  externalListingId: string | null
  available: number
  /** Quantidade confirmada no canal. */
  synced: number | null
  price: number | null
  erpPrice: number
  outOfStock: boolean
  outdated: boolean
  error: string | null
  /** Observação do canal que não impediu a operação. */
  warning: string | null
  listingId: number | null
  /** Vínculo interno de uma tentativa sem anúncio no canal; é reaproveitado na próxima. */
  draftListingId: number | null
}

export interface OfferRow {
  id: number
  name: string
  provider: string
  familyId: number
  familyName: string
  pieces: number
  modality: GroupModality
  listingType: string
  listingTypeLabel: string
  categoryId: string | null
  title: string
  grouping: GroupingState
  counts: { total: number; draft: number; active: number; paused: number; outOfStock: number; errors: number; outdated: number }
  items: OfferItem[]
}

export async function listOffers(companyId: number, deps: CatalogOffersDeps = {}): Promise<OfferRow[]> {
  const d = resolve(deps)
  const groups = await d.groups.listAll(companyId)
  const families = new Map<number, Awaited<ReturnType<typeof d.loadFamily>>>()
  for (const id of [...new Set(groups.map((g) => g.family_id))]) families.set(id, await d.loadFamily(companyId, id))
  const itemsOf = new Map(await Promise.all(groups.map(async (g) => [g.id, await d.groups.items(companyId, g.id)] as const)))
  const all = [...itemsOf.values()].flat()
  const every = (await Promise.all([...new Set(all.map((i) => i.product_id))].map((id) => d.listings.repo.listByProduct(companyId, id)))).flat()
  const listings = every.filter((l) => l.local_status !== 'closed')
  const availability = await d.listings.availability(companyId, [...new Set(all.map((i) => i.product_variation_id))])
  const sources = new Map(await Promise.all([...new Set(all.map((i) => i.product_id))].map(async (id) => [id, await d.listings.source.loadProduct(companyId, id)] as const)))

  return groups.map((g) => {
    const family = families.get(g.family_id)!
    const config: GroupConfig = { ...emptyConfig(), ...g.config }
    const offerKey = normalizeOfferKey(config.offer_key, config.listing_type_id)
    const items: OfferItem[] = (itemsOf.get(g.id) ?? []).map((i) => {
      const c = family.candidates.find((x) => x.variationId === i.product_variation_id)
      const l = listings.find((x) => x.product_variation_id === i.product_variation_id && x.integration_id === g.integration_id && x.offer_key === offerKey)
      const published = Boolean(l?.external_listing_id)
      const closed = l ? undefined : every.find((x) => x.local_status === 'closed' && !x.metadata?.archived_account && x.product_variation_id === i.product_variation_id && x.integration_id === g.integration_id && x.offer_key === offerKey)
      const info = availability.get(i.product_variation_id)
      const available = info?.sellable_quantity ?? 0
      const expected = info?.manual_enabled === false ? 0 : capListingQuantity(available, published ? l!.max_quantity : config.max_quantity)
      const source = sources.get(i.product_id)
      const erpPrice = Number(source?.variations.find((v) => v.id === i.product_variation_id)?.price_override ?? source?.base_price ?? 0)
      const own = config.item_prices[String(i.product_variation_id)] ?? config.price
      const error = l?.last_error ?? (published ? null : i.last_error)
      return {
        itemId: i.id, variationId: i.product_variation_id, sku: c?.sku ?? '?', option: c?.optionLabel ?? i.option_key, size: c?.size ?? null,
        state: published ? 'published' : error ? 'failed' : 'pending', status: published ? l!.local_status : closed ? 'encerrado' : 'rascunho',
        externalListingId: (l ?? closed)?.external_listing_id ?? null, available, synced: published ? l!.synced_quantity : null,
        price: published ? Number(l!.channel_price ?? l!.last_sent_price ?? erpPrice) : Number(own ?? erpPrice), erpPrice,
        outOfStock: expected < 1,
        outdated: published && (Boolean(l!.stock_sync_pending) || l!.synced_quantity !== expected),
        error: error && !error.startsWith('aviso:') ? error : null, warning: error?.startsWith('aviso:') ? error : null, listingId: published ? l!.id : null,
        draftListingId: !published && l ? l.id : null,
      }
    })
    const externalGroup = new Map(listings.map((l) => [l.external_listing_id, l.external_group_id]))
    const states = [...new Set(items.map((x) => partitionKeyOf(g.mode, (itemsOf.get(g.id) ?? []).find((i) => i.id === x.itemId)!.option_key)))].map((key) =>
      groupingState(items.filter((x) => partitionKeyOf(g.mode, (itemsOf.get(g.id) ?? []).find((i) => i.id === x.itemId)!.option_key) === key)
        .map((x) => ({ state: x.state, externalGroupId: externalGroup.get(x.externalListingId) ?? null }))))
    const grouping: GroupingState = (['divergent', 'partial', 'unconfirmed', 'confirmed', 'not_published'] as const).find((s) => states.includes(s)) ?? 'not_published'
    const count = (f: (x: OfferItem) => boolean) => items.filter(f).length
    return {
      id: g.id, name: g.name, provider: g.provider, familyId: g.family_id, familyName: family.name, pieces: g.pieces, modality: g.modality,
      categoryId: config.category_id, listingType: config.listing_type_id, listingTypeLabel: (LISTING_TYPES as Record<string, string>)[config.listing_type_id] ?? config.listing_type_id,
      title: config.family_name, grouping, items,
      counts: {
        total: items.length, draft: count((x) => x.state !== 'published' && x.status !== 'encerrado'), active: count((x) => x.status === 'active'),
        paused: count((x) => x.status === 'paused'), outOfStock: count((x) => x.outOfStock), errors: count((x) => Boolean(x.error)),
        outdated: count((x) => x.outdated),
      },
    }
  })
}

// ─── Operações em massa ───────────────────────────────────────────────────────

export type BulkAction =
  | { type: 'publish' }
  | { type: 'pause' }
  | { type: 'activate' }
  | { type: 'sync' }
  /** Definitivo no canal. */
  | { type: 'close' }
  /** Reenvia o que falhou: sincroniza publicados e publica os rascunhos com erro. */
  | { type: 'retry' }
  /** Aplica a galeria atual do kit/família e reenvia as fotos dos publicados. */
  | { type: 'pictures' }
  | { type: 'attributes'; attributes: GroupAttribute[]; color?: string | null }
  | { type: 'price'; operation: PriceOperation }
  /** Aplica os padrões atuais da família (categoria, atributos, fotos) a rascunhos. */
  | { type: 'apply_defaults' }
  /** Modelos de texto. Título publicado só no modelo legado do canal. */
  | { type: 'title'; value: string }
  | { type: 'description'; value: string }
  /** Cria rascunho da mesma oferta no outro tipo de anúncio. */
  | { type: 'duplicate_type'; listingType: 'gold_special' | 'gold_pro' }
  /** Rascunho adaptável para outro canal (sem adapter = não publicável). */
  | { type: 'replicate'; provider: 'shopee' | 'amazon' | 'tiktok_shop' }
  | { type: 'delete' }

export interface BulkResult {
  groupId: number; name: string; target: string; ok: boolean; message: string; before?: number | null; after?: number | null
  /** Só em "aplicar padrões": o que aconteceu com a oferta e o que ainda falta de tabela de medidas. */
  defaults?: { status: 'updated' | 'ignored'; missing: string | null; optional?: string | null }
}

/** O que falta de tabela/linha nos itens NÃO publicados. `foreign` (linha de outra tabela) sempre impede publicar. */
function missingSizeChart(config: GroupConfig, grid: SizeGridAttributes, drafts: OfferItem[], rows: GroupItemRow[]): { text: string; foreign: boolean } | null {
  if (!drafts.length) return null
  const text = (list: GroupAttribute[] | undefined, id: string) => (list?.find((a) => a.id === id)?.value_name ?? '').toString().trim()
  const chartId = text(config.common_attributes, grid.grid_attribute_id)
  if (!chartId) return { text: 'sem tabela de medidas', foreign: false }
  const sizes = new Set<string>()
  let foreign = false
  for (const item of drafts) {
    const row = rows.find((r) => r.id === item.itemId)!
    const rowId = text(config.item_attributes[String(row.product_variation_id)], grid.row_attribute_id)
      || text(row.size_id == null ? undefined : config.size_attributes[String(row.size_id)], grid.row_attribute_id)
    if (rowId && !rowBelongsToChart(rowId, chartId)) foreign = true
    if (!rowId || !rowBelongsToChart(rowId, chartId)) sizes.add(item.size ?? item.sku)
  }
  return sizes.size ? { text: `sem linha da tabela para o(s) tamanho(s) ${[...sizes].join(', ')}`, foreign } : null
}

/**
 * Executa (ou, com preview, apenas descreve) uma operação em várias ofertas.
 * Cada alvo tem o próprio resultado; falha de um não interrompe os demais.
 */
export async function runBulk(
  session: { companyId: number; userId: string }, groupIds: number[], action: BulkAction,
  options: { preview?: boolean; itemIds?: number[] } = {}, deps: CatalogOffersDeps = {},
): Promise<BulkResult[]> {
  const d = resolve(deps)
  const offers = (await listOffers(session.companyId, deps)).filter((o) => groupIds.includes(o.id))
  const results: BulkResult[] = []
  const families = new Map<number, Awaited<ReturnType<typeof d.loadFamily>>>()
  const say = (o: OfferRow, target: string, ok: boolean, message: string, extra: Partial<BulkResult> = {}) =>
    results.push({ groupId: o.id, name: o.name, target, ok, message, ...extra })
  const attempt = async (o: OfferRow, target: string, fn: () => Promise<string>) => {
    try { say(o, target, true, await fn()) } catch (err) { say(o, target, false, err instanceof Error ? err.message : 'Falha.') }
  }

  for (const offer of offers) {
    const group = (await d.groups.get(session.companyId, offer.id))!
    const config: GroupConfig = { ...emptyConfig(), ...group.config }
    const wanted = options.itemIds ? new Set(options.itemIds) : null
    const targets = offer.items.filter((i) => !wanted || wanted.has(i.itemId))
    if (!targets.length) continue
    const published = targets.filter((i) => i.listingId != null)
    const drafts = targets.filter((i) => i.listingId == null && i.status !== 'encerrado')
    const publish = async (itemIds: number[]) => {
      try {
        const res = await publishListingGroup(session, offer.id, { itemIds }, deps)
        for (const r of res.results) {
          const item = offer.items.find((i) => i.itemId === r.itemId)
          const good = r.status === 'published' || r.status === 'reconciled' || (r.status === 'skipped' && r.reason === 'already_published')
          say(offer, item?.sku ?? String(r.itemId), good, good ? 'Publicado.' : 'message' in r ? r.message : 'Não publicado.')
        }
        if (res.stopped) say(offer, 'oferta', false, 'Publicação interrompida; repetir é seguro.')
      } catch (err) { say(offer, 'oferta', false, err instanceof Error ? err.message : 'Falha.') }
    }
    const content = async (item: OfferItem, patch: Parameters<typeof updateListingContent>[2], done: string) =>
      attempt(offer, item.sku, async () => { await updateListingContent(session.companyId, item.listingId!, patch, deps); return done })

    if (action.type === 'publish') {
      if (group.provider !== 'mercadolivre') { say(offer, 'oferta', false, 'Sem integração para publicar neste canal.'); continue }
      if (!drafts.length) { say(offer, 'oferta', true, 'Nada a publicar.'); continue }
      if (options.preview) {
        // Pendências de AGORA (o erro gravado na última tentativa é só histórico).
        try {
          const view = await getListingGroup(session.companyId, offer.id, deps)
          if (view.errors.length) { say(offer, 'oferta', false, view.errors.join(' ')); continue }
          for (const d2 of drafts) {
            const item = view.items.find((x) => x.id === d2.itemId)
            if (!item) continue
            say(offer, item.sku, item.blockers.length === 0, item.blockers.length
              ? `Pendência atual: ${item.blockers.join(' ')}`
              : `Apta para publicar.${item.warnings.length ? ` Avisos: ${item.warnings.join(' ')}` : ''}`)
          }
        } catch (err) { say(offer, 'oferta', false, err instanceof Error ? err.message : 'Falha.') }
        continue
      }
      await publish(drafts.map((i) => i.itemId))
    } else if (action.type === 'pause' || action.type === 'activate' || action.type === 'sync' || action.type === 'close') {
      if (!published.length) { say(offer, 'oferta', false, 'Não há anúncios publicados.'); continue }
      const run = { pause: pauseListing, activate: activateListing, sync: syncListing, close: closeListing }[action.type]
      const note = action.type === 'close' ? ' será encerrado em definitivo' : ''
      for (const i of published) {
        if (options.preview) say(offer, i.sku, true, `${i.externalListingId ?? ''}${note}`)
        else await attempt(offer, i.sku, async () => { await run(session.companyId, i.listingId!, deps); return 'Feito.' })
      }
    } else if (action.type === 'retry') {
      const failed = targets.filter((i) => i.error || i.outdated)
      if (!failed.length) { say(offer, 'oferta', true, 'Nenhuma falha para reprocessar.'); continue }
      if (options.preview) { for (const i of failed) say(offer, i.sku, true, i.error ?? 'quantidade desatualizada no canal'); continue }
      for (const i of failed.filter((x) => x.listingId != null)) {
        await attempt(offer, i.sku, async () => { await syncListing(session.companyId, i.listingId!, deps); return 'Sincronizado.' })
      }
      const again = failed.filter((x) => x.listingId == null && x.status !== 'encerrado')
      if (again.length) await publish(again.map((i) => i.itemId))
    } else if (action.type === 'pictures') {
      if (group.provider !== 'mercadolivre') { say(offer, 'oferta', false, 'Sem integração para este canal.'); continue }
      const profiles = await d.loadProfiles(session.companyId, group.family_id)
      const p = mergeProfiles(profiles.family, profiles.byPieces[group.pieces])
      // A galeria do padrão por cima de uma configuração (a da oferta ou a efetiva de um publicado).
      const withGallery = (c: GroupConfig): GroupConfig => ({
        ...c,
        common_pictures: p.common_pictures?.length ? p.common_pictures : c.common_pictures,
        keep_own_pictures: p.common_pictures?.length ? true : c.keep_own_pictures,
        option_pictures: { ...c.option_pictures, ...Object.fromEntries(Object.entries(p.option_pictures ?? {}).filter(([k, v]) => config.option_keys.includes(k) && v.length)) },
      })
      const family = families.get(group.family_id) ?? await d.loadFamily(session.companyId, group.family_id)
      families.set(group.family_id, family)
      const photos = await d.loadPhotos(session.companyId, family)
      const rows = await d.groups.items(session.companyId, offer.id)
      const itemOf = (i: OfferItem) => {
        const row = rows.find((r) => r.id === i.itemId)!
        return { productId: row.product_id, variationId: row.product_variation_id, optionKey: row.option_key }
      }
      const gallery = (i: OfferItem) => withGallery(effectivePictureConfig(config, itemOf(i), i.listingId != null))
      const urlsOf = (i: OfferItem) => picturesForItem(gallery(i), photos, itemOf(i)).map((x) => x.url)
      if (options.preview) { for (const i of targets) say(offer, i.sku, urlsOf(i).length > 0, `${urlsOf(i).length} foto(s)${i.listingId ? ' serão reenviadas ao canal' : ' no rascunho'}`); continue }
      const base = published.length && drafts.length ? freezePublishedPictures(config, published.map(itemOf)) : config
      const next = withGallery(base)
      await d.groups.update(session.companyId, offer.id, { config: next })
      const sent = { ...(next.published_pictures ?? {}) }
      let changed = false
      for (const i of published) {
        await content(i, { pictureUrls: urlsOf(i) }, 'Fotos enviadas.')
        const { variationId, optionKey } = itemOf(i)
        if (!results[results.length - 1].ok || !sent[String(variationId)]) continue
        const used = gallery(i)
        sent[String(variationId)] = { common_pictures: used.common_pictures, option_pictures: used.option_pictures[optionKey] ?? [], keep_own_pictures: Boolean(used.keep_own_pictures) }
        changed = true
      }
      if (changed) await d.groups.update(session.companyId, offer.id, { config: { ...next, published_pictures: sent } })
      if (drafts.length) say(offer, 'rascunhos', true, 'Galeria aplicada.')
    } else if (action.type === 'attributes') {
      // Com `color`, vale só para aquela cor/composição da oferta; sem, para todas.
      const rows = await d.groups.items(session.companyId, offer.id)
      const inColor = (i: OfferItem) => !action.color || i.option.localeCompare(action.color, 'pt-BR', { sensitivity: 'base' }) === 0
      const optionKeys = new Set(targets.filter(inColor).map((i) => rows.find((r) => r.id === i.itemId)!.option_key))
      const scopedPublished = published.filter(inColor)
      const scopedDrafts = drafts.filter(inColor)
      if (!optionKeys.size) { say(offer, 'oferta', true, `Nada da cor "${action.color}" nesta oferta.`); continue }
      const values = action.attributes.map((a) => `${a.id}: ${a.value_name ?? a.value_id}`).join(' · ')
      if (options.preview) { say(offer, 'oferta', true, `${values}${action.color ? ` (somente ${action.color})` : ''} em ${scopedPublished.length} publicado(s) e ${scopedDrafts.length} rascunho(s)`); continue }
      for (const i of scopedPublished) await content(i, { attributes: action.attributes }, 'Atributos enviados.')
      // A configuração acompanha o que foi aceito; com falha, continua como estava.
      if (!results.some((r) => r.groupId === offer.id && !r.ok)) {
        const ids = new Set(action.attributes.map((a) => a.id))
        const without = (list: GroupAttribute[] | undefined) => (list ?? []).filter((a) => !ids.has(a.id))
        const variations = new Set(rows.filter((r) => optionKeys.has(r.option_key)).map((r) => String(r.product_variation_id)))
        const next: GroupConfig = {
          ...config,
          // O ajuste mais específico venceria o valor novo: sai de cena.
          item_attributes: Object.fromEntries(Object.entries(config.item_attributes).map(([k, v]) => [k, variations.has(k) ? without(v) : v])),
          option_attributes: action.color
            ? { ...config.option_attributes, ...Object.fromEntries([...optionKeys].map((k) => [k, [...without(config.option_attributes[k]), ...action.attributes]])) }
            : Object.fromEntries(Object.entries(config.option_attributes).map(([k, v]) => [k, without(v)])),
          common_attributes: action.color ? config.common_attributes : [...without(config.common_attributes), ...action.attributes],
        }
        await d.groups.update(session.companyId, offer.id, { config: next })
        if (scopedDrafts.length) say(offer, 'rascunhos', true, 'Atributos atualizados.')
      }
    } else if (action.type === 'price') {
      const nextPrices = { ...config.item_prices }
      let changed = false
      for (const i of targets) {
        if (i.status === 'encerrado') continue
        let next: number | null
        try { next = applyPriceOperation(i.price ?? i.erpPrice, i.erpPrice, action.operation) } catch (err) { say(offer, i.sku, false, (err as Error).message); continue }
        const values = { before: i.price, after: next ?? i.erpPrice }
        if (options.preview) { say(offer, i.sku, true, i.listingId ? 'anúncio publicado' : 'rascunho', values); continue }
        if (i.listingId) {
          try {
            const res = await updateListingPrice(session.companyId, i.listingId, next ?? i.erpPrice, session.userId, deps)
            if (res.result !== 'applied') { say(offer, i.sku, false, res.message ?? 'Preço não aplicado.', values); continue }
            if (next == null) await d.listings.repo.update(session.companyId, i.listingId, { channel_price: null })
          } catch (err) { say(offer, i.sku, false, err instanceof Error ? err.message : 'Falha.', values); continue }
        }
        if (next == null) delete nextPrices[String(i.variationId)]
        else nextPrices[String(i.variationId)] = next
        changed = true
        say(offer, i.sku, true, i.listingId ? 'Atualizado no canal.' : 'Rascunho atualizado.', values)
      }
      // O preço geral da oferta deixa de valer: cada item passa a ter o seu (ou o do ERP).
      if (changed) await d.groups.update(session.companyId, offer.id, { config: { ...config, price: null, item_prices: nextPrices } })
    } else if (action.type === 'apply_defaults') {
      // A configuração da oferta só é usada ao publicar o que ainda não está no ar:
      // anúncios publicados não são reenviados, alterados nem relidos por aqui.
      const note = (r: { missing: string | null; optional: string | null }) =>
        `${r.missing ? ` Continua ${r.missing}.` : ''}${r.optional ? ` Tabela opcional não preenchida (não impede publicar): ${r.optional}.` : ''}`
      const ignore = (message: string, report = { missing: null as string | null, optional: null as string | null }, ok = true) =>
        say(offer, 'oferta', ok, `Ignorada: ${message}${note(report)}`, { defaults: { status: 'ignored', ...report } })
      if (group.provider !== 'mercadolivre') { ignore('padrões do Mercado Livre não se aplicam a este canal.', undefined, false); continue }
      if (!drafts.length) { ignore('não há itens sem publicar.'); continue }
      try {
        const profiles = await d.loadProfiles(session.companyId, group.family_id)
        const p = mergeProfiles(profiles.family, profiles.byPieces[group.pieces])
        const rows = await d.groups.items(session.companyId, offer.id)
        const categoryConflict = published.length > 0 && p.category_id && config.category_id && p.category_id !== config.category_id
        const categoryId = categoryConflict ? config.category_id : p.category_id ?? config.category_id
        let grid: SizeGridAttributes | null = { grid_attribute_id: GRID_ID_ATTRIBUTE, row_attribute_id: GRID_ROW_ATTRIBUTE }
        let category: Awaited<ReturnType<typeof d.loadCategory>> | null = null
        const channel = categoryId ? await d.listings.resolveChannel(session.companyId).catch(() => null) : null
        if (categoryId && channel) {
          try {
            category = await d.loadCategory(channel, categoryId)
            grid = detectSizeGrid(category.attributes)
          } catch { /* sem a categoria não há como saber se a tabela é obrigatória */ }
        }
        // Obrigatória e ausente impede publicar; opcional é só informativo.
        const reportFor = async (c: GroupConfig) => {
          const found = grid ? missingSizeChart(c, grid, drafts, rows) : null
          if (!found) return { missing: null, optional: null }
          if (!category || !channel) return { missing: `${found.text} (obrigatoriedade não conferida no canal)`, optional: null }
          const first = rows.find((r) => r.id === drafts[0].itemId)!
          const { common, specific } = attributesForItem(c, { variationId: first.product_variation_id, optionKey: first.option_key, sizeId: first.size_id })
          const ids = new Set(category.attributes.filter((a) => a.required || a.new_required).map((a) => a.id.toUpperCase()))
          for (const id of await d.conditionalRequired(channel, categoryId!, [...common, ...specific])) ids.add(id.toUpperCase())
          return found.foreign || sizeGridRequired(categoryId!, ids, grid!) ? { missing: found.text, optional: null } : { missing: null, optional: found.text }
        }
        if (categoryConflict) {
          ignore(`o padrão usa a categoria ${p.category_id} e os anúncios publicados estão em ${config.category_id}.`, await reportFor(config), false)
          continue
        }

        const attributes = new Map([...config.common_attributes, ...(p.common_attributes ?? [])].map((a) => [a.id, a]))
        const chartId = (attributes.get(grid?.grid_attribute_id ?? GRID_ID_ATTRIBUTE)?.value_name ?? '').toString().trim()
        const merged = { ...config.size_attributes, ...(p.size_attributes ?? {}) }
        const description = p.description_template?.trim() ? renderTemplate(p.description_template, {
          kit: offer.pieces > 1 ? `Kit ${offer.pieces}` : '', qtd: String(offer.pieces), familia: offer.familyName,
          composicao: offer.modality === 'mixed' ? 'Sortido' : '', cor: new Set(offer.items.map((i) => i.option)).size === 1 && offer.modality !== 'mixed' ? offer.items[0]?.option ?? '' : '',
          marca: p.marca ?? attributeText(p, 'BRAND'), material: p.material ?? attributeText(p, 'MATERIAL'),
          tamanhos: [...new Set(offer.items.map((i) => i.size).filter(Boolean))].join(', '),
        }) : config.description
        const base = published.length
          ? freezePublishedPictures(config, published.map((i) => ({ variationId: i.variationId, optionKey: rows.find((r) => r.id === i.itemId)!.option_key })))
          : config
        const next: GroupConfig = {
          ...base, description, category_id: categoryId, domain_id: p.domain_id ?? config.domain_id,
          common_attributes: [...attributes.values()],
          option_attributes: withColorDefaults(config.option_attributes, p.option_attributes, config.option_keys),
          size_attributes: chartId ? dropForeignRows(merged, chartId, grid?.row_attribute_id).next : merged,
          common_pictures: p.common_pictures?.length ? p.common_pictures : config.common_pictures,
          keep_own_pictures: p.common_pictures?.length ? true : config.keep_own_pictures,
          option_pictures: { ...config.option_pictures, ...Object.fromEntries(Object.entries(p.option_pictures ?? {}).filter(([k, v]) => config.option_keys.includes(k) && v.length)) },
        }
        // Valor diferente do que já foi publicado pode separar o agrupamento no canal.
        const valueOf = (a: GroupAttribute | undefined) => `${a?.value_id ?? ''}|${a?.value_name ?? ''}`
        const changed = published.length
          ? config.common_attributes.filter((a) => valueOf(a) !== '|' && valueOf(a) !== valueOf(attributes.get(a.id))).map((a) => a.id)
          : []
        const report = await reportFor(next)
        if (!options.preview) await d.groups.update(session.companyId, offer.id, { config: next })
        say(offer, 'oferta', true, [
          `${options.preview ? 'Será atualizada' : 'Atualizada'}: ${drafts.length} item(ns) sem publicar${published.length ? `; ${published.length} publicado(s) preservado(s)` : ''}.`,
          changed.length ? `Atenção: ${changed.join(', ')} difere(m) do já publicado; o canal pode separar o agrupamento.` : '',
          note(report).trim(),
        ].filter(Boolean).join(' '), { defaults: { status: 'updated', ...report } })
      } catch (err) { say(offer, 'oferta', false, err instanceof Error ? err.message : 'Falha.') }
    } else if (action.type === 'title' || action.type === 'description') {
      // O nome vale para a oferta inteira: com itens no ar, só muda onde o canal permite alterar o publicado.
      const live = offer.items.some((i) => i.listingId != null)
      if (action.type === 'title' && published.length && (await d.listings.resolveChannel(session.companyId)).model !== 'legacy') {
        say(offer, 'oferta', false, 'Título de anúncio publicado não é alterável no modelo User Products (o Mercado Livre gera o título).')
        continue
      }
      const colors = new Set(offer.items.map((i) => i.option))
      const value = renderTemplate(action.value, {
        kit: offer.pieces > 1 ? `Kit ${offer.pieces}` : '', qtd: String(offer.pieces), familia: offer.familyName,
        composicao: offer.modality === 'mixed' ? 'Sortido' : '', cor: colors.size === 1 && offer.modality !== 'mixed' ? [...colors][0] : '',
        tamanhos: [...new Set(offer.items.map((i) => i.size).filter(Boolean))].join(', '),
      })
      if (options.preview) { say(offer, 'oferta', true, `${value}${published.length ? ` (${published.length} anúncio(s) publicado(s) também)` : ''}`); continue }
      for (const i of published) await content(i, action.type === 'title' ? { title: value } : { description: value }, 'Atualizado no canal.')
      if (action.type === 'description') {
        if (!results.some((r) => r.groupId === offer.id && !r.ok)) await d.groups.update(session.companyId, offer.id, { config: { ...config, description: value } })
      } else if (!live) {
        await d.groups.update(session.companyId, offer.id, { config: { ...config, family_name: value } })
      }
      if (drafts.length) say(offer, 'rascunhos', true, value)
    } else if (action.type === 'duplicate_type') {
      if (config.listing_type_id === action.listingType) { say(offer, 'oferta', false, 'Já é deste tipo.'); continue }
      const label = LISTING_TYPES[action.listingType]
      const offerKey = `${offer.id}-${action.listingType === 'gold_pro' ? 'premium' : 'classico'}`
      const siblings = await d.groups.list(session.companyId, group.family_id)
      if (siblings.some((s) => s.config.offer_key === offerKey)) { say(offer, 'oferta', true, `Cópia ${label} já existe.`); continue }
      if (options.preview) { say(offer, 'oferta', true, `Criar rascunho ${label}.`); continue }
      await attempt(offer, 'oferta', async () => {
        await copyGroup(d, session, group, { name: `${group.name.replace(/ · (Clássico|Premium)$/, '')} · ${label}`.slice(0, 120), config: { ...config, listing_type_id: action.listingType, offer_key: offerKey, price: null, item_prices: {} } })
        return `Rascunho ${label} criado (preço do ERP; ajuste se quiser).`
      })
    } else if (action.type === 'replicate') {
      const offerKey = `${action.provider}-${offer.id}`
      const siblings = await d.groups.list(session.companyId, group.family_id)
      if (siblings.some((s) => s.config.offer_key === offerKey)) { say(offer, 'oferta', true, 'Rascunho já existe.'); continue }
      if (options.preview) { say(offer, 'oferta', true, `Criar rascunho para ${action.provider}.`); continue }
      await attempt(offer, 'oferta', async () => {
        await copyGroup(d, session, group, {
          provider: action.provider, integration_id: null, name: `${group.name} · ${action.provider}`.slice(0, 120),
          // Categoria, atributos, tipo e tabela de medidas são do canal de origem: não são copiados.
          config: { ...config, category_id: null, domain_id: null, common_attributes: [], option_attributes: {}, size_attributes: {}, item_attributes: {}, offer_key: offerKey, listing_type_id: 'standard' },
        })
        return `Rascunho para ${action.provider} criado. Não há adapter: não é publicável ainda.`
      })
    } else if (action.type === 'delete') {
      if (published.length) { say(offer, 'oferta', false, 'Há anúncios publicados; nada é excluído no canal.'); continue }
      if (options.preview) { say(offer, 'oferta', true, 'Excluir rascunho.'); continue }
      await attempt(offer, 'oferta', async () => { await deleteListingGroup(session.companyId, offer.id, deps); return 'Rascunho excluído.' })
    }
  }
  return results
}

async function copyGroup(
  d: ReturnType<typeof resolve>, session: { companyId: number; userId: string }, source: GroupRow, patch: Partial<Omit<GroupRow, 'id'>>,
): Promise<void> {
  const { id: _id, ...row } = source
  // Cópia nasce sem anúncios: não leva o registro do que a origem publicou.
  if (patch.config) patch = { ...patch, config: { ...patch.config, published_pictures: undefined } }
  const items = await d.groups.items(session.companyId, source.id)
  const created = await d.groups.create({ ...row, company_id: session.companyId, ...patch } as Omit<GroupRow, 'id'>, session.userId)
  await d.groups.addItems(session.companyId, created.id, items.map(({ product_id, product_variation_id, option_key, size_id }) => ({ product_id, product_variation_id, option_key, size_id })))
}
