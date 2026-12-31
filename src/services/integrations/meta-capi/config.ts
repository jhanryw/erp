/**
 * Configuração da Meta por empresa: `company_integrations` (provider 'meta',
 * dataset em external_account_id) + token cifrado em `integration_secrets`.
 * O token nunca é devolvido ao navegador, só os 4 últimos caracteres.
 */

import { createAdminClient } from '@/lib/supabase/admin'
import {
  createCompanyIntegration,
  getCompanyIntegration,
  updateCompanyIntegration,
} from '../company-integrations.service'
import { getIntegrationSecret, setIntegrationSecret } from '../secrets.service'
import { GRAPH_API_VERSION } from '@/lib/meta-capi/client'
import type { MetaConfig } from './engine'

const TOKEN_KEY = 'capi_token'

export interface MetaConfigView {
  datasetId: string | null
  tokenHint: string | null
  configured: boolean
  automationEnabled: boolean
  activatedAt: string | null
  lastError: string | null
  graphVersion: string
}

interface Loaded {
  integrationId: number
  view: MetaConfigView
  config: MetaConfig | null
}

export async function loadMetaConfig(companyId: number): Promise<Loaded | null> {
  const integration = await getCompanyIntegration(companyId, 'meta')
  if (!integration.ok) throw new Error(integration.error)
  if (!integration.data) return null

  const secret = await getIntegrationSecret(integration.data.id, companyId, TOKEN_KEY)
  if (!secret.ok) throw new Error(secret.error)

  const settings = integration.data.settings as { automation_enabled?: boolean; activated_at?: string | null }
  const datasetId = integration.data.external_account_id
  const token = secret.data
  const automationEnabled = settings.automation_enabled === true
  const activatedAt = settings.activated_at ?? null

  return {
    integrationId: integration.data.id,
    view: {
      datasetId,
      tokenHint: token ? `••••${token.slice(-4)}` : null,
      configured: !!(datasetId && token),
      automationEnabled,
      activatedAt,
      lastError: integration.data.last_error,
      graphVersion: GRAPH_API_VERSION,
    },
    config: datasetId && token ? { companyId, datasetId, token, automationEnabled, activatedAt } : null,
  }
}

export const EMPTY_VIEW: MetaConfigView = {
  datasetId: null, tokenHint: null, configured: false, automationEnabled: false,
  activatedAt: null, lastError: null, graphVersion: GRAPH_API_VERSION,
}

export async function saveMetaConfig(
  companyId: number,
  userId: string,
  input: { datasetId?: string; token?: string; automationEnabled?: boolean },
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  let current = await getCompanyIntegration(companyId, 'meta')
  if (!current.ok) return current
  if (!current.data) {
    if (!input.datasetId) return { ok: false, error: 'Informe o Dataset ID.', status: 422 }
    current = await createCompanyIntegration({ companyId, provider: 'meta', externalAccountId: input.datasetId, createdBy: userId })
    if (!current.ok) return current
  }
  const integration = current.data!

  if (input.token) {
    const saved = await setIntegrationSecret(integration.id, companyId, TOKEN_KEY, input.token)
    if (!saved.ok) return saved
  }

  const settings = { ...(integration.settings as Record<string, unknown>) }
  if (input.automationEnabled !== undefined) {
    if (input.automationEnabled) {
      const secret = await getIntegrationSecret(integration.id, companyId, TOKEN_KEY)
      if (!secret.ok) return secret
      if (!secret.data) return { ok: false, error: 'Salve o token antes de ligar a automação.', status: 422 }
      // Cada ativação começa do zero: nada anterior é enviado automaticamente.
      if (settings.automation_enabled !== true) settings.activated_at = new Date().toISOString()
    }
    settings.automation_enabled = input.automationEnabled
  }

  const updated = await updateCompanyIntegration(integration.id, companyId, {
    ...(input.datasetId ? { externalAccountId: input.datasetId } : {}),
    status: 'active',
    settings,
    lastError: null,
  })
  return updated.ok ? { ok: true } : updated
}

export async function setMetaError(companyId: number, integrationId: number, message: string | null): Promise<void> {
  await updateCompanyIntegration(integrationId, companyId, { lastError: message })
}

export async function listMetaCompanyIds(): Promise<number[]> {
  const admin = createAdminClient() as any
  const { data, error } = await admin.from('company_integrations').select('company_id').eq('provider', 'meta').eq('status', 'active')
  if (error) throw new Error(error.message)
  return (data ?? []).map((r: { company_id: number }) => r.company_id)
}
