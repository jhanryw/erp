/**
 * Marketplace Hub — serviço GENÉRICO de anúncios (channel_listings).
 *
 * Fala com canais só via ChannelAdapter (src/lib/channels/types.ts). Regras
 * do core que valem para QUALQUER canal:
 *
 *   - Quantidade = camada central de disponibilidade (getVariationAvailability,
 *     modo 'online_priority'): produto normal → saldo físico; kit →
 *     derivada dos componentes. Nenhum `if kit` aqui; nenhum stock_balances.
 *     Sempre ABSOLUTA.
 *   - Habilitação manual do Qarvon (produto/variação ativos) é soberana:
 *     desativada → não publica; na sincronização envia quantidade 0 (o canal
 *     trata como sem estoque) e NUNCA reativa uma pausa manual.
 *   - SKU = sku_variation da variação vendável (kit: SKU do kit).
 *   - Preço = channel_price (preço do canal) ?? price_override ?? base_price.
 *   - company_id SEMPRE da sessão; tudo filtrado por ele (backend + RPC + trigger).
 *   - Publicação idempotente: lease em channel_listings ('publishing') antes
 *     de chamar o canal; queda no meio → reconciliação por SKU, nunca
 *     republicação cega.
 */

import { SELLER_ID_KEY, isForeignListing } from './accountIdentity'
import { randomUUID } from 'node:crypto'
import { createAdminClient } from '@/lib/supabase/admin'
import {
  isSellerPause,
  resolveLocalStatus,
  type ChannelAdapter,
  type ChannelAttributeValue,
  type ChannelProvider,
  type ChannelListingDraft,
  type ChannelListingSnapshot,
  type ListingLocalStatus,
  type ProductFiscalInfoDraft,
  type ShippingDimensionsDraft,
} from '@/lib/channels/types'
import {
  resolveProductShippingDimensions,
  type ProductShippingFields,
  type ResolvedShippingDimensions,
  type VariationShippingOverrides,
} from '@/services/catalog/shippingDimensions'
import { describeMercadoLivreError, isAccountBlock, isMercadoLivreError } from '@/lib/integrations/mercadolivre/errors'
import { applyKitAttributes, withPieceCount } from '@/lib/integrations/mercadolivre/kitAttributes'
import { withoutTerm } from '@/lib/channels/grouping'
import { logMercadoLivre, type MercadoLivreEvent, type MercadoLivreLogFields } from '@/lib/integrations/mercadolivre/log'
import { validatePictureUrls } from '@/lib/integrations/mercadolivre/listingPayload'
import { getVariationAvailability } from '@/services/inventory/availability.service'
import { loadVariationListingPictureUrls } from '@/services/catalog/productPictures'
import { createMercadoLivreAdapter } from '@/lib/integrations/mercadolivre/adapter'
import { estimateListingFee, type ListingFeeEstimate } from '@/lib/integrations/mercadolivre/catalog'
import { resolveMercadoLivreChannel } from './mercadolivreChannel'
import { isShopeeError } from '@/lib/integrations/shopee/errors'
import { logShopee, type ShopeeEvent } from '@/lib/integrations/shopee/log'
import { createShopeeAdapter } from '@/lib/integrations/shopee/adapter'
import { resolveShopeeChannel } from './shopeeChannel'

// ─── Tipos ────────────────────────────────────────────────────────────────────

export type ListingErrorCode =
  | 'not_connected' | 'needs_reauth' | 'not_found' | 'manual_disabled' | 'invalid_images'
  | 'missing_attributes' | 'invalid_price' | 'already_published' | 'in_progress'
  | 'needs_reconciliation' | 'not_published' | 'channel_error' | 'real_account_blocked' | 'validation_failed' | 'account_blocked'

export class ListingError extends Error {
  constructor(readonly code: ListingErrorCode, message: string, readonly details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ListingError'
  }
}

export interface ChannelContext {
  provider: ChannelProvider
  integrationId: number
  companyId: number
  sellerId: string
  siteId: string
  currencyId: string
  /** Modelo de publicação do canal (ML: user_products | legacy). */
  model: string
  accountLabel: string | null
  isTestAccount: boolean
  /** Shopee: shop_id da loja (= sellerId). */
  shopId?: string
  /** Presente = o canal informa que a conta NÃO pode publicar (códigos do motivo). */
  listingBlock?: string[] | null
}

/**
 * Qual conta de canal usar. Sem alvo = Mercado Livre (conta única por
 * empresa — comportamento anterior). Com alvo = a integração EXATA
 * (multi-loja: Shopee), sempre validada contra a empresa da sessão.
 */
export interface ChannelTarget {
  provider: ChannelProvider
  integrationId: number | null
}

export interface ListingRow {
  id: number
  company_id: number
  integration_id: number
  provider: string
  product_id: number
  product_variation_id: number
  seller_sku: string
  /** Chave estável da oferta dentro da variação (1 variação → N anúncios). */
  offer_key: string
  listing_type_id: string | null
  external_listing_id: string | null
  external_variant_id: string | null
  external_product_id: string | null
  external_group_id: string | null
  external_ids: Record<string, unknown>
  external_category_id: string | null
  external_status: string | null
  external_sub_status: string[] | null
  permalink: string | null
  local_status: ListingLocalStatus
  channel_price: number | null
  last_sent_price: number | null
  synced_quantity: number | null
  last_synced_at: string | null
  last_error: string | null
  publish_lease_until: string | null
  metadata: Record<string, unknown>
  /** Reconciliação periódica canal → Qarvon (202609271000). */
  last_reconciled_at?: string | null
  last_reconcile_error?: string | null
  /** Teto opcional da quantidade anunciada (202612231000). */
  max_quantity?: number | null
  stock_sync_pending?: boolean
  /** Carimbo de concorrência (trigger touch_updated_at). */
  updated_at?: string
}

export type BeginResult =
  | { result: 'claimed'; listing_id: number }
  | { result: 'already_published' | 'in_progress' | 'needs_reconciliation'; listing_id?: number }

export interface ListingsRepo {
  begin(args: {
    companyId: number; integrationId: number; provider: string; productId: number; productVariationId: number
    sellerSku: string; attemptId: string; leaseSeconds: number; channelPrice: number | null
    metadata: Record<string, unknown>; userId: string; offerKey: string; listingTypeId: string | null
  }): Promise<BeginResult>
  complete(companyId: number, listingId: number, attemptId: string | null, snap: ChannelListingSnapshot,
    sentPrice: number | null, quantity: number | null, warning: string | null): Promise<boolean>
  fail(companyId: number, listingId: number, attemptId: string | null, error: string): Promise<boolean>
  get(companyId: number, listingId: number): Promise<ListingRow | null>
  listByProduct(companyId: number, productId: number): Promise<ListingRow[]>
  update(companyId: number, listingId: number, patch: Partial<ListingRow>): Promise<void>
}

export interface VariationSource {
  id: number
  sku: string
  price_override: number | null
  active: boolean
  color: string | null
  size: string | null
  /** Overrides físicos da variação (NULL/ausente = herda do produto). */
  physical?: VariationShippingOverrides | null
}

export interface ProductSource {
  id: number
  name: string
  base_price: number
  active: boolean
  brand: string | null
  model: string | null
  is_kit: boolean
  /** Peças por kit (kits de família). */
  kitPieces?: number | null
  variations: VariationSource[]
  /** Peso/dimensões do produto (PIM). Ausente = não cadastrado. */
  physical?: ProductShippingFields | null
  /** Fiscal do produto (products.ncm/cest/origem/unidade_med). */
  fiscal?: ProductFiscalInfoDraft | null
}

export interface ListingSourceLoader {
  loadProduct(companyId: number, productId: number): Promise<ProductSource | null>
  /**
   * URLs de imagem já em ordem (variação primeiro, depois produto), só do
   * Media Hub. `allowLegacyPhotoUrl` (padrão true, comportamento do ML) cai
   * para products.photo_url quando o Media Hub não tem nada.
   */
  loadPictures(companyId: number, productId: number, variationId: number, opts?: { allowLegacyPhotoUrl?: boolean }): Promise<string[]>
}

export interface AvailabilityInfo {
  sellable_quantity: number
  manual_enabled: boolean
}

export interface ListingsServiceDeps {
  repo?: ListingsRepo
  source?: ListingSourceLoader
  availability?: (companyId: number, variationIds: number[]) => Promise<Map<number, AvailabilityInfo>>
  resolveChannel?: (companyId: number, target?: ChannelTarget) => Promise<ChannelContext>
  adapterFor?: (ctx: ChannelContext) => ChannelAdapter
  leaseSeconds?: number
  /** Tarifa ESTIMADA do canal (pré-venda). Nunca usada no financeiro. */
  estimateFee?: (ctx: ChannelContext, input: { price: number; categoryId: string; listingTypeId: string }) => Promise<ListingFeeEstimate | null>
  /** Itens de pedidos importados do produto (métricas por oferta). */
  loadOrderItems?: (companyId: number, productId: number) => Promise<OfferSaleRow[]>
}

export interface PublishVariationInput {
  productVariationId: number
  /** Preço específico do canal (null/ausente = herda o preço do Qarvon). */
  channelPrice?: number | null
  attributes?: ChannelAttributeValue[]
  /** Fotos escolhidas (URLs públicas, na ordem). Ausente = fotos da variação/produto. */
  pictureUrls?: string[]
  /** Teto da quantidade anunciada, aplicado já no envio e gravado no anúncio. */
  maxQuantity?: number | null
}

export interface PublishInput {
  productId: number
  categoryId: string
  /** Domínio do canal (ML: domain_id do preditor) — guardado p/ tabela de medidas e retry. */
  domainId?: string | null
  listingTypeId?: string
  /**
   * Oferta dentro da variação (idempotência): a mesma variação pode ter N
   * anúncios no mesmo canal (ex.: Clássico + Premium). Padrão = tipo de anúncio.
   */
  offerKey?: string | null
  /** Nome genérico (ML UP: family_name). Padrão: nome do produto. */
  familyName?: string | null
  description?: string | null
  commonAttributes?: ChannelAttributeValue[]
  variations: PublishVariationInput[]
  /** Ids de atributos obrigatórios da categoria (validados antes de chamar o canal). */
  requiredAttributeIds?: string[]
  /** Conta do canal (multi-loja). Ausente = Mercado Livre da empresa. */
  target?: ChannelTarget
  /** Parâmetros específicos do canal, repassados ao adaptador em draft.channelOptions. */
  channelOptions?: Record<string, unknown>
}

