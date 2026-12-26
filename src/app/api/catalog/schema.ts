import { z } from 'zod'

const attribute = z.object({ id: z.string().min(1).max(60), value_id: z.string().max(60).nullish(), value_name: z.string().max(255).nullish() })
const money = z.number().positive().max(1_000_000)
const pictures = z.array(z.string().uuid()).max(12)

export const profileSchema = z.object({
  pieces: z.number().int().min(0).max(100),
  channel: z.enum(['', 'mercadolivre']),
  /** Os tamanhos enviados substituem; os demais do padrão são preservados. */
  preserve_sizes: z.boolean().optional(),
  config: z.object({
    name: z.string().trim().max(120).nullish(),
    category_id: z.string().regex(/^[A-Z]{3}\d+$/).nullish(),
    domain_id: z.string().max(80).nullish(),
    common_attributes: z.array(attribute).max(60).optional(),
    size_attributes: z.record(z.array(attribute).max(60)).optional(),
    /** Por cor (id da cor): ex.: MAIN_COLOR. */
    option_attributes: z.record(z.array(attribute).max(20)).optional(),
    title_template: z.string().max(160).nullish(),
    description_template: z.string().max(50_000).nullish(),
    prices: z.object({ gold_special: money.nullish(), gold_pro: money.nullish() }).optional(),
    common_pictures: pictures.optional(),
    option_pictures: z.record(pictures).optional(),
    marca: z.string().max(60).nullish(),
    material: z.string().max(60).nullish(),
  }).strict(),
})

export const selectionSchema = z.object({
  pieces: z.array(z.number().int().min(1).max(100)).min(1).max(20),
  all: z.boolean(),
  byColor: z.array(z.string().max(40)).max(40),
  custom: z.array(z.object({ label: z.string().max(60), colorKeys: z.array(z.string().max(40)).min(1).max(40) })).max(10),
  mixed: z.boolean(),
  fixed: z.boolean(),
  combined: z.boolean(),
  sizeIds: z.array(z.number().int().positive()).max(20),
  listingTypes: z.array(z.enum(['gold_special', 'gold_pro'])).min(1),
})

export const offersSchema = z.discriminatedUnion('step', [
  z.object({ step: z.literal('plan'), selection: selectionSchema }),
  z.object({ step: z.literal('create'), selection: selectionSchema, keys: z.array(z.string().max(60)).min(1).max(200) }),
])

export const kitEditSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('erp_price'), price: money }),
  z.object({ type: z.literal('variation_price'), variationId: z.number().int().positive(), price: money.nullable() }),
  z.object({ type: z.literal('variation_active'), variationId: z.number().int().positive(), active: z.boolean() }),
])

const priceOperation = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set'), value: money }),
  z.object({ type: z.literal('add'), value: z.number().min(-1_000_000).max(1_000_000) }),
  z.object({ type: z.literal('percent'), value: z.number().min(-90).max(500) }),
  z.object({ type: z.literal('reset') }),
])

const action = z.discriminatedUnion('type', [
  z.object({ type: z.literal('publish') }),
  z.object({ type: z.literal('pause') }),
  z.object({ type: z.literal('activate') }),
  z.object({ type: z.literal('sync') }),
  z.object({ type: z.literal('close') }),
  z.object({ type: z.literal('retry') }),
  z.object({ type: z.literal('pictures') }),
  z.object({ type: z.literal('attributes'), attributes: z.array(attribute).min(1).max(20), color: z.string().max(80).nullish() }),
  z.object({ type: z.literal('price'), operation: priceOperation }),
  z.object({ type: z.literal('title'), value: z.string().trim().min(1).max(160) }),
  z.object({ type: z.literal('description'), value: z.string().trim().min(1).max(50_000) }),
  z.object({ type: z.literal('apply_defaults') }),
  z.object({ type: z.literal('duplicate_type'), listingType: z.enum(['gold_special', 'gold_pro']) }),
  z.object({ type: z.literal('replicate'), provider: z.enum(['shopee', 'amazon', 'tiktok_shop']) }),
  z.object({ type: z.literal('delete') }),
])

/** Sem preview, exige confirmação explícita. Publicação em lotes pequenos (limite de tempo da requisição). */
export const bulkSchema = z.object({
  group_ids: z.array(z.number().int().positive()).min(1).max(50),
  action,
  /** Operação individual: só estes itens das ofertas. */
  item_ids: z.array(z.number().int().positive()).min(1).max(200).optional(),
  preview: z.boolean(),
  confirm: z.boolean().optional(),
}).refine((v) => v.preview || v.confirm === true, { message: 'Confirme a operação.' })
