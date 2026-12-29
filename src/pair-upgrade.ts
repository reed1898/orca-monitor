// Viewer-only conversion. The host speaks the unmodified v1.8.3 protocol.
import { randomUUID } from 'node:crypto'
import type { LanIdentity } from './lan-auth'
import { lanOrigin } from './lan-pairing'
import { fetchPeerJson, normalizePeerBaseUrl } from './peer-client'
import type { CustomMachineConfig, LanPairingRequest, LanPairingState } from './types'

type Row = CustomMachineConfig
interface Options {
  identity: LanIdentity
  name(): string
  enabled(): boolean
  rows(): Row[]
  commit(before: Row[], after: Row[], valid: () => boolean): Promise<boolean>
  refresh(id: string): Promise<void>
  request?: typeof fetchPeerJson
}
interface Attempt {
  key: string
  rows: Row[]
  row: Row
  origin: string
  deadline: number
  stage: 'starting' | 'confirm' | 'checking' | 'saving'
  code: string
}
type Reply = Pick<LanPairingState, 'error' | 'status' | 'upgrade'>

function eligible(rows: Row[], id: string) {
  const row = rows.find(r => r.id === id)
  if (!row || row.mode !== 'http' || row.signed || typeof row.target !== 'string') return
  const origin = lanOrigin(row.target.trim())
  if (!origin || normalizePeerBaseUrl(row.target) !== origin || /[\s\\]/.test(row.target.trim())) return
  const link = (r: Row) => r.linkedDeviceId?.replace(/^(env|paired):/, '')
  if (rows.some(other => other !== row && (other.id === id ||
    (link(row) && link(row) === link(other)) ||
    (other.mode === 'http' && normalizePeerBaseUrl(other.target) === origin)))) return
  return { row, origin }
}

export class PairUpgrade {
  private active?: Attempt
  constructor(private opts: Options) {}

  cancel(): void {
    if (this.active?.stage !== 'saving') this.active = undefined
  }

  busy(): boolean {
    return !!this.active && (this.active.stage === 'saving' || this.valid(this.active))
  }

  paused(id: string): boolean {
    return this.active?.row.id === id && this.busy()
  }

  private valid(a: Attempt) {
    return this.active === a && this.opts.enabled() && Date.now() < a.deadline &&
      this.opts.rows() === a.rows && eligible(a.rows, a.row.id)?.row === a.row
  }

  private fail(a: Attempt, error: NonNullable<Reply['error']>): Reply {
    if (this.active === a) this.active = undefined
    return { error }
  }

  async handle(input: LanPairingRequest): Promise<Reply> {
    const request = this.opts.request ?? fetchPeerJson
    const { identity } = this.opts
    const id = input.id
    if (!id || !this.opts.enabled()) return { error: 'disabled' }
    if (input.action === 'upgrade') {
      if (this.busy()) return { error: 'conflict' }
      const rows = this.opts.rows()
      const match = eligible(rows, id)
      if (!match) return { error: 'conflict' }
      const a: Attempt = { ...match, rows, key: randomUUID(), deadline: Date.now() + 120000, stage: 'starting', code: '' }
      this.active = a
      try {
        a.code = await identity.ensure(true)
      } catch { return this.fail(a, 'keychain') }
      if (!this.valid(a)) return this.fail(a, 'expired')
      try {
        const url = a.origin + '/pair?' + new URLSearchParams({ name: this.opts.name() })
        const reply = await request<{ status: string }>(url, identity.sign, 4000, 'POST')
        if (!this.valid(a)) return this.fail(a, 'expired')
        if (reply?.status !== 'waiting' && reply?.status !== 'connected') return this.fail(a, 'denied')
        // Even an already approved key must be checked by the viewer.
        a.stage = 'confirm'
        return { upgrade: { key: a.key, name: a.row.name, origin: a.origin, code: a.code, deadline: a.deadline } }
      } catch { return this.fail(a, 'unreachable') }
    }

    const a = this.active
    if (!a || id !== a.key) return { error: 'expired' }
    if (input.action === 'abortUpgrade' && a.stage !== 'saving') {
      this.cancel()
      if (this.opts.rows() === a.rows) {
        await request(a.origin + '/pair/cancel', identity.sign, 1500, 'POST').catch(() => {})
      }
      return {}
    }
    if (input.action !== 'confirmUpgrade' || a.stage !== 'confirm') return { error: 'conflict' }
    if (!this.valid(a)) return this.fail(a, 'expired')
    a.stage = 'checking'
    try {
      const reply = await request<{ status: string; name?: string }>(a.origin + '/pair/status', identity.sign, 4000)
      if (!this.valid(a)) return this.fail(a, 'expired')
      if (reply?.status === 'waiting') {
        a.stage = 'confirm'
        return { error: 'pending' }
      }
      if (reply?.status !== 'connected' || typeof reply.name !== 'string') return this.fail(a, 'denied')
      const data = await request<import('./machine-collector').PeerTelemetryResponse>(
        a.origin + '/telemetry', identity.sign, 4000)
      if (data?.schemaVersion !== 1 || typeof data.hostname !== 'string' || !data.hostname || !data.orca || !Array.isArray(data.cpu?.loadAvg) ||
          ![data.cpu?.usagePercent, data.memory?.usagePercent, data.network?.rxBytesPerSec,
            data.disk?.usagePercent].every(Number.isFinite)) return this.fail(a, 'verification')
    } catch { return this.fail(a, 'verification') }
    if (!this.valid(a)) return this.fail(a, 'expired')
    const updated = a.rows.map(r => {
      if (r !== a.row) return r
      const next = { ...r, signed: true }
      delete next.token
      return next
    })
    a.stage = 'saving'
    try {
      if (!await this.opts.commit(a.rows, updated, () => this.valid(a))) return this.fail(a, 'conflict')
    } catch { return this.fail(a, 'writeFailed') }
    this.active = undefined
    try { await this.opts.refresh(a.row.id) } catch { return { status: 'refreshFailed' } }
    return { status: 'connected' }
  }
}