export type PublishOutcome =
  | { productVariationId: number; status: 'published' | 'reconciled'; listingId: number; externalListingId: string; warnings: string[] }
  | { productVariationId: number; status: 'skipped'; reason: ListingErrorCode; message: string; listingId?: number }
  | { productVariationId: number; status: 'failed'; reason: ListingErrorCode; message: string; listingId?: number }

// ─── Helpers ──────────────────────────────────────────────────────────────────

const OFFER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,59}$/

/** Chave da oferta: informada (slug) ou o tipo de anúncio; 'default' em último caso. */
export function normalizeOfferKey(offerKey: string | null | undefined, listingTypeId: string | null | undefined): string {
  const raw = (offerKey ?? '').trim().toLowerCase() || (listingTypeId ?? '').trim().toLowerCase() || 'default'
  const key = raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, 60)
  if (!OFFER_KEY_RE.test(key)) throw new ListingError('invalid_price', 'Identificador da oferta inválido (use letras, números, - e _).')
  return key
}

export const CURRENCY_BY_SITE: Readonly<Record<string, string>> = {
  MLB: 'BRL', MLA: 'ARS', MLM: 'MXN', MLC: 'CLP', MCO: 'COP', MLU: 'UYU', MPE: 'PEN',
}

export function resolveListingPrice(product: { base_price: number }, variation: { price_override: number | null }, channelPrice: number | null | undefined): number {
  const price = channelPrice ?? variation.price_override ?? product.base_price
  return Math.round(Number(price) * 100) / 100
}

/** Quantidade a enviar: vendável se habilitado manualmente; senão 0 (nunca negativo). */
/** Teto opcional da oferta: nunca anuncia mais que isso (não reserva estoque). */
export function capListingQuantity(quantity: number, maxQuantity: number | null | undefined): number {
  return maxQuantity == null ? quantity : Math.min(quantity, Math.max(0, maxQuantity))
}

export function resolveListingQuantity(info: AvailabilityInfo | undefined): number {
  if (!info || !info.manual_enabled) return 0
  return Math.max(0, Math.floor(info.sellable_quantity))
}

/** Resolução do PIM → forma genérica do draft (sem nenhum conceito de canal). */
export function toShippingDraft(r: ResolvedShippingDimensions): ShippingDimensionsDraft {
  return {
    weightKg: r.weightKg, lengthCm: r.lengthCm, widthCm: r.widthCm, heightCm: r.heightCm,
    dimensionsPartial: r.dimensionsPartial,
    invalid: r.issues.map((i) => `${i.field}@${i.source}`),
  }
}

function mergeAttributes(common: ChannelAttributeValue[] = [], specific: ChannelAttributeValue[] = []): ChannelAttributeValue[] {
  const byId = new Map<string, ChannelAttributeValue>()
  for (const a of [...common, ...specific]) if (a?.id) byId.set(a.id.toUpperCase(), { ...a, id: a.id.toUpperCase() })
  return [...byId.values()]
}

function errorText(err: unknown): string {
  if (err instanceof ListingError) return err.message
  if (isMercadoLivreError(err)) return describeMercadoLivreError(err)
  if (isShopeeError(err)) return `${err.kind}${err.httpStatus ? ` (${err.httpStatus})` : ''}: ${err.message}`
  return err instanceof Error ? err.message : 'erro inesperado'
}

/** Etapa em que a tentativa de publicação parou (auditoria + decisão de retry). */
export type AttemptStage = 'validate' | 'create_rejected' | 'create_unknown' | 'reconcile'

export interface AttemptRecord {
  at: string
  stage: AttemptStage
  error: string
  price: number | null
  quantity: number | null
  category_id: string | null
  /** Diagnóstico da resposta do canal (para o suporte). Nunca contém credencial. */
  http_status?: number | null
  code?: string | null
  causes?: string[]
  request_id?: string | null
  correlation_id?: string | null
}

const MAX_ATTEMPT_HISTORY = 10

/**
 * Registra a tentativa em metadata (last_attempt + attempts[]) e decide o
 * estado local: se é CERTO que nada foi criado no canal → 'draft'
 * (republicável); se é incerto → mantém 'error' (exige reconciliação).
 */
async function recordAttempt(
  repo: ListingsRepo, companyId: number, listingId: number, attempt: AttemptRecord, nothingCreated: boolean,
): Promise<void> {
  const row = await repo.get(companyId, listingId)
  if (!row) return
  const meta = (row.metadata ?? {}) as Record<string, unknown>
  const history = Array.isArray(meta.attempts) ? (meta.attempts as AttemptRecord[]) : []
  await repo.update(companyId, listingId, {
    ...(nothingCreated && !row.external_listing_id && row.local_status === 'error' ? { local_status: 'draft' as const } : {}),
    metadata: { ...meta, last_attempt: attempt, attempts: [...history, attempt].slice(-MAX_ATTEMPT_HISTORY) },
  })
}

/** Falha no POST /items que garante que o anúncio NÃO foi criado (rejeição explícita do canal). */
function isDefinitiveRejection(err: unknown): boolean {
  if (isShopeeError(err)) {
    // Shopee: falhas ANTES do add_item (imagem, requisitos) marcam nothingCreated.
    return err.nothingCreated || ['bad_request', 'forbidden', 'unauthorized', 'reauth_required', 'integration_not_found', 'integration_disabled', 'config'].includes(err.kind)
  }
  return isMercadoLivreError(err) && ['bad_request', 'forbidden', 'unauthorized', 'reauth_required', 'not_found'].includes(err.kind)
}

function errKind(err: unknown): string {
  return isMercadoLivreError(err) || isShopeeError(err) ? err.kind : 'error'
}

function channelLog(ctx: Pick<ChannelContext, 'provider' | 'companyId' | 'integrationId'>, event: string, fields: MercadoLivreLogFields = {}): void {
  if (ctx.provider === 'mercadolivre') {
    logMercadoLivre(`mercadolivre.listing.${event}` as MercadoLivreEvent, { company_id: ctx.companyId, integration_id: ctx.integrationId, ...fields })
  } else if (ctx.provider === 'shopee') {
    logShopee(`shopee.listing.${event}` as ShopeeEvent, {
      company_id: ctx.companyId, integration_id: ctx.integrationId, listing_id: fields.listing_id ?? null,
      product_variation_id: fields.product_variation_id ?? null, external_listing_id: fields.external_listing_id ?? null,
      quantity: fields.quantity ?? null, http_status: fields.http_status ?? null, reason: fields.reason ?? null,
    })
  }
}

/** Alvo do canal a partir de um vínculo existente (a integração EXATA do anúncio). */
function targetOf(row: Pick<ListingRow, 'provider' | 'integration_id'>): ChannelTarget | undefined {
  return row.provider === 'mercadolivre' ? undefined : { provider: row.provider as ChannelProvider, integrationId: row.integration_id }
}

/** Reconciliação por SKU pode não existir no canal nesta fase (Shopee): vira needs_reconciliation, nunca republicação. */
async function safeReconcile(companyId: number, listingId: number, deps: ListingsServiceDeps): Promise<ReconcileResult> {
  try {
    return await reconcileListing(companyId, listingId, deps)
  } catch (err) {
    return { outcome: 'ambiguous', message: `Reconciliação automática indisponível: ${errorText(err)}` }
  }
}

export function resolveDeps(deps: ListingsServiceDeps = {}) {
  return {
    repo: deps.repo ?? createSupabaseListingsRepo(),
    source: deps.source ?? createSupabaseListingSource(),
    availability: deps.availability ?? defaultAvailability,
    resolveChannel: deps.resolveChannel ?? defaultResolveChannel,
    adapterFor: deps.adapterFor ?? defaultAdapterFor,
    leaseSeconds: deps.leaseSeconds ?? 120,
    estimateFee: deps.estimateFee ?? defaultEstimateFee,
    loadOrderItems: deps.loadOrderItems ?? defaultLoadOrderItems,
  }
}

// ─── Publicação ───────────────────────────────────────────────────────────────

/**
 * Trava de homologação: só cria anúncios em conta de TESTE do canal até a
 * liberação explícita (CHANNEL_LISTINGS_ALLOW_REAL_ACCOUNTS=true). Evita
 * publicar na conta real da loja durante a Fase 2. Sincronizar/pausar
 * anúncios já existentes não é afetado.
 */
export function assertPublishAllowed(ctx: Pick<ChannelContext, 'isTestAccount'> & { provider?: ChannelProvider }, env: Record<string, string | undefined> = process.env): void {
  if (ctx.provider === 'shopee') {
    // Sem conta de teste confirmada na Shopee: liberação explícita e SEPARADA da do ML.
    if (env.SHOPEE_LISTINGS_ALLOW_PUBLISH === 'true') return
    throw new ListingError('real_account_blocked', 'Publicação na Shopee bloqueada: defina SHOPEE_LISTINGS_ALLOW_PUBLISH=true para liberar escritas nesta instalação.')
  }
  if (ctx.isTestAccount) return
  if (env.CHANNEL_LISTINGS_ALLOW_REAL_ACCOUNTS === 'true') return
  throw new ListingError('real_account_blocked', 'Publicação em conta REAL bloqueada nesta fase: conecte um usuário de TESTE do Mercado Livre.')
}

/** Bloqueio declarado pelo próprio canal (ML: /users/me → status.list.allow = false). */
export function assertAccountCanList(ctx: Pick<ChannelContext, 'listingBlock'>): void {
  if (!ctx.listingBlock) return
  const codes = ctx.listingBlock.join(', ')
  throw new ListingError('account_blocked', `A conta do Mercado Livre está impedida de publicar${codes ? ` (${codes})` : ''}. Regularize no Mercado Livre e tente de novo; nada foi enviado.`, { codes: ctx.listingBlock })
}

