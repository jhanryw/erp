import { z } from 'zod'

const attribute = z.object({
  id: z.string().min(1).max(60),
  value_id: z.string().max(60).nullish(),
  value_name: z.string().max(255).nullish(),
})
const attributes = z.array(attribute).max(60)
const money = z.number().positive().max(1_000_000)
const pictures = z.array(z.string().uuid()).max(12)

export const groupConfigSchema = z.object({
  option_keys: z.array(z.string().min(1).max(40)).min(1).max(40),
  size_ids: z.array(z.number().int().positive()).min(1).max(20),
  category_id: z.string().regex(/^[A-Z]{3}\d+$/).nullable(),
  domain_id: z.string().max(80).nullable(),
  listing_type_id: z.string().min(1).max(40),
  offer_key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/).nullable(),
  family_name: z.string().trim().max(120),
  partition_names: z.record(z.string().max(120)),
  description: z.string().max(50_000).nullable(),
  common_attributes: attributes,
  option_attributes: z.record(attributes),
  size_attributes: z.record(attributes),
  item_attributes: z.record(attributes),
  price: money.nullable(),
  item_prices: z.record(money),
  max_quantity: z.number().int().min(1).max(100_000).nullable(),
  option_pictures: z.record(pictures),
  common_pictures: pictures,
  keep_own_pictures: z.boolean().optional(),
  allow_unit_main_photo: z.boolean(),
  allow_duplicate: z.boolean().optional(),
})

export const saveGroupSchema = z.object({
  family_id: z.number().int().positive(),
  name: z.string().trim().min(1).max(120),
  modality: z.enum(['unit', 'single_color', 'fixed', 'mixed', 'combined']),
  pieces: z.number().int().min(1).max(100),
  mode: z.enum(['grouped', 'by_option']),
  config: groupConfigSchema,
}).refine((v) => (v.modality === 'unit') === (v.pieces === 1), { message: 'Unidade tem 1 peça; kit tem 2 ou mais.' })

export const publishGroupSchema = z.object({
  /** Confirmação explícita do usuário após a pré-visualização. */
  confirm: z.literal(true),
  item_ids: z.array(z.number().int().positive()).min(1).max(20).optional(),
})
