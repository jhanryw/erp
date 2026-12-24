/**
 * Troca de conta do canal: carimba o dono dos anúncios publicados e arquiva
 * LOCALMENTE os da conta anterior. Nada é alterado no canal, nada é apagado e
 * rascunhos (sem id externo) não são tocados. Voltar à conta anterior desfaz
 * o arquivamento.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import { SELLER_ID_KEY, listingSellerId } from './accountIdentity'

export interface AccountListing {
  id: number
  local_status: string
  external_listing_id: string | null
  external_ids: Record<string, unknown> | null
  metadata: Record<string, unknown> | null
}

export interface AccountSwitchRepo {
  listPublished(companyId: number, integrationId: number): Promise<AccountListing[]>
  update(companyId: number, listingId: number, patch: Record<string, unknown>): Promise<void>
}

/** Antes de trocar o token: quem ainda não tem dono passa a ser da conta ANTERIOR. */
export async function stampListingOwner(companyId: number, integrationId: number, sellerId: string, repo: AccountSwitchRepo = createSupabaseAccountSwitchRepo()): Promise<number> {
  let stamped = 0
  for (const l of await repo.listPublished(companyId, integrationId)) {
    if (listingSellerId(l)) continue
    await repo.update(companyId, l.id, { external_ids: { ...(l.external_ids ?? {}), [SELLER_ID_KEY]: sellerId } })
    stamped++
  }
  return stamped
}

/** Depois de conectar: arquiva o que é de outra conta e reativa o que volta a ser desta. */
export async function archiveForeignListings(companyId: number, integrationId: number, sellerId: string, repo: AccountSwitchRepo = createSupabaseAccountSwitchRepo()): Promise<{ archived: number; restored: number }> {
  const out = { archived: 0, restored: 0 }
  for (const l of await repo.listPublished(companyId, integrationId)) {
    const owner = listingSellerId(l)
    if (!owner) continue
    const meta = (l.metadata ?? {}) as Record<string, unknown>
    const archived = meta.archived_account as { previous_status?: string } | undefined
    if (owner !== sellerId && l.local_status !== 'closed') {
      await repo.update(companyId, l.id, {
        local_status: 'closed',
        stock_sync_pending: false,
        metadata: { ...meta, archived_account: { seller_id: owner, previous_status: l.local_status, at: new Date().toISOString() } },
      })
      out.archived++
    } else if (owner === sellerId && archived?.previous_status && l.local_status === 'closed') {
      const { archived_account: _drop, ...rest } = meta
      try {
        await repo.update(companyId, l.id, { local_status: archived.previous_status, stock_sync_pending: true, metadata: rest })
        out.restored++
      } catch {
        // Já existe outro anúncio vivo para a variação: este continua arquivado.
      }
    }
  }
  return out
}

export function createSupabaseAccountSwitchRepo(): AccountSwitchRepo {
  const admin = createAdminClient() as any
  return {
    async listPublished(companyId, integrationId) {
      const { data, error } = await admin.from('channel_listings')
        .select('id, local_status, external_listing_id, external_ids, metadata')
        .eq('company_id', companyId).eq('integration_id', integrationId).not('external_listing_id', 'is', null)
        .order('id')
      if (error) throw new Error(`Falha ao listar anúncios da conta: ${error.message}`)
      return data ?? []
    },
    async update(companyId, listingId, patch) {
      const { error } = await admin.from('channel_listings').update(patch).eq('id', listingId).eq('company_id', companyId)
      if (error) throw new Error(`Falha ao isolar anúncio: ${error.message}`)
    },
  }
}
