/**
 * MAIN_COLOR ("Cor principal") do Mercado Livre.
 *
 * Diferente de COLOR (texto livre, leva o nome comercial), MAIN_COLOR é uma
 * lista fechada: nome fora dela é recusado com
 * `invalid.item.attribute.values`. Os valores e ids vêm SEMPRE da categoria
 * (GET /categories/{id}/attributes); aqui fica só a correspondência entre o
 * nome comercial do cadastro e o nome do valor oficial.
 */
import type { ChannelAttributeValue } from '@/lib/channels/types'

export const MAIN_COLOR = 'MAIN_COLOR'

type Values = Array<{ id: string; name: string }>

const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()

/** Nome comercial (sem acento) → nome do valor oficial. O mais específico vem primeiro. */
const ALIASES: Array<[string, string]> = [
  // cadastro no feminino ("Calcinha Preta")
  ['preta', 'Preto'], ['branca', 'Branco'], ['vermelha', 'Vermelho'], ['amarela', 'Amarelo'], ['roxa', 'Violeta'], ['dourada', 'Dourado'], ['prateada', 'Prateado'],
  ['azul claro', 'Azul'], ['azul escuro', 'Azul'], ['azul marinho', 'Azul'], ['marinho', 'Azul'], ['azul bebe', 'Azul'],
  ['rose', 'Rosa'], ['rosa claro', 'Rosa'], ['rosa', 'Rosa'], ['pink', 'Rosa'], ['fucsia', 'Rosa'], ['salmao', 'Rosa'],
  ['sortido', 'Multicolorido'], ['sortida', 'Multicolorido'], ['sortidas', 'Multicolorido'], ['sortidos', 'Multicolorido'],
  ['multicor', 'Multicolorido'], ['colorido', 'Multicolorido'], ['estampado', 'Multicolorido'],
  ['nude', 'Bege'], ['chocolate', 'Marrom'], ['cafe', 'Marrom'],
  ['bordo', 'Vermelho'], ['vinho', 'Vermelho'], ['marsala', 'Vermelho'],
  ['lilas', 'Violeta'], ['lavanda', 'Violeta'], ['roxo', 'Violeta'],
  ['off white', 'Branco'], ['chumbo', 'Cinza'], ['grafite', 'Cinza'],
]

const byName = (values: Values, name: string) => values.find((v) => fold(v.name) === fold(name))

/** Valor oficial para um nome de cor do cadastro; null = não há correspondência segura. */
export function suggestMainColor(color: string | null | undefined, values: Values): { id: string; name: string } | null {
  const text = fold(color ?? '')
  if (!text) return null
  const exact = byName(values, text)
  if (exact) return exact
  const alias = ALIASES.find(([from]) => text === from || text.startsWith(`${from} `))
  if (alias) return byName(values, alias[1]) ?? null
  // "Verde Musgo" → Verde. Só a primeira palavra: "Preto e Branco" não vira Preto.
  const words = text.split(' ')
  return words.includes('e') || text.includes('/') ? null : byName(values, words[0]) ?? null
}

/**
 * Confere o MAIN_COLOR que vai no anúncio. Valor oficial é mantido (com o id
 * da categoria); nome comercial conhecido é convertido; o resto é recusado
 * antes de chamar o canal.
 */
export function resolveMainColor(attribute: ChannelAttributeValue, values: Values): { value: ChannelAttributeValue | null; converted: boolean } {
  if (!values.length) return { value: attribute, converted: false }
  const id = (attribute.value_id ?? '').toString().trim()
  const name = (attribute.value_name ?? '').toString().trim()
  const official = values.find((v) => v.id === id) ?? (name ? byName(values, name) : undefined)
  if (official) return { value: { id: MAIN_COLOR, value_id: official.id, value_name: official.name }, converted: false }
  const suggested = suggestMainColor(name, values)
  return suggested
    ? { value: { id: MAIN_COLOR, value_id: suggested.id, value_name: suggested.name }, converted: true }
    : { value: null, converted: false }
}
