'use client'

import { suggestMainColor } from '@/lib/integrations/mercadolivre/mainColor'
import type { ChannelAttributeValue } from '@/lib/channels/types'

/** "Cor principal" (lista oficial da categoria) de UMA cor da oferta. Vazio = sugestão automática. */
export function MainColorSelect({ label, color, values, value, onChange }: {
  label: string
  /** Nome da cor no cadastro, base da sugestão. */
  color: string | null
  values: Array<{ id: string; name: string }>
  value: ChannelAttributeValue | undefined
  onChange: (v: ChannelAttributeValue) => void
}) {
  const suggested = suggestMainColor(color, values)
  return (
    <label className="block text-xs text-text-muted">
      {label}
      <select className="input-base mt-0.5 h-9 text-sm" value={value?.value_id ?? ''}
        onChange={(e) => {
          const picked = values.find((v) => v.id === e.target.value)
          onChange({ id: 'MAIN_COLOR', value_id: picked?.id ?? null, value_name: picked?.name ?? null })
        }}>
        <option value="">{suggested ? `Automática: ${suggested.name}` : 'Sem sugestão: escolha'}</option>
        {values.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
      </select>
    </label>
  )
}