export async function publishListings(
  session: { companyId: number; userId: string },
  input: PublishInput,
  deps?: ListingsServiceDeps,
): Promise<{ channel: ChannelContext; results: PublishOutcome[] }> {
  const d = resolveDeps(deps)
  const ctx = await d.resolveChannel(session.companyId, input.target)
  if (input.target && (ctx.provider !== input.target.provider || (input.target.integrationId != null && ctx.integrationId !== input.target.integrationId) || ctx.companyId !== session.companyId)) {
    throw new ListingError('not_connected', 'Conta do canal não corresponde à solicitada.')
  }
  assertPublishAllowed(ctx)
  assertAccountCanList(ctx)
  // Oferta resolvida uma vez para o pedido inteiro (mesma chave em todas as variações).
  // Tipo de anúncio padrão é conceito do ML; outros canais não recebem um.
  const listingTypeId = input.listingTypeId ?? (ctx.provider === 'mercadolivre' ? 'gold_special' : undefined)
  input = { ...input, listingTypeId, offerKey: normalizeOfferKey(input.offerKey, listingTypeId) }
  const product = await d.source.loadProduct(session.companyId, input.productId)
  if (!product) throw new ListingError('not_found', 'Produto não encontrado.')

  const wanted = new Map(input.variations.map((v) => [v.productVariationId, v]))
  const variations = product.variations.filter((v) => wanted.has(v.id))
  const unknown = [...wanted.keys()].filter((id) => !variations.some((v) => v.id === id))

  const availability = await d.availability(session.companyId, variations.map((v) => v.id))
  const adapter = d.adapterFor(ctx)
  const results: PublishOutcome[] = unknown.map((id) => ({
    productVariationId: id, status: 'failed', reason: 'not_found', message: 'Variação não pertence a este produto/empresa.',
  }))

  for (const variation of variations) {
    results.push(await publishOne(d, ctx, adapter, session, product, variation, wanted.get(variation.id)!, input, availability.get(variation.id)))
  }
  return { channel: ctx, results }
}

async function publishOne(
  d: ReturnType<typeof resolveDeps>,
  ctx: ChannelContext,
  adapter: ChannelAdapter,
  session: { companyId: number; userId: string },
  product: ProductSource,
  variation: VariationSource,
  vInput: PublishVariationInput,
  input: PublishInput,
  info: AvailabilityInfo | undefined,
): Promise<PublishOutcome> {
  const pvid = variation.id
  const fail = (reason: ListingErrorCode, message: string, listingId?: number): PublishOutcome =>
    ({ productVariationId: pvid, status: 'failed', reason, message, listingId })

  // Habilitação manual é soberana: não publica o que o usuário desativou.
  if (!product.active || !variation.active || info?.manual_enabled === false) {
    return { productVariationId: pvid, status: 'skipped', reason: 'manual_disabled', message: 'Produto/variação desativado no Qarvon.' }
  }

  const price = resolveListingPrice(product, variation, vInput.channelPrice)
  if (!(price > 0)) return fail('invalid_price', 'Preço inválido.')

  const pictures = validatePictureUrls(vInput.pictureUrls
    ?? await d.source.loadPictures(session.companyId, product.id, pvid, { allowLegacyPhotoUrl: ctx.provider === 'mercadolivre' }))
  if (pictures.valid.length === 0) {
    return fail('invalid_images', `Nenhuma imagem válida (JPG/PNG pública).${pictures.invalid.length ? ` Recusadas: ${pictures.invalid.map((i) => i.reason).join('; ')}` : ''}`)
  }

  // Kit: a quantidade de peças vem da composição (nunca inventa cor).
  const kit = applyKitAttributes(mergeAttributes(input.commonAttributes, vInput.attributes), product, input.categoryId, input.requiredAttributeIds)
  if (kit.error) return fail('missing_attributes', kit.error)
  const attributes = kit.attributes
  const filled = new Set(attributes.filter((a) => (a.value_id ?? '').toString().trim() || (a.value_name ?? '').toString().trim()).map((a) => a.id))
  const missing = (input.requiredAttributeIds ?? [])
    .map((id) => id.toUpperCase())
    .filter((id) => id !== 'SELLER_SKU' && !filled.has(id) && !(id === 'GTIN' && filled.has('EMPTY_GTIN_REASON')))
  if (missing.length > 0) return fail('missing_attributes', `Atributos obrigatórios sem valor: ${missing.join(', ')}.`)

  const current = (await d.repo.listByProduct(session.companyId, product.id))
    .find((r) => r.product_variation_id === pvid && r.integration_id === ctx.integrationId
      && r.offer_key === input.offerKey && r.local_status !== 'closed')
  // Teto informado agora vale sobre o gravado; retentativa sem informar mantém o gravado.
  const maxQuantity = vInput.maxQuantity !== undefined ? vInput.maxQuantity : current?.max_quantity
  const quantity = capListingQuantity(resolveListingQuantity(info), maxQuantity)
  // User Products: o canal acrescenta a cor ao título; o nome da família não a repete.
  const productName = input.familyName?.trim()
    || (ctx.model === 'user_products' && !product.is_kit ? withoutTerm(product.name, variation.color) : product.name)
  // Kit de cor única já traz a cor no nome.
  const colorInName = product.is_kit && variation.color && productName.toLowerCase().includes(variation.color.toLowerCase())
  const titleParts = [productName, colorInName ? null : variation.color, variation.size].filter(Boolean)
  const draft: ChannelListingDraft = {
    sellerSku: variation.sku,
    productName,
    title: titleParts.join(' '),
    description: withPieceCount(input.description ?? null, product.kitPieces),
    categoryId: input.categoryId,
    price,
    currencyId: ctx.currencyId,
    quantity,
    pictureUrls: pictures.valid,
    attributes,
    channelOptions: { listing_type_id: input.listingTypeId ?? null, condition: 'new', ...(input.channelOptions ?? {}) },
    shippingDimensions: toShippingDraft(resolveProductShippingDimensions(product.physical, variation.physical)),
    fiscalInfo: product.fiscal ?? null,
  }

  // Vínculo em 'error' sem id externo = a tentativa anterior PODE ter criado o
  // anúncio (timeout/5xx no POST). Nunca republica às cegas: reconcilia por SKU
  // antes (vincula se achar; se não achar, a linha volta a 'draft' e segue).
  const existing = current
  if (existing && !existing.external_listing_id && existing.local_status === 'error') {
    const rec = await safeReconcile(session.companyId, existing.id, { ...d, resolveChannel: async () => ctx, adapterFor: () => adapter })
    if (rec.outcome === 'attached') {
      return { productVariationId: pvid, status: 'reconciled', listingId: existing.id, externalListingId: rec.externalListingId!, warnings: [] }
    }
    if (rec.outcome !== 'not_found') return fail('needs_reconciliation', rec.message, existing.id)
  }

  const attemptId = randomUUID()
  const begin = await d.repo.begin({
    companyId: session.companyId, integrationId: ctx.integrationId, provider: ctx.provider,
    productId: product.id, productVariationId: pvid, sellerSku: variation.sku, attemptId,
    leaseSeconds: d.leaseSeconds, channelPrice: vInput.channelPrice ?? null,
    metadata: {
      category_id: input.categoryId, domain_id: input.domainId ?? null, listing_type_id: draft.channelOptions.listing_type_id, family_name: productName,
      description: draft.description, attributes, model: ctx.model, offer_key: input.offerKey,
      ...(input.channelOptions ? { channel_options: input.channelOptions } : {}),
    },
    userId: session.userId,
    offerKey: input.offerKey!,
    listingTypeId: input.listingTypeId ?? null,
  })

  if (begin.result === 'already_published') {
    return { productVariationId: pvid, status: 'skipped', reason: 'already_published', message: `Variação já tem a oferta "${input.offerKey}" neste canal.`, listingId: begin.listing_id }
  }
  if (begin.result === 'in_progress') {
    return { productVariationId: pvid, status: 'skipped', reason: 'in_progress', message: 'Publicação desta variação já está em andamento.', listingId: begin.listing_id }
  }
  if (begin.result === 'needs_reconciliation') {
    // Tentativa anterior caiu entre a criação no canal e o salvamento:
    // procura pelo SKU antes de qualquer nova tentativa (nunca duplica).
    const rec = await safeReconcile(session.companyId, begin.listing_id!, { ...d, resolveChannel: async () => ctx, adapterFor: () => adapter })
    if (rec.outcome === 'attached') {
      return { productVariationId: pvid, status: 'reconciled', listingId: begin.listing_id!, externalListingId: rec.externalListingId!, warnings: [] }
    }
    return fail('needs_reconciliation', rec.message, begin.listing_id)
  }

  if (begin.result !== 'claimed') return fail('channel_error', `Resultado de reserva inesperado: ${begin.result}`)
  const listingId = begin.listing_id
  channelLog(ctx, 'publish_started', { listing_id: listingId, product_variation_id: pvid, quantity })
  let stage: 'validate' | 'create' = 'validate'
  const attemptOf = (st: AttemptStage, error: string, err?: unknown): AttemptRecord => ({
    at: new Date().toISOString(), stage: st, error, price, quantity, category_id: input.categoryId,
    ...(isMercadoLivreError(err) ? {
      http_status: err.httpStatus, code: err.mlError, causes: err.causes.map((c) => c.code ?? c.message),
      request_id: err.requestId, correlation_id: err.correlationId,
    } : {}),
  })
  try {
    // O teto é gravado ANTES de criar: se falhar, nada é publicado (e o fan-out já o respeita).
    if (vInput.maxQuantity !== undefined) await d.repo.update(session.companyId, listingId, { max_quantity: vInput.maxQuantity })
    // Validação no canal ANTES de criar (ML: POST /items/validate). Erro → nada é publicado.
    const validationWarnings: string[] = []
    if (adapter.validateListing) {
      const v = await adapter.validateListing(draft)
      validationWarnings.push(...v.warnings.map((w) => w.message))
      if (!v.ok) {
        const message = `Reprovado na validação do canal: ${v.errors.map((e) => (e.code ? `${e.code}: ${e.message}` : e.message)).join(' | ')}`
        if (await d.repo.fail(session.companyId, listingId, attemptId, message)) {
          await recordAttempt(d.repo, session.companyId, listingId, attemptOf('validate', message), true)
        }
        channelLog(ctx, 'publish_failed', { listing_id: listingId, product_variation_id: pvid, reason: 'validation_failed' })
        return fail('validation_failed', message, listingId)
      }
    }
    stage = 'create'
    const snap = await adapter.publishListing(draft)
    snap.warnings = [...validationWarnings, ...snap.warnings]
    const warning = snap.warnings.length ? `aviso: ${snap.warnings.join(' | ')}` : null
    const saved = await d.repo.complete(session.companyId, listingId, attemptId, ownedBy(snap, ctx), price, quantity, warning)
    if (!saved) {
      // Lease perdido: o anúncio EXISTE no canal; a reconciliação vincula.
      channelLog(ctx, 'publish_failed', { listing_id: listingId, product_variation_id: pvid, external_listing_id: snap.externalListingId, reason: 'lease_lost' })
      return fail('needs_reconciliation', `Anúncio ${snap.externalListingId} criado, mas o vínculo precisa ser reconciliado.`, listingId)
    }
    channelLog(ctx, 'published', { listing_id: listingId, product_variation_id: pvid, external_listing_id: snap.externalListingId, quantity })
    return { productVariationId: pvid, status: 'published', listingId, externalListingId: snap.externalListingId, warnings: snap.warnings }
  } catch (err) {
    const message = errorText(err)
    // Antes do POST /items (validação) ou rejeição explícita do POST: nada foi
    // criado → republicável. Timeout/5xx/rede no POST: pode ter sido criado →
    // continua 'error' e exige reconciliação por SKU.
    const nothingCreated = stage === 'validate' || isDefinitiveRejection(err)
    if (await d.repo.fail(session.companyId, listingId, attemptId, message)) {
      await recordAttempt(d.repo, session.companyId, listingId,
        attemptOf(stage === 'validate' ? 'validate' : nothingCreated ? 'create_rejected' : 'create_unknown', message, err), nothingCreated)
    }
    channelLog(ctx, 'publish_failed', {
      listing_id: listingId, product_variation_id: pvid,
      http_status: isMercadoLivreError(err) || isShopeeError(err) ? err.httpStatus : null,
      request_id: isMercadoLivreError(err) ? err.requestId : null,
      reason: errKind(err),
    })
    const reason = isAccountBlock(err) ? 'account_blocked'
      : (isMercadoLivreError(err) || isShopeeError(err)) && err.kind === 'reauth_required' ? 'needs_reauth' : 'channel_error'
    return fail(reason, message, listingId)
  }
}

