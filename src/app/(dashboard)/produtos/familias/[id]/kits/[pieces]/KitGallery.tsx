'use client'

/**
 * Galeria do kit comercial. A seleção e a ordem ficam no perfil do kit
 * (catalog_profiles); remover aqui NUNCA apaga o arquivo nem o vínculo que
 * outros produtos/anúncios usam. Foto enviada aqui entra na biblioteca da
 * família (vinculada ao registro da cor/composição).
 */
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { apiJson, errorMessage } from '@/lib/api/json'
import { MAX_PICTURES, type GroupPhoto } from '@/lib/channels/grouping'

export function KitGallery({ title, productId, photos, selected, onChange, first }: {
  title: string
  productId: number
  photos: GroupPhoto[]
  selected: string[]
  onChange: (ids: string[]) => void
  first?: string
}) {
  const router = useRouter()
  const [library, setLibrary] = useState(false)
  const [sending, setSending] = useState(false)
  const byId = new Map(photos.map((p) => [p.publicId, p]))
  const available = [...byId.values()].filter((p) => !selected.includes(p.publicId))
    .sort((a, b) => Number(b.optionKey === first) - Number(a.optionKey === first))

  const add = (ids: string[]) => {
    const next = [...selected, ...ids]
    if (next.length > MAX_PICTURES) return toast.error(`No máximo ${MAX_PICTURES} fotos.`)
    onChange(next)
  }
  const move = (from: number, to: number) => {
    const next = [...selected]
    next.splice(to, 0, ...next.splice(from, 1))
    onChange(next)
  }

  async function upload(files: File[]) {
    setSending(true)
    const sent: string[] = []
    try {
      for (const file of files.slice(0, MAX_PICTURES - selected.length)) {
        const form = new FormData()
        form.append('file', file)
        form.append('visibility', 'public')
        const { media } = await apiJson<{ media: { public_id: string } }>('/api/media', { method: 'POST', body: form })
        await apiJson(`/api/media/${media.public_id}/usages`, { method: 'POST', body: JSON.stringify({ entity_type: 'product', entity_id: String(productId), role: 'gallery' }) })
        sent.push(media.public_id)
      }
    } catch (e) {
      toast.error('Erro ao enviar foto', { description: errorMessage(e) })
    } finally {
      setSending(false)
      if (sent.length) { add(sent); toast.success('Foto enviada. Salve a galeria para manter a seleção.'); router.refresh() }
    }
  }

  const action = 'rounded px-1 text-xs text-brand hover:underline disabled:text-text-muted disabled:no-underline'

  return (
    <div className="space-y-1.5" role="group" aria-label={`Fotos: ${title}`}>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="font-medium">{title}</span>
        <label className="cursor-pointer text-brand hover:underline">
          {sending ? 'enviando…' : 'enviar fotos'}
          <input type="file" className="sr-only" multiple accept="image/jpeg,image/png" disabled={sending} aria-label={`Enviar fotos: ${title}`}
            onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) upload(files) }} />
        </label>
        <button type="button" className="text-brand hover:underline" onClick={() => setLibrary(!library)}>{library ? 'fechar biblioteca' : 'escolher existentes'}</button>
      </div>
      {selected.length === 0
        ? <p className="text-xs text-text-muted">Sem seleção: os anúncios usam as fotos do próprio cadastro.</p>
        : (
          <ol className="flex gap-2 overflow-x-auto pb-1">
            {selected.map((id, i) => {
              const p = byId.get(id)
              return (
                <li key={id} className={`w-28 shrink-0 rounded-lg border p-1 ${i === 0 ? 'border-brand' : 'border-border'}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {p ? <img src={p.url} alt={p.label} className="h-20 w-full rounded object-cover" /> : <div className="h-20 rounded bg-bg-overlay" />}
                  <span className={`block truncate text-[11px] ${p?.kind === 'unit' ? 'text-warning' : 'text-text-muted'}`}>{i === 0 ? 'Principal' : `${i + 1}ª`} · {p?.label ?? 'carregando'}</span>
                  <div className="flex justify-between">
                    <button type="button" className={action} disabled={i === 0} aria-label={`Mover foto ${i + 1} para antes (${title})`} onClick={() => move(i, i - 1)}>←</button>
                    <button type="button" className={action} disabled={i === 0} aria-label={`Tornar principal a foto ${i + 1} (${title})`} onClick={() => move(i, 0)}>capa</button>
                    <button type="button" className={action} disabled={i === selected.length - 1} aria-label={`Mover foto ${i + 1} para depois (${title})`} onClick={() => move(i, i + 1)}>→</button>
                    <button type="button" className="rounded px-1 text-xs text-error" aria-label={`Remover foto ${i + 1} (${title})`} onClick={() => onChange(selected.filter((x) => x !== id))}>✕</button>
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      {library && (
        <div className="flex gap-2 overflow-x-auto rounded-lg border border-border p-2">
          {available.length === 0 && <p className="text-xs text-text-muted">Todas as fotos da família já estão aqui.</p>}
          {available.map((p) => (
            <button key={p.publicId} type="button" onClick={() => add([p.publicId])} aria-label={`Adicionar ${p.label} (${title})`} className="w-24 shrink-0 rounded-lg border border-border p-1 text-left">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={p.label} className="h-20 w-full rounded object-cover" />
              <span className={`block truncate text-[11px] ${p.kind === 'unit' ? 'text-warning' : 'text-text-muted'}`}>{p.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
