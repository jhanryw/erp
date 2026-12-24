'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { KitGallery } from './KitGallery'
import { apiJson, errorMessage, parseMoney } from '@/lib/api/json'
import { LISTING_TYPES, DEFAULT_TITLE, type CatalogProfile, type ListingType } from '@/lib/catalog/offerPlanner'
import type { GroupPhoto } from '@/lib/channels/grouping'
import type { CommercialKit, KitEdit } from '@/services/catalog/catalogCommercial.service'

export function KitEditor({ familyId, kit, photos, profile }: { familyId: number; kit: CommercialKit; photos: GroupPhoto[]; profile: CatalogProfile }) {
  const router = useRouter()
  const [name, setName] = useState(kit.name)
  const [erpPrice, setErpPrice] = useState('')
  const [common, setCommon] = useState(profile.common_pictures ?? [])
  const [byOption, setByOption] = useState(profile.option_pictures ?? {})
  const [title, setTitle] = useState(profile.title_template ?? '')
  const [description, setDescription] = useState(profile.description_template ?? '')
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(Object.entries(profile.prices ?? {}).map(([k, v]) => [k, v ? String(v) : ''])))

  async function save(channel: '' | 'mercadolivre', config: CatalogProfile) {
    try {
      await apiJson(`/api/catalog/families/${familyId}/profile`, { method: 'PUT', body: JSON.stringify({ pieces: kit.pieces, channel, config }) })
      toast.success('Salvo.'); router.refresh()
    } catch (e) { toast.error(errorMessage(e)) }
  }
  async function edit(body: KitEdit) {
    try {
      await apiJson(`/api/catalog/families/${familyId}/kits/${kit.pieces}`, { method: 'POST', body: JSON.stringify(body) })
      toast.success('Salvo.'); router.refresh()
    } catch (e) { toast.error(errorMessage(e)) }
  }
  function applyErpPrice() {
    const price = parseMoney(erpPrice)
    if (!price) return toast.error('Informe um preço válido.')
    if (window.confirm(`Definir R$ ${price.toFixed(2)} como preço do ERP (inclusive PDV) para as ${kit.variations.length} variações?`)) edit({ type: 'erp_price', price })
  }

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-4 p-4">
        <label className="block text-xs text-text-muted">Nome comercial do kit
          <input className="input-base mt-0.5 h-9 w-72 text-sm" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <Button size="sm" onClick={() => save('', { name })}>Salvar nome</Button>
        <label className="block text-xs text-text-muted">Preço no ERP para todas as variações
          <input className="input-base mt-0.5 h-9 w-32 text-sm" inputMode="decimal" value={erpPrice} onChange={(e) => setErpPrice(e.target.value)} />
        </label>
        <Button size="sm" variant="secondary" onClick={applyErpPrice}>Aplicar preço</Button>
      </Card>

      <Card>
        <h2 className="border-b border-border px-4 py-3 text-sm font-semibold">Variações</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-text-muted">
              {['Cor / composição', 'Tamanho', 'Componentes por kit', 'Disponível', 'Preço ERP', 'Ativa'].map((h) => <th key={h} className="px-4 py-2 font-medium">{h}</th>)}
            </tr></thead>
            <tbody>
              {kit.variations.map((v) => (
                <tr key={v.variationId} className="border-t border-border">
                  <td className="px-4 py-2">{v.optionLabel}<span className="block text-[11px] text-text-muted">{v.sku}</span></td>
                  <td className="px-4 py-2">{v.size ?? 'Único'}</td>
                  <td className="px-4 py-2 text-xs text-text-secondary">{v.components}</td>
                  <td className={`px-4 py-2 tabular-nums ${v.available ? '' : 'text-warning'}`}>{v.available}</td>
                  <td className="px-4 py-2">
                    <input key={v.price} className="input-base h-8 w-24 text-sm" inputMode="decimal" defaultValue={v.price.toFixed(2)} aria-label={`Preço ${v.sku}`}
                      onBlur={(e) => { const p = parseMoney(e.target.value); if (p && p !== v.price) edit({ type: 'variation_price', variationId: v.variationId, price: p }) }} />
                  </td>
                  <td className="px-4 py-2"><input type="checkbox" aria-label={`Ativa ${v.sku}`} checked={v.active} onChange={(e) => edit({ type: 'variation_active', variationId: v.variationId, active: e.target.checked })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="space-y-3 p-4">
        <h2 className="text-sm font-semibold">Fotos do kit</h2>
        <p className="text-xs text-text-muted">A galeria é usada ao gerar ofertas. A primeira é a principal; nada é copiado e remover daqui não apaga o arquivo. Fotos de uma unidade aparecem em amarelo.</p>
        {kit.options.map((o) => (
          <KitGallery key={o.key} title={o.label} productId={o.productId} photos={photos} first={o.key}
            selected={byOption[o.key] ?? []} onChange={(ids) => setByOption((current) => ({ ...current, [o.key]: ids }))} />
        ))}
        {kit.options[0] && <KitGallery title="Comuns (vão depois das fotos de cada cor)" productId={kit.options[0].productId} photos={photos} selected={common} onChange={setCommon} />}
        <Button size="sm" onClick={() => save('', { common_pictures: common, option_pictures: byOption })}>Salvar galeria</Button>
      </Card>

      <Card className="space-y-3 p-4">
        <h2 className="text-sm font-semibold">Mercado Livre: textos e preços deste kit</h2>
        <label className="block text-xs text-text-muted">Modelo de título — {'{kit} {familia} {composicao} {cor} {marca} {material} {tamanhos}'}
          <input className="input-base mt-0.5 h-9 text-sm" maxLength={160} placeholder={DEFAULT_TITLE} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="block text-xs text-text-muted">Modelo de descrição
          <textarea className="input-base mt-0.5 min-h-[72px] text-sm" value={description} onChange={(e) => setDescription(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-3">
          {(Object.keys(LISTING_TYPES) as ListingType[]).map((t) => (
            <label key={t} className="block text-xs text-text-muted">Preço {LISTING_TYPES[t]} (vazio = ERP)
              <input className="input-base mt-0.5 h-9 w-32 text-sm" inputMode="decimal" value={prices[t] ?? ''} onChange={(e) => setPrices({ ...prices, [t]: e.target.value })} />
            </label>
          ))}
        </div>
        <Button size="sm" onClick={() => save('mercadolivre', {
          title_template: title, description_template: description,
          prices: { gold_special: parseMoney(prices.gold_special ?? ''), gold_pro: parseMoney(prices.gold_pro ?? '') },
        })}>Salvar padrões do kit</Button>
      </Card>
    </div>
  )
}