/** Grava junto do vínculo a conta que o criou. */
function ownedBy(snap: ChannelListingSnapshot, ctx: ChannelContext): ChannelListingSnapshot {
  return { ...snap, externalIds: { ...snap.externalIds, [SELLER_ID_KEY]: ctx.sellerId } }
}

// ─── Sincronização / pausa / ativação ────────────────────────────────────────

async function loadPublished(d: ReturnType<typeof resolveDeps>, companyId: number, listingId: number): Promise<ListingRow> {
  const row = await d.repo.get(companyId, listingId)
  if (!row) throw new ListingError('not_found', 'Anúncio não encontrado.')
  if (!row.external_listing_id) throw new ListingError('not_published', 'Anúncio ainda não publicado (sem id externo).')
  return row
}

function refOf(row: ListingRow) {
  return { externalListingId: row.external_listing_id!, externalVariantId: row.external_variant_id, externalProductId: row.external_product_id }
}

function snapshotPatch(row: ListingRow, snap: ChannelListingSnapshot, localStatus?: ListingLocalStatus): Partial<ListingRow> {
  return {
    external_status: snap.externalStatus,
    external_sub_status: snap.externalSubStatus,
    permalink: snap.permalink ?? row.permalink,
    external_product_id: snap.externalProductId ?? row.external_product_id,
    external_group_id: snap.externalGroupId ?? row.external_group_id,
    external_ids: { ...(row.external_ids ?? {}), ...snap.externalIds },
    local_status: localStatus ?? resolveLocalStatus(row.local_status, snap.externalStatus, snap.externalSubStatus),
  }
}

/**
 * Sincronização manual: envia quantidade ABSOLUTA atual (camada central) e,
 * se mudou, o preço. Nunca altera a pausa manual: com o anúncio pausado pelo
 * vendedor NÃO envia quantidade (no ML, zerar e repor o estoque pode reativá-lo).
 */
export async function syncListing(
  companyId: number,
  listingId: number,
  deps?: ListingsServiceDeps,
  options: { quantityOnly?: boolean } = {},
): Promise<ListingRow> {
  const d = resolveDeps(deps)
  const row = await loadPublished(d, companyId, listingId)
  // Encerrado não recebe mais nada (o canal recusaria a cada rodada).
  if (row.local_status === 'closed') return row
  const ctx = await d.resolveChannel(companyId, targetOf(row))
  assertPublishAllowed(ctx)
  if (isForeignListing(row, ctx)) throw new ListingError('not_connected', 'Anúncio pertence a uma conta que não está mais conectada.')
  const adapter = d.adapterFor(ctx)

  const product = await d.source.loadProduct(companyId, row.product_id)
  const variation = product?.variations.find((v) => v.id === row.product_variation_id)
  if (!product || !variation) throw new ListingError('not_found', 'Produto/variação do anúncio não encontrado.')

  const info = (await d.availability(companyId, [row.product_variation_id])).get(row.product_variation_id)
  const quantity = capListingQuantity(product.active && variation.active ? resolveListingQuantity(info) : 0, row.max_quantity)
  const warnings: string[] = []

  try {
    // 1. Estoque (absoluto, camada central) — nunca carrega preço. A resposta
    //    do canal traz o preço ATUAL do item: é a observação do passo 2.
    // O estado é lido AGORA no canal: a pausa pode ter sido feita fora do ERP.
    const live = await adapter.fetchListing(refOf(row))
    const held = isSellerPause(live.externalStatus, live.externalSubStatus) || (live.externalStatus === 'paused' && row.local_status === 'paused')
    let snap = held ? live : await adapter.updateQuantity(refOf(row), quantity)
    warnings.push(...snap.warnings)
    if (snap.price == null) snap = await adapter.fetchListing(refOf(row))
    const observed = snap.price

    // 2. Divergência externa → preço próprio externo; NÃO envia preço.
    const nowIso = new Date().toISOString()
    const external = externalPriceTransition(row, observed, nowIso)
    const externalChange = external?.channel_price != null
    let patch: Partial<ListingRow> = { ...(external ?? {}) }
    let current: ListingRow = { ...row, ...patch }

    // 3. Só se não houve mudança externa, a oferta ainda HERDA e o preço do
    //    Qarvon mudou: envia o preço herdado. Preço próprio nunca recebe o
    //    preço-base. Fan-out de estoque (quantityOnly) nunca envia preço.
    // Sem preço conhecido localmente não há como distinguir mudança externa:
    // nunca envia (não sobrescreve o canal às cegas).
    if (!options.quantityOnly && !externalChange && current.channel_price == null && offerKnownPrice(row) != null) {
      const inherited = resolveListingPrice(product, variation, null)
      if (!samePrice(observed, inherited)) {
        snap = await adapter.updatePrice(refOf(row), inherited)
        warnings.push(...snap.warnings)
        const meta = (current.metadata ?? {}) as Record<string, unknown>
        if (samePrice(snap.price, inherited)) {
          patch = { ...patch, last_sent_price: inherited, metadata: { ...meta, last_seen_external_price: inherited, price_source: 'qarvon_inherited' } }
        } else {
          patch = { ...patch, metadata: { ...meta, last_seen_external_price: snap.price } }
        }
        current = { ...current, ...patch }
      }
    }

    await d.repo.update(companyId, listingId, {
      ...snapshotPatch(row, snap),
      ...patch,
      ...(held ? {} : { synced_quantity: quantity }),
      last_synced_at: nowIso,
      last_error: warnings.length ? `aviso: ${[...new Set(warnings)].join(' | ')}` : null,
    })
    channelLog(ctx, 'synced', { listing_id: listingId, external_listing_id: row.external_listing_id, quantity, reason: externalChange ? 'external_price_change' : null })
  } catch (err) {
    await d.repo.update(companyId, listingId, { last_error: errorText(err) })
    channelLog(ctx, 'sync_failed', { listing_id: listingId, external_listing_id: row.external_listing_id, reason: errKind(err) })
    throw err
  }
  return (await d.repo.get(companyId, listingId))!
}

export async function pauseListing(companyId: number, listingId: number, deps?: ListingsServiceDeps): Promise<ListingRow> {
  const d = resolveDeps(deps)
  const row = await loadPublished(d, companyId, listingId)
  if (row.local_status === 'closed') throw new ListingError('validation_failed', 'Anúncio encerrado: não dá para pausar ou reativar.')
  const ctx = await d.resolveChannel(companyId, targetOf(row))
  assertPublishAllowed(ctx)
  if (isForeignListing(row, ctx)) throw new ListingError('not_connected', 'Anúncio pertence a uma conta que não está mais conectada.')
  const snap = await d.adapterFor(ctx).pauseListing(refOf(row))
  await d.repo.update(companyId, listingId, { ...snapshotPatch(row, snap, 'paused'), last_error: null })
  channelLog(ctx, 'paused', { listing_id: listingId, external_listing_id: row.external_listing_id })
  return (await d.repo.get(companyId, listingId))!
}

/** Anúncio publicado, não encerrado, da conta conectada e liberado para alteração. */
async function loadEditable(d: ReturnType<typeof resolveDeps>, companyId: number, listingId: number) {
  const row = await loadPublished(d, companyId, listingId)
  if (row.local_status === 'closed') throw new ListingError('validation_failed', 'Anúncio encerrado não pode mais ser alterado.')
  const ctx = await d.resolveChannel(companyId, targetOf(row))
  assertPublishAllowed(ctx)
  if (isForeignListing(row, ctx)) throw new ListingError('not_connected', 'Anúncio pertence a uma conta que não está mais conectada.')
  return { row, ctx, adapter: d.adapterFor(ctx) }
}

/** Encerramento definitivo. Só é registrado quando o canal confirma status 'closed'. */
export async function closeListing(companyId: number, listingId: number, deps?: ListingsServiceDeps): Promise<ListingRow> {
  const d = resolveDeps(deps)
  const { row, ctx, adapter } = await loadEditable(d, companyId, listingId)
  if (!adapter.closeListing) throw new ListingError('validation_failed', 'Este canal não tem operação de encerramento.')
  const snap = await adapter.closeListing(refOf(row))
  if (snap.externalStatus !== 'closed') {
    await d.repo.update(companyId, listingId, { ...snapshotPatch(row, snap), last_error: `O canal não encerrou o anúncio (situação ${snap.externalStatus ?? '—'}).` })
    throw new ListingError('channel_error', 'O canal não confirmou o encerramento.')
  }
  await d.repo.update(companyId, listingId, { ...snapshotPatch(row, snap, 'closed'), stock_sync_pending: false, last_error: null })
  channelLog(ctx, 'synced', { listing_id: listingId, external_listing_id: row.external_listing_id, reason: 'closed' })
  return (await d.repo.get(companyId, listingId))!
}

export interface ListingContentPatch {
  title?: string
  description?: string
  pictureUrls?: string[]
  attributes?: ChannelAttributeValue[]
}

