'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

const METHODS: { value: string; label: string }[] = [
  { value: 'pix', label: 'PIX' },
  { value: 'cash', label: 'Dinheiro' },
  { value: 'card_reversal', label: 'Estorno no cartão' },
  { value: 'store_credit', label: 'Crédito de loja' },
  { value: 'other', label: 'Outro' },
]

type Props = { kind: 'receipt' | 'refund'; id: number }

export function AdjustmentActions({ kind, id }: Props) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [method, setMethod] = useState('pix')

  async function call(url: string, body: unknown, ok: string) {
    setLoading(true)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (!res.ok) { toast.error('Não foi possível concluir', { description: typeof json.error === 'string' ? json.error : 'Erro.' }); return }
      toast.success(ok)
      router.refresh()
    } catch {
      toast.error('Falha de rede.')
    } finally { setLoading(false) }
  }

  if (kind === 'receipt') {
    return (
      <span className="flex gap-2">
        <Button size="sm" variant="secondary" loading={loading}
          onClick={() => { if (confirm('Confirmar recebimento em BOA condição? A unidade volta ao estoque disponível.')) call(`/api/vendas/ajustes/itens/${id}/recebimento`, { condition: 'good' }, 'Volta ao estoque registrada.') }}>
          Recebido OK
        </Button>
        <Button size="sm" variant="outline" loading={loading}
          onClick={() => { if (confirm('Marcar como DANIFICADO? A unidade NÃO volta ao estoque.')) call(`/api/vendas/ajustes/itens/${id}/recebimento`, { condition: 'damaged' }, 'Descarte registrado.') }}>
          Danificado
        </Button>
      </span>
    )
  }

  return (
    <span className="flex items-center gap-2">
      <select className="input-base h-8 text-xs" value={method} onChange={(e) => setMethod(e.target.value)} aria-label="Forma de reembolso">
        {METHODS.map((m) => (<option key={m.value} value={m.value}>{m.label}</option>))}
      </select>
      <Button size="sm" variant="secondary" loading={loading}
        onClick={() => { if (confirm('Confirmar que este reembolso JÁ FOI pago à cliente? Esta baixa não pode ser desfeita.')) call(`/api/vendas/reembolsos/${id}/baixa`, { method }, 'Reembolso registrado como pago.') }}>
        Registrar reembolso pago
      </Button>
    </span>
  )
}
