/**
 * Quantidade de peças no anúncio. Atributos oficiais da categoria MLB4954
 * (conferidos em GET /categories/MLB4954/attributes): PANTIES_NUMBER_BY_PACK
 * (numérico) e IS_KIT (boolean: 242084 Não, 242085 Sim). A composição do kit
 * no Qarvon é a fonte de verdade: valor digitado diferente não vence.
 */
import type { ChannelAttributeValue } from '@/lib/channels/types'

export const PACK_ATTRIBUTE = 'PANTIES_NUMBER_BY_PACK'
export const IS_KIT_ATTRIBUTE = 'IS_KIT'
const IS_KIT_YES = { id: IS_KIT_ATTRIBUTE, value_id: '242085', value_name: 'Sim' }

/** A descrição do kit sempre diz quantas peças vão; se o texto não disser, a linha é acrescentada. */
export function withPieceCount(description: string | null, pieces: number | null | undefined): string | null {
  if (!pieces || pieces < 2) return description
  const text = description?.trim() ?? ''
  if (new RegExp(`(^|[^0-9.,])${pieces}\\s*(peça|peca|calcinha|unidade)|kit\\s*(com\\s*)?${pieces}(?![0-9.,])`, 'i').test(text)) return description
  return [text, `Quantidade: ${pieces} peças por unidade vendida.`].filter(Boolean).join('\n\n')
}

export function applyKitAttributes(
  attributes: ChannelAttributeValue[],
  product: { is_kit: boolean; kitPieces?: number | null },
  categoryId: string,
  requiredIds: string[] = [],
): { attributes: ChannelAttributeValue[]; error: string | null } {
  const pieces = product.kitPieces ?? 0
  const panties = categoryId === 'MLB4954'
  const asksPack = panties || requiredIds.some((a) => a.toUpperCase() === PACK_ATTRIBUTE)

  if (pieces > 1) {
    if (!asksPack) return { attributes, error: null }
    const rest = attributes.filter((a) => a.id !== PACK_ATTRIBUTE && !(panties && a.id === IS_KIT_ATTRIBUTE))
    return { attributes: [...rest, { id: PACK_ATTRIBUTE, value_name: String(pieces) }, ...(panties ? [IS_KIT_YES] : [])], error: null }
  }
  // Kit manual (sem quantidade cadastrada): mantém o que o usuário informou.
  if (product.is_kit) return { attributes, error: null }

  const informed = Number(attributes.find((a) => a.id === PACK_ATTRIBUTE)?.value_name ?? 1)
  if (informed > 1) {
    return { attributes, error: `Produto unitário não pode informar ${informed} peças por kit. Remova ${PACK_ATTRIBUTE} dos padrões desta oferta.` }
  }
  const isKit = attributes.find((a) => a.id === IS_KIT_ATTRIBUTE)
  if (isKit && (isKit.value_id === IS_KIT_YES.value_id || isKit.value_name === IS_KIT_YES.value_name)) {
    return { attributes: attributes.filter((a) => a !== isKit), error: null }
  }
  return { attributes, error: null }
}