// Identificam a variação vendida: trocar seria anunciar outro produto.
const IDENTITY_ATTRIBUTES = new Set(['SELLER_SKU', 'COLOR', 'SIZE', 'GTIN', 'PANTIES_NUMBER_BY_PACK', 'UNITS_PER_PACK', 'IS_KIT'])

/** Conteúdo de um anúncio publicado. O que o canal não permite falha com o motivo; nada é dado como feito sem resposta dele. */
export async function updateListingContent(companyId: number, listingId: number, patch: ListingContentPatch, deps?: ListingsServiceDeps): Promise<ListingRow> {
  const d = resolveDeps(deps)
  const { row, ctx, adapter } = await loadEditable(d, companyId, listingId)
  if (patch.title !== undefined && ctx.model !== 'legacy') {
    throw new ListingError('validation_failed', 'Título não alterável: neste modelo (User Products) o Mercado Livre gera o título, e a alteração do nome de família não está confirmada na documentação. Ajuste no painel do canal ou publique um anúncio novo.')
  }
  const blocked = (patch.attributes ?? []).filter((a) => IDENTITY_ATTRIBUTES.has(a.id)).map((a) => a.id)
  if (blocked.length) throw new ListingError('validation_failed', `Atributo que identifica a variação não pode mudar: ${blocked.join(', ')}.`)
  if (patch.pictureUrls) {
    const { valid, invalid } = validatePictureUrls(patch.pictureUrls)
    if (!valid.length || invalid.length) throw new ListingError('invalid_images', invalid[0]?.reason ?? 'Nenhuma foto para enviar.')
  }

  try {
    if (patch.description !== undefined) {
      if (!adapter.updateDescription) throw new ListingError('validation_failed', 'Este canal não permite alterar a descrição por aqui.')
      await adapter.updateDescription(refOf(row), patch.description)
    }
    if (patch.title !== undefined || patch.pictureUrls || patch.attributes) {
      const product = await d.source.loadProduct(companyId, row.product_id)
      const sku = product?.variations.find((v) => v.id === row.product_variation_id)?.sku
      if (!sku) throw new ListingError('not_found', 'Produto/variação do anúncio não encontrado.')
      const snap = await adapter.updateListing(refOf(row), { title: patch.title, pictureUrls: patch.pictureUrls, attributes: patch.attributes, sellerSku: sku })
      await d.repo.update(companyId, listingId, snapshotPatch(row, snap))
      if (patch.title !== undefined && snap.title !== patch.title) throw new ListingError('channel_error', 'O canal não aplicou o título.')
    }
    await d.repo.update(companyId, listingId, { last_error: null })
    channelLog(ctx, 'synced', { listing_id: listingId, external_listing_id: row.external_listing_id, reason: 'content_updated' })
  } catch (err) {
    await d.repo.update(companyId, listingId, { last_error: `Conteúdo não atualizado: ${errorText(err)}` })
    throw err
  }
  return (await d.repo.get(companyId, listingId))!
}

/** Define o teto anunciado e reenvia a quantidade na próxima rodada do fan-out. */
export async function setListingMaxQuantity(companyId: number, listingId: number, maxQuantity: number | null, deps?: ListingsServiceDeps): Promise<ListingRow> {
  const d = resolveDeps(deps)
  const row = await d.repo.get(companyId, listingId)
  if (!row) throw new ListingError('not_found', 'Anúncio não encontrado.')
  await d.repo.update(companyId, listingId, { max_quantity: maxQuantity, stock_sync_pending: true })
  return (await d.repo.get(companyId, listingId))!
}

// ─── Preço por oferta (Fase 4) ────────────────────────────────────────────────

const MAX_PRICE_HISTORY = 20

export interface PriceHistoryEntry {
  at: string
  previous: number | null
  /** Qarvon: preço pedido. Externo: preço observado no canal. */
  requested: number
  result: 'applied' | 'not_applied' | 'failed' | 'external_change'
  channel_price_after: number | null
  error: string | null
  user_id: string | null
  /** Quem alterou: o Qarvon (envio) ou o canal (detectado). Entradas antigas sem campo = qarvon. */
  source?: 'qarvon' | 'external'
}

/**
 * Semântica de preço da oferta:
 *   channel_price NULL      → HERDANDO o preço do Qarvon (variação ?? produto)
 *   channel_price preenchido → PREÇO PRÓPRIO efetivo da oferta (definido pelo
 *                              Qarvon via "Editar preço" ou detectado no canal)
 *   last_sent_price          → último preço ENVIADO pelo Qarvon ao canal
 *   metadata.last_seen_external_price / price_source / external_price_detected_at
 *                            → preço observado no canal e origem da última mudança
 * Uma oferta com preço próprio nunca volta a herdar automaticamente, e o
 * preço-base do produto nunca muda por causa do canal.
 */
export function offerKnownPrice(row: Pick<ListingRow, 'channel_price' | 'last_sent_price' | 'metadata'>): number | null {
  if (row.channel_price != null) return Number(row.channel_price)
  const seen = ((row.metadata ?? {}) as Record<string, unknown>).last_seen_external_price
  if (row.last_sent_price != null) return Number(row.last_sent_price)
  return seen == null ? null : Number(seen)
}

const samePrice = (a: number | null | undefined, b: number | null | undefined) =>
  a != null && b != null && Math.abs(Number(a) - Number(b)) <= 0.009

/**
 * Preço observado no canal diverge do preço conhecido → mudança EXTERNA:
 * a oferta passa a ter preço próprio = preço do canal (não é erro).
 * Retorna o patch (sem enviar nada ao canal) ou null se não houve mudança.
 */
export function externalPriceTransition(row: ListingRow, observed: number | null, nowIso: string): Partial<ListingRow> | null {
  if (observed == null) return null
  const meta = (row.metadata ?? {}) as Record<string, unknown>
  const known = offerKnownPrice(row)
  if (known == null) {
    // Sem referência local (vínculo antigo): só registra o que o canal mostra.
    return { metadata: { ...meta, last_seen_external_price: observed } }
  }
  if (samePrice(known, observed)) {
    return samePrice(meta.last_seen_external_price as number | null, observed) ? null : { metadata: { ...meta, last_seen_external_price: observed } }
  }
  const entry: PriceHistoryEntry = {
    at: nowIso, previous: known, requested: observed, result: 'external_change', channel_price_after: observed,
    error: null, user_id: null, source: 'external',
  }
  const hist = Array.isArray(meta.price_history) ? (meta.price_history as PriceHistoryEntry[]) : []
  return {
    channel_price: observed,
    metadata: {
      ...meta,
      price_source: 'external',
      last_seen_external_price: observed,
      external_price_detected_at: nowIso,
      price_history: [...hist, entry].slice(-MAX_PRICE_HISTORY),
    },
  }
}

const MAX_OFFER_PRICE = 1_000_000

function pushPriceHistory(row: ListingRow, entry: PriceHistoryEntry): Record<string, unknown> {
  const meta = (row.metadata ?? {}) as Record<string, unknown>
  const hist = Array.isArray(meta.price_history) ? (meta.price_history as PriceHistoryEntry[]) : []
  return { ...meta, price_history: [...hist, entry].slice(-MAX_PRICE_HISTORY) }
}

/**
 * Preço próprio de UMA oferta. Não mexe no preço-base do produto, em outras
 * ofertas, na Nuvemshop nem no PDV. Estado local só vira sucesso depois da
 * CONFIRMAÇÃO do canal (preço devolvido = preço pedido); caso contrário fica
 * registrado como falha/não aplicado, com o erro, no histórico da oferta.
 */
export async function updateListingPrice(
  companyId: number,
  listingId: number,
  price: number,
  userId: string | null,
  deps?: ListingsServiceDeps,
): Promise<{ row: ListingRow; result: PriceHistoryEntry['result']; message: string | null }> {
  const d = resolveDeps(deps)
  const requested = Math.round(Number(price) * 100) / 100
  if (!Number.isFinite(requested) || requested <= 0 || requested > MAX_OFFER_PRICE || Math.abs(requested - Number(price)) > 0.0001) {
    throw new ListingError('invalid_price', 'Preço inválido (maior que zero, até 2 casas decimais).')
  }
  const row = await loadPublished(d, companyId, listingId)
  const ctx = await d.resolveChannel(companyId, targetOf(row))
  assertPublishAllowed(ctx)
  if (isForeignListing(row, ctx)) throw new ListingError('not_connected', 'Anúncio pertence a uma conta que não está mais conectada.')
  const previous = row.channel_price ?? row.last_sent_price
  const base = { at: new Date().toISOString(), previous: previous == null ? null : Number(previous), requested, user_id: userId, source: 'qarvon' as const }

  let snap: ChannelListingSnapshot
  try {
    snap = await d.adapterFor(ctx).updatePrice(refOf(row), requested)
  } catch (err) {
    const message = errorText(err)
    await d.repo.update(companyId, listingId, {
      last_error: `Preço não atualizado: ${message}`,
      metadata: pushPriceHistory(row, { ...base, result: 'failed', channel_price_after: row.channel_price, error: message }),
    })
    channelLog(ctx, 'sync_failed', { listing_id: listingId, external_listing_id: row.external_listing_id, reason: 'price_failed' })
    throw err
  }

  const confirmed = snap.price != null && Math.abs(snap.price - requested) <= 0.009
  if (!confirmed) {
    const message = `O canal não aplicou o preço (atual ${snap.price ?? '—'}).${snap.warnings.length ? ` ${snap.warnings.join(' | ')}` : ''}`
    await d.repo.update(companyId, listingId, {
      ...snapshotPatch(row, snap),
      last_error: message,
      metadata: { ...pushPriceHistory(row, { ...base, result: 'not_applied', channel_price_after: row.channel_price, error: message }), last_seen_external_price: snap.price },
    })
    return { row: (await d.repo.get(companyId, listingId))!, result: 'not_applied', message }
  }

  await d.repo.update(companyId, listingId, {
    ...snapshotPatch(row, snap),
    channel_price: requested,
    last_sent_price: requested,
    last_synced_at: new Date().toISOString(),
    last_error: null,
    metadata: { ...pushPriceHistory(row, { ...base, result: 'applied', channel_price_after: requested, error: null }),
      price_source: 'qarvon', last_seen_external_price: requested },
  })
  channelLog(ctx, 'synced', { listing_id: listingId, external_listing_id: row.external_listing_id, reason: 'price_updated' })
  return { row: (await d.repo.get(companyId, listingId))!, result: 'applied', message: null }
}

/** Tarifa ESTIMADA pré-venda (canal). Só leitura — nada é gravado no financeiro nem no anúncio. */
export async function estimateOfferFee(
  companyId: number,
  input: { price: number; categoryId: string; listingTypeId: string },
  deps?: ListingsServiceDeps,
): Promise<ListingFeeEstimate | null> {
  const d = resolveDeps(deps)
  if (!(input.price > 0)) throw new ListingError('invalid_price', 'Preço inválido.')
  const ctx = await d.resolveChannel(companyId)
  return d.estimateFee(ctx, input)
}

/** Idem, para uma oferta existente (categoria/tipo da própria oferta; preço informado ou o efetivo). */
export async function estimateListingOfferFee(
  companyId: number,
  listingId: number,
  price: number | null,
  deps?: ListingsServiceDeps,
): Promise<ListingFeeEstimate | null> {
  const d = resolveDeps(deps)
  const row = await d.repo.get(companyId, listingId)
  if (!row) throw new ListingError('not_found', 'Anúncio não encontrado.')
  const meta = (row.metadata ?? {}) as Record<string, unknown>
  const categoryId = row.external_category_id ?? (meta.category_id as string | undefined) ?? null
  const listingTypeId = row.listing_type_id ?? (meta.listing_type_id as string | undefined) ?? null
  if (!categoryId || !listingTypeId) return null
  let effective = price
  if (effective == null) {
    const product = await d.source.loadProduct(companyId, row.product_id)
    const variation = product?.variations.find((v) => v.id === row.product_variation_id)
    if (!product || !variation) throw new ListingError('not_found', 'Produto/variação do anúncio não encontrado.')
    effective = resolveListingPrice(product, variation, row.channel_price)
  }
  return estimateOfferFee(companyId, { price: effective, categoryId, listingTypeId }, deps)
}

// ─── Métricas por oferta (Fase 4) ─────────────────────────────────────────────

/** Uma linha de item de pedido IMPORTADO (venda ativa) com os totais do pedido. */
export interface OfferSaleRow {
  channel_order_id: number
  channel_listing_id: number | null
  product_variation_id: number
  quantity: number
  unit_price: number
  sale_fee: number | null
  order_gross: number | null
  order_fees: number | null
  order_shipping: number | null
  order_other: number | null
}

export interface OfferMetrics {
  units: number
  orders: number
  gross: number
  fees: number
  shipping_and_costs: number
  net: number
  avg_ticket: number | null
}

/**
 * Agrega por oferta usando SÓ custos reais do pedido: tarifa da linha
 * (sale_fee) ou, sem ela, a tarifa do pedido rateada pelo bruto; frete e
 * outros custos rateados pelo bruto. Pedidos cancelados não entram.
 * Chave null = vendas cuja oferta exata não foi identificada.
 */
export function aggregateOfferMetrics(rows: OfferSaleRow[]): Map<number | null, OfferMetrics> {
  const r2 = (n: number) => Math.round(n * 100) / 100
  const acc = new Map<number | null, { units: number; orders: Set<number>; gross: number; fees: number; costs: number }>()
  for (const row of rows) {
    const lineGross = row.unit_price * row.quantity
    const share = row.order_gross && row.order_gross > 0 ? lineGross / row.order_gross : 0
    const fee = row.sale_fee != null ? Number(row.sale_fee) : (row.order_fees ?? 0) * share
    const costs = ((row.order_shipping ?? 0) + (row.order_other ?? 0)) * share
    const a = acc.get(row.channel_listing_id) ?? { units: 0, orders: new Set<number>(), gross: 0, fees: 0, costs: 0 }
    a.units += row.quantity
    a.orders.add(row.channel_order_id)
    a.gross += lineGross
    a.fees += fee
    a.costs += costs
    acc.set(row.channel_listing_id, a)
  }
  const out = new Map<number | null, OfferMetrics>()
  for (const [k, a] of acc) {
    out.set(k, {
      units: a.units, orders: a.orders.size, gross: r2(a.gross), fees: r2(a.fees), shipping_and_costs: r2(a.costs),
      net: r2(a.gross - a.fees - a.costs), avg_ticket: a.orders.size ? r2(a.gross / a.orders.size) : null,
    })
  }
  return out
}

/**
 * Reativa uma pausa MANUAL. Bloqueado se o produto/variação estiver
 * desativado no Qarvon (a habilitação manual do Qarvon prevalece).
 */
export async function activateListing(companyId: number, listingId: number, deps?: ListingsServiceDeps): Promise<ListingRow> {
  const d = resolveDeps(deps)
  const row = await loadPublished(d, companyId, listingId)
  if (row.local_status === 'closed') throw new ListingError('validation_failed', 'Anúncio encerrado: não dá para pausar ou reativar.')
  const ctx = await d.resolveChannel(companyId, targetOf(row))
  assertPublishAllowed(ctx)
  if (isForeignListing(row, ctx)) throw new ListingError('not_connected', 'Anúncio pertence a uma conta que não está mais conectada.')
  const product = await d.source.loadProduct(companyId, row.product_id)
  const variation = product?.variations.find((v) => v.id === row.product_variation_id)
  if (!product || !variation || !product.active || !variation.active) {
    throw new ListingError('manual_disabled', 'Reative o produto/variação no Qarvon antes de reativar o anúncio.')
  }
  // A pausa não recebeu estoque: envia o saldo atual antes de reativar.
  const info = (await d.availability(companyId, [row.product_variation_id])).get(row.product_variation_id)
  const quantity = capListingQuantity(resolveListingQuantity(info), row.max_quantity)
  const adapter = d.adapterFor(ctx)
  await adapter.updateQuantity(refOf(row), quantity)
  const snap = await adapter.activateListing(refOf(row))
  // Sem estoque o canal pode manter pausado por out_of_stock — isso NÃO é pausa manual.
  await d.repo.update(companyId, listingId, { ...snapshotPatch(row, snap, 'active'), synced_quantity: quantity, last_error: null })
  channelLog(ctx, 'activated', { listing_id: listingId, external_listing_id: row.external_listing_id })
  return (await d.repo.get(companyId, listingId))!
}

// ─── Reconciliação ────────────────────────────────────────────────────────────

export interface ReconcileResult {
  outcome: 'attached' | 'not_found' | 'ambiguous' | 'nothing_to_do'
  externalListingId?: string
  message: string
}

/**
 * Para vínculos presos em 'publishing' (lease vencido) ou 'error' sem id
 * externo: procura no canal pelo seller_sku. 1 resultado → vincula; 0 →
 * libera para nova publicação; >1 → não escolhe sozinho (manual).
 */
export async function reconcileListing(companyId: number, listingId: number, deps?: ListingsServiceDeps): Promise<ReconcileResult> {
  const d = resolveDeps(deps)
  const row = await d.repo.get(companyId, listingId)
  if (!row) throw new ListingError('not_found', 'Anúncio não encontrado.')
  if (row.external_listing_id) return { outcome: 'nothing_to_do', externalListingId: row.external_listing_id, message: 'Anúncio já vinculado.' }
  if (row.local_status === 'publishing' && row.publish_lease_until && new Date(row.publish_lease_until).getTime() > Date.now()) {
    throw new ListingError('in_progress', 'Publicação em andamento; aguarde antes de reconciliar.')
  }

  const ctx = await d.resolveChannel(companyId, targetOf(row))
  if (isForeignListing(row, ctx)) throw new ListingError('not_connected', 'Anúncio pertence a uma conta que não está mais conectada.')
  const found = await d.adapterFor(ctx).findListingsBySellerSku(row.seller_sku)
  const alreadyLinked = new Set((await d.repo.listByProduct(companyId, row.product_id)).map((r) => r.external_listing_id).filter(Boolean))
  let candidates = found.filter((s) => !alreadyLinked.has(s.externalListingId) && s.externalStatus !== 'closed')
  // Multi-oferta: o mesmo SKU pode ter N anúncios (Clássico, Premium…).
  // Desempata pela condição comercial e categoria DESTA oferta — nunca escolhe no chute.
  if (candidates.length > 1) {
    const wantedType = row.listing_type_id ?? ((row.metadata ?? {}) as Record<string, unknown>).listing_type_id ?? null
    const wantedCategory = ((row.metadata ?? {}) as Record<string, unknown>).category_id ?? null
    const narrowed = candidates.filter((c) =>
      (wantedType == null || c.listingTypeId == null || c.listingTypeId === wantedType)
      && (wantedCategory == null || c.externalCategoryId == null || c.externalCategoryId === wantedCategory))
    if (narrowed.length >= 1) candidates = narrowed
  }

  if (candidates.length === 1) {
    const snap = candidates[0]
    await d.repo.complete(companyId, listingId, null, ownedBy(snap, ctx), snap.price, snap.quantity, 'aviso: vinculado por reconciliação (SKU)')
    // Oferta herdando com preço do item diferente do preço do Qarvon → o preço
    // foi alterado no canal: vira preço próprio externo (histórico registrado).
    if (row.channel_price == null && snap.price != null) {
      const product = await d.source.loadProduct(companyId, row.product_id)
      const variation = product?.variations.find((v) => v.id === row.product_variation_id)
      const linked = await d.repo.get(companyId, listingId)
      if (product && variation && linked) {
        const expected = resolveListingPrice(product, variation, null)
        const transition = externalPriceTransition({ ...linked, channel_price: null, last_sent_price: expected }, snap.price, new Date().toISOString())
        if (transition?.channel_price != null) await d.repo.update(companyId, listingId, transition)
      }
    }
    channelLog(ctx, 'reconciled', { listing_id: listingId, external_listing_id: snap.externalListingId, reason: 'attached' })
    return { outcome: 'attached', externalListingId: snap.externalListingId, message: `Vinculado ao anúncio ${snap.externalListingId}.` }
  }
  if (candidates.length === 0) {
    // Nada no canal com este SKU: o vínculo volta a ser republicável ('draft')
    // na MESMA linha (preserva idempotência). Ids externos são limpos; o erro
    // anterior fica em metadata.last_attempt/attempts para auditoria.
    const note = 'Reconciliação: nenhum anúncio com este SKU no canal — pode publicar novamente.'
    if (row.local_status === 'publishing') {
      const released = await d.repo.fail(companyId, listingId, null, note) // só com lease vencido (fencing)
      if (!released) throw new ListingError('in_progress', 'Publicação em andamento; aguarde antes de reconciliar.')
    }
    const meta = (row.metadata ?? {}) as Record<string, unknown>
    const history = Array.isArray(meta.attempts) ? (meta.attempts as AttemptRecord[]) : []
    const rec: AttemptRecord = { at: new Date().toISOString(), stage: 'reconcile', error: note, price: null, quantity: null, category_id: null }
    await d.repo.update(companyId, listingId, {
      local_status: 'draft',
      external_listing_id: null, external_variant_id: null, external_product_id: null, external_group_id: null,
      external_ids: {}, external_status: null, external_sub_status: null, permalink: null,
      publish_lease_until: null,
      last_error: note,
      metadata: {
        ...meta,
        // last_attempt continua sendo a última tentativa de PUBLICAÇÃO (o erro original)
        last_attempt: meta.last_attempt ?? (row.last_error ? { ...rec, stage: 'create_unknown', error: row.last_error } : undefined),
        attempts: [...history, rec].slice(-MAX_ATTEMPT_HISTORY),
        reconcile_candidates: undefined,
      },
    })
    channelLog(ctx, 'reconciled', { listing_id: listingId, reason: 'not_found' })
    return { outcome: 'not_found', message: 'Nenhum anúncio com este SKU no canal; a variação pode ser publicada novamente.' }
  }
  const ids = candidates.map((c) => c.externalListingId)
  await d.repo.update(companyId, listingId, {
    last_error: `Reconciliação: ${ids.length} anúncios com o mesmo SKU (${ids.join(', ')}) — vincule manualmente.`,
    metadata: { ...(row.metadata ?? {}), reconcile_candidates: ids },
  })
  channelLog(ctx, 'reconciled', { listing_id: listingId, reason: 'ambiguous' })
  return { outcome: 'ambiguous', message: `Mais de um anúncio com o SKU ${row.seller_sku}: ${ids.join(', ')}.` }
}

// ─── Leitura para a UI ───────────────────────────────────────────────────────

export interface ListingView {
  id: number
  product_variation_id: number
  seller_sku: string
  offer_key: string
  listing_type_id: string | null
  /** own = preço próprio da oferta; inherited = herdando o preço do Qarvon. */
  price_mode: 'own' | 'inherited'
  /** Origem da última mudança de preço: qarvon | external | qarvon_inherited | null. */
  price_source: string | null
  last_seen_external_price: number | null
  external_price_detected_at: string | null
  /** Reconciliação periódica (somente leitura no canal). */
  last_reconciled_at: string | null
  last_reconcile_error: string | null
  /** Status do canal com o motivo (pausa/moderação), em texto. */
  external_status_reason: string | null
  observed_quantity: number | null
  reconcile_divergences: Array<{ code: string; message: string }>
  local_status: ListingLocalStatus
  external_status: string | null
  external_sub_status: string[]
  external_listing_id: string | null
  external_product_id: string | null
  external_group_id: string | null
  permalink: string | null
  price: number | null
  channel_price: number | null
  synced_quantity: number | null
  last_synced_at: string | null
  last_error: string | null
  /** Sem id externo e sem risco de duplicar: UI mostra "Publicar novamente". */
  can_publish: boolean
  /** Sem id externo, mas a última tentativa pode ter criado o anúncio: UI mostra "Reconciliar". */
  needs_reconciliation: boolean
  /** Última tentativa de publicação (histórico; nunca bloqueia nova tentativa). */
  last_attempt: { at: string; stage: string; error: string; price: number | null } | null
  /** Dados usados na última tentativa, para pré-preencher o formulário. */
  previous_input: {
    category_id: string | null
    domain_id: string | null
    family_name: string | null
    description: string | null
    listing_type_id: string | null
    attributes: ChannelAttributeValue[]
  } | null
  /** Teto anunciado desta oferta (null = sem teto). */
  max_quantity?: number | null
}

export function toListingView(row: ListingRow): ListingView {
  const meta = (row.metadata ?? {}) as Record<string, unknown>
  const la = meta.last_attempt as AttemptRecord | undefined
  const unlinked = !row.external_listing_id
  const leaseAlive = row.local_status === 'publishing' && row.publish_lease_until != null && new Date(row.publish_lease_until).getTime() > Date.now()
  return {
    id: row.id,
    product_variation_id: row.product_variation_id,
    seller_sku: row.seller_sku,
    offer_key: row.offer_key,
    price_mode: row.channel_price != null ? 'own' : 'inherited',
    price_source: (((row.metadata ?? {}) as Record<string, unknown>).price_source as string | undefined) ?? null,
    last_seen_external_price: ((row.metadata ?? {}) as Record<string, unknown>).last_seen_external_price == null ? null
      : Number(((row.metadata ?? {}) as Record<string, unknown>).last_seen_external_price),
    external_price_detected_at: (((row.metadata ?? {}) as Record<string, unknown>).external_price_detected_at as string | undefined) ?? null,
    last_reconciled_at: row.last_reconciled_at ?? null,
    last_reconcile_error: row.last_reconcile_error ?? null,
    external_status_reason: (meta.reconcile as { status_reason?: string | null } | undefined)?.status_reason ?? null,
    observed_quantity: (meta.reconcile as { observed?: { quantity?: number | null } } | undefined)?.observed?.quantity ?? null,
    reconcile_divergences: Array.isArray((meta.reconcile as { divergences?: unknown } | undefined)?.divergences)
      ? ((meta.reconcile as { divergences: Array<{ code: string; message: string }> }).divergences)
      : [],
    listing_type_id: row.listing_type_id ?? ((row.metadata ?? {}) as Record<string, unknown>).listing_type_id as string ?? null,
    local_status: row.local_status,
    external_status: row.external_status,
    external_sub_status: row.external_sub_status ?? [],
    external_listing_id: row.external_listing_id,
    external_product_id: row.external_product_id,
    external_group_id: row.external_group_id,
    permalink: row.permalink,
    price: row.last_sent_price,
    max_quantity: row.max_quantity ?? null,
    channel_price: row.channel_price,
    synced_quantity: row.synced_quantity,
    last_synced_at: row.last_synced_at,
    last_error: row.last_error,
    can_publish: unlinked && row.local_status === 'draft',
    needs_reconciliation: unlinked && (row.local_status === 'error' || (row.local_status === 'publishing' && !leaseAlive)),
    last_attempt: la ? { at: la.at, stage: la.stage, error: la.error, price: la.price ?? null } : null,
    previous_input: meta.category_id
      ? {
          category_id: (meta.category_id as string) ?? null,
          domain_id: (meta.domain_id as string) ?? null,
          family_name: (meta.family_name as string) ?? null,
          description: (meta.description as string) ?? null,
          listing_type_id: (meta.listing_type_id as string) ?? null,
          attributes: Array.isArray(meta.attributes) ? (meta.attributes as ChannelAttributeValue[]) : [],
        }
      : null,
  }
}

export interface ChannelOfferView extends ListingView {
  /** Preço efetivo desta oferta (preço do canal ?? preço do Qarvon). */
  effective_price: number
  /** O que mudou desde a última tentativa que falhou (o erro exibido é histórico). */
  attempt_outdated: string[]
  /** Vendas reais desta oferta (pedidos importados, não cancelados). */
  metrics: OfferMetrics | null
  /** Últimas alterações de preço (auditoria). */
  price_history: PriceHistoryEntry[]
}

export interface ChannelProductOverview {
  variations: Array<{
    id: number
    sku: string
    color: string | null
    size: string | null
    is_kit: boolean
    manual_enabled: boolean
    price: number
    sellable_quantity: number
    picture_count: number
    picture_problems: string[]
    /** TODAS as ofertas vivas da variação neste canal (1 variação → N anúncios). */
    listings: ChannelOfferView[]
    unidentified_offer_metrics: OfferMetrics | null
  }>
  product: { id: number; name: string; brand: string | null; model: string | null; is_kit: boolean }
}

/** Visão do produto para a seção "Canais de venda" (sem nada sensível). */
function outdatedReasons(listing: ListingRow | undefined, currentPrice: number, info: AvailabilityInfo | undefined): string[] {
  if (!listing || listing.external_listing_id) return []
  const la = (listing.metadata as Record<string, unknown> | null)?.last_attempt as AttemptRecord | undefined
  if (!la) return []
  const reasons: string[] = []
  if (la.price != null && Math.abs(Number(la.price) - currentPrice) > 0.009) reasons.push(`preço mudou (${la.price} → ${currentPrice})`)
  const qty = capListingQuantity(resolveListingQuantity(info), listing.max_quantity)
  if (la.quantity != null && la.quantity !== qty) reasons.push(`quantidade mudou (${la.quantity} → ${qty})`)
  return reasons
}

export async function getChannelProductOverview(companyId: number, productId: number, deps?: ListingsServiceDeps): Promise<ChannelProductOverview> {
  const d = resolveDeps(deps)
  const product = await d.source.loadProduct(companyId, productId)
  if (!product) throw new ListingError('not_found', 'Produto não encontrado.')
  const [availability, listings, saleRows] = await Promise.all([
    d.availability(companyId, product.variations.map((v) => v.id)),
    d.repo.listByProduct(companyId, productId),
    d.loadOrderItems(companyId, productId).catch(() => [] as OfferSaleRow[]),
  ])
  const metricsByListing = aggregateOfferMetrics(saleRows)
  const unidentifiedByVariation = new Map<number, OfferSaleRow[]>()
  for (const r of saleRows) if (r.channel_listing_id == null) unidentifiedByVariation.set(r.product_variation_id, [...(unidentifiedByVariation.get(r.product_variation_id) ?? []), r])
  const live = listings.filter((l) => l.local_status !== 'closed')

  const variations = await Promise.all(product.variations.map(async (v) => {
    const pics = validatePictureUrls(await d.source.loadPictures(companyId, product.id, v.id))
    const info = availability.get(v.id)
    const offers: ChannelOfferView[] = live
      .filter((l) => l.product_variation_id === v.id)
      .sort((a, b) => a.id - b.id)
      .map((l) => {
        const effective = resolveListingPrice(product, v, l.channel_price)
        return {
          ...toListingView(l), effective_price: effective, attempt_outdated: outdatedReasons(l, effective, info),
          metrics: metricsByListing.get(l.id) ?? null,
          price_history: (((l.metadata ?? {}) as Record<string, unknown>).price_history as PriceHistoryEntry[] | undefined)?.slice(-5) ?? [],
        }
      })
    return {
      id: v.id,
      sku: v.sku,
      color: v.color,
      size: v.size,
      is_kit: product.is_kit,
      manual_enabled: product.active && v.active && info?.manual_enabled !== false,
      price: resolveListingPrice(product, v, null),
      sellable_quantity: info?.sellable_quantity ?? 0,
      picture_count: pics.valid.length,
      picture_problems: pics.invalid.map((i) => i.reason),
      listings: offers,
      /** Vendas desta variação sem oferta exata identificada (listing_resolution ambígua). */
      unidentified_offer_metrics: unidentifiedByVariation.has(v.id) ? aggregateOfferMetrics(unidentifiedByVariation.get(v.id)!).get(null) ?? null : null,
    }
  }))
  return { product: { id: product.id, name: product.name, brand: product.brand, model: product.model, is_kit: product.is_kit }, variations }
}

// ─── Implementações de produção ──────────────────────────────────────────────

async function defaultAvailability(companyId: number, variationIds: number[]): Promise<Map<number, AvailabilityInfo>> {
  const res = await getVariationAvailability(companyId, variationIds, 'online_priority')
  if (!res.ok) throw new ListingError('channel_error', `Falha ao calcular disponibilidade: ${res.error}`)
  const out = new Map<number, AvailabilityInfo>()
  for (const [id, a] of res.data) out.set(id, { sellable_quantity: a.sellable_quantity, manual_enabled: a.manual_enabled })
  return out
}

async function defaultEstimateFee(ctx: ChannelContext, input: { price: number; categoryId: string; listingTypeId: string }): Promise<ListingFeeEstimate | null> {
  return estimateListingFee({ integrationId: ctx.integrationId, companyId: ctx.companyId }, ctx.siteId, input)
}

async function defaultLoadOrderItems(companyId: number, productId: number): Promise<OfferSaleRow[]> {
  const admin = createAdminClient() as any
  const { data: vars } = await admin.from('product_variations').select('id, products!inner(company_id)').eq('product_id', productId).eq('products.company_id', companyId)
  const ids = ((vars ?? []) as Array<{ id: number }>).map((v) => v.id)
  if (ids.length === 0) return []
  const { data, error } = await admin.from('channel_order_items')
    .select('channel_order_id, channel_listing_id, product_variation_id, quantity, unit_price, sale_fee, channel_orders!inner(processing_state, gross_amount, marketplace_fees, shipping_cost_seller, other_costs)')
    .eq('company_id', companyId).in('product_variation_id', ids).eq('channel_orders.processing_state', 'imported')
  if (error) throw new Error(error.message)
  return ((data ?? []) as Array<Record<string, any>>).map((r) => ({
    channel_order_id: r.channel_order_id, channel_listing_id: r.channel_listing_id, product_variation_id: r.product_variation_id,
    quantity: Number(r.quantity), unit_price: Number(r.unit_price), sale_fee: r.sale_fee == null ? null : Number(r.sale_fee),
    order_gross: r.channel_orders?.gross_amount == null ? null : Number(r.channel_orders.gross_amount),
    order_fees: r.channel_orders?.marketplace_fees == null ? null : Number(r.channel_orders.marketplace_fees),
    order_shipping: r.channel_orders?.shipping_cost_seller == null ? null : Number(r.channel_orders.shipping_cost_seller),
    order_other: r.channel_orders?.other_costs == null ? null : Number(r.channel_orders.other_costs),
  }))
}

async function defaultResolveChannel(companyId: number, target?: ChannelTarget): Promise<ChannelContext> {
  if (target?.provider === 'shopee') return resolveShopeeChannel(companyId, target.integrationId ?? 0)
  return resolveMercadoLivreChannel(companyId)
}

/** Registro de adaptadores por provider — único ponto que conhece as implementações. */
function defaultAdapterFor(ctx: ChannelContext): ChannelAdapter {
  if (ctx.provider === 'shopee') {
    return createShopeeAdapter({ integrationId: ctx.integrationId, companyId: ctx.companyId, shopId: ctx.shopId ?? ctx.sellerId })
  }
  return createMercadoLivreAdapter({
    integrationId: ctx.integrationId, companyId: ctx.companyId, sellerId: ctx.sellerId,
    model: ctx.model === 'user_products' ? 'user_products' : 'legacy',
  })
}

// '*' em vez de lista fixa: colunas novas (max_quantity) não quebram a leitura antes da migration.
export const LISTING_COLUMNS = '*'

export function createSupabaseListingsRepo(): ListingsRepo {
  const admin = createAdminClient() as any
  return {
    async begin(a) {
      const { data, error } = await admin.rpc('rpc_begin_channel_listing_publish', {
        p_company_id: a.companyId, p_integration_id: a.integrationId, p_provider: a.provider,
        p_product_id: a.productId, p_product_variation_id: a.productVariationId, p_seller_sku: a.sellerSku,
        p_attempt_id: a.attemptId, p_lease_seconds: a.leaseSeconds, p_channel_price: a.channelPrice,
        p_metadata: a.metadata, p_user_id: a.userId, p_offer_key: a.offerKey, p_listing_type_id: a.listingTypeId,
      })
      if (error) throw new ListingError('channel_error', `Falha ao reservar publicação: ${error.message}`)
      return data as BeginResult
    },
    async complete(companyId, listingId, attemptId, snap, sentPrice, quantity, warning) {
      const { data, error } = await admin.rpc('rpc_complete_channel_listing_publish', {
        p_company_id: companyId, p_listing_id: listingId, p_attempt_id: attemptId,
        p_external_listing_id: snap.externalListingId, p_external_variant_id: snap.externalVariantId,
        p_external_product_id: snap.externalProductId, p_external_group_id: snap.externalGroupId,
        p_external_ids: snap.externalIds, p_external_category_id: snap.externalCategoryId,
        p_external_status: snap.externalStatus, p_external_sub_status: snap.externalSubStatus,
        p_permalink: snap.permalink, p_sent_price: sentPrice, p_synced_quantity: quantity, p_warning: warning,
      })
      if (error) throw new ListingError('channel_error', `Falha ao salvar vínculo: ${error.message}`)
      return data === true
    },
    async fail(companyId, listingId, attemptId, message) {
      const { data } = await admin.rpc('rpc_fail_channel_listing_publish', {
        p_company_id: companyId, p_listing_id: listingId, p_attempt_id: attemptId, p_error: message,
      })
      return data === true
    },
    async get(companyId, listingId) {
      const { data } = await admin.from('channel_listings').select(LISTING_COLUMNS).eq('id', listingId).eq('company_id', companyId).maybeSingle()
      return (data ?? null) as ListingRow | null
    },
    async listByProduct(companyId, productId) {
      const { data } = await admin.from('channel_listings').select(LISTING_COLUMNS).eq('company_id', companyId).eq('product_id', productId).order('id')
      return (data ?? []) as ListingRow[]
    },
    async update(companyId, listingId, patch) {
      const { error } = await admin.from('channel_listings').update(patch).eq('id', listingId).eq('company_id', companyId)
      if (error) throw new ListingError('channel_error', `Falha ao atualizar anúncio: ${error.message}`)
    },
  }
}

/** Peças por kit (só kits de família); ausência ou migration pendente → null. */
async function loadKitPieces(admin: any, companyId: number, productId: number): Promise<number | null> {
  const { data } = await admin.from('kit_specs').select('pieces').eq('company_id', companyId).eq('product_id', productId).maybeSingle()
  return data?.pieces ?? null
}

export function createSupabaseListingSource(): ListingSourceLoader {
  const admin = createAdminClient() as any
  return {
    async loadProduct(companyId, productId) {
      const { data: p } = await admin
        .from('products')
        .select('id, name, base_price, active, modelo, product_kind, brands:brand_id ( name )')
        .eq('id', productId)
        .eq('company_id', companyId)
        .maybeSingle()
      if (!p) return null
      const { data: vars } = await admin
        .from('product_variations')
        .select(`id, sku_variation, price_override, active,
          product_variation_attributes ( variation_types:variation_type_id ( slug ), variation_values:variation_value_id ( value ) )`)
        .eq('product_id', productId)
        .order('id')
      const attr = (v: any, slug: string) => (v.product_variation_attributes ?? []).find((a: any) => a.variation_types?.slug === slug)?.variation_values?.value ?? null
      // Dados físicos/fiscais em consulta SEPARADA e tolerante: se a migration
      // 202609281100 ainda não estiver aplicada, a publicação ML segue igual
      // (campos ficam ausentes) em vez de "Produto não encontrado".
      const { data: px, error: pxErr } = await admin
        .from('products')
        .select('weight_kg, package_length_cm, package_width_cm, package_height_cm, ncm, cest, origem, unidade_med')
        .eq('id', productId).eq('company_id', companyId).maybeSingle()
      const { data: vx, error: vxErr } = await admin
        .from('product_variations')
        .select('id, weight_kg_override, package_length_cm_override, package_width_cm_override, package_height_cm_override')
        .eq('product_id', productId)
      const vPhys = new Map<number, VariationShippingOverrides>(vxErr ? [] : (vx ?? []).map((r: any) => [r.id, r]))
      return {
        id: p.id,
        name: p.name,
        base_price: Number(p.base_price),
        active: p.active,
        brand: p.brands?.name ?? null,
        model: p.modelo && !['kit', 'sem_modelo'].includes(p.modelo) ? p.modelo : null,
        is_kit: p.product_kind === 'kit',
        kitPieces: p.product_kind === 'kit' ? await loadKitPieces(admin, companyId, productId) : null,
        physical: pxErr || !px ? null : px,
        fiscal: pxErr || !px ? null : {
          ncm: px.ncm ?? null, cest: px.cest ?? null,
          origin: px.origem != null ? Number(px.origem) : null, measureUnit: px.unidade_med ?? null,
        },
        variations: (vars ?? []).map((v: any) => ({
          id: v.id, sku: v.sku_variation, price_override: v.price_override != null ? Number(v.price_override) : null,
          active: v.active, color: attr(v, 'cor'), size: attr(v, 'tamanho'),
          physical: vPhys.get(v.id) ?? null,
        })),
      }
    },
    async loadPictures(companyId, productId, variationId, opts) {
      return loadVariationListingPictureUrls(companyId, productId, variationId, opts?.allowLegacyPhotoUrl === false ? undefined : async () => {
        const { data } = await admin.from('products').select('photo_url').eq('id', productId).eq('company_id', companyId).maybeSingle()
        return data?.photo_url ?? null
      })
    },
  }
}
