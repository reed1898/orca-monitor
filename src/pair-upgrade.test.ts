import { assert, test } from 'orca/testing'
import { LanIdentity } from './lan-auth'
import { PairUpgrade } from './pair-upgrade'
import type { CustomMachineConfig } from './types'
import type { PeerAuth } from './peer-client'

const original = { id: 'row', target: 'http://100.64.1.2:19680/telemetry', name: 'My host',
  token: 'fixture-only', linkedDeviceId: 'env:fixture', mode: 'http' as const }
const metrics = { schemaVersion: 1, hostname: 'host', cpu: { usagePercent: 5, loadAvg: [] },
  memory: { usagePercent: 20 }, disk: { usagePercent: 1 }, network: { rxBytesPerSec: 42 }, orca: {} }

function fixture() {
  const f = {
    rows: [{ ...original }] as CustomMachineConfig[], enrolled: 'connected', approved: 'connected',
    valid: true, writeError: false, refreshError: false, writes: 0, calls: [] as string[],
    duringRead: async () => {}
  }
  const identity = new LanIdentity({ get: async () => null, set: async () => {}, delete: async () => {} })
  const upgrade = new PairUpgrade({
    identity, name: () => 'viewer', enabled: () => true, rows: () => f.rows,
    request: async <T>(url: string, auth: PeerAuth, _ms: number, method = 'GET') => {
      if (typeof auth !== 'function' || !auth(url, method).startsWith('Pulse1 ')) throw new Error('unsigned')
      const path = new URL(url).pathname
      f.calls.push(path)
      if (path === '/telemetry') {
        await f.duringRead()
        if (!f.valid) throw new Error('signature rejected')
        return metrics as T
      }
      return { status: path === '/pair' ? f.enrolled : f.approved, name: 'Remote alias' } as T
    },
    commit: async (before, after, valid) => {
      if (!valid() || before !== f.rows) return false
      if (f.writeError) throw new Error('storage unavailable')
      f.writes++
      f.rows = after
      return true
    },
    refresh: async () => { if (f.refreshError) throw new Error('offline') }
  })
  const start = () => upgrade.handle({ action: 'upgrade', id: 'row' })
  const confirm = (id: string) => upgrade.handle({ action: 'confirmUpgrade', id })
  return { f, upgrade, start, confirm }
}

test('already authorized still waits for explicit confirmation and live signed telemetry', async () => {
  const { f, start, confirm } = fixture()
  const key = (await start()).upgrade!.key
  assert.deepEqual(f.calls, ['/pair'])
  assert.deepEqual(f.rows, [original])
  assert.equal((await confirm('stale')).error, 'expired')
  f.refreshError = true
  const replies = await Promise.all([confirm(key), confirm(key)])
  assert.ok(replies.some(r => r.status === 'refreshFailed'))
  assert.equal(f.writes, 1)
  assert.deepEqual(f.calls, ['/pair', '/pair/status', '/telemetry'])
  const { token, ...rest } = original
  assert.deepEqual(f.rows, [{ ...rest, signed: true }])
  assert.equal((await confirm(key)).error, 'expired')
})

test('upgrade retains manual row on denial, cancellation, expiry, verification or storage failure', async () => {
  for (const mode of ['denied', 'cancel', 'expired', 'verification', 'writeFailed', 'concurrent']) {
    const { f, upgrade, start, confirm } = fixture()
    f.enrolled = 'waiting'
    const key = (await start()).upgrade!.key
    f.approved = 'waiting'
    assert.equal((await confirm(key)).error, 'pending')
    f.approved = mode === 'denied' ? 'denied' : 'connected'
    if (mode === 'expired') upgrade['active']!.deadline = 0
    if (mode === 'verification') f.valid = false
    if (mode === 'writeFailed') f.writeError = true
    if (mode === 'cancel') f.duringRead = async () => { await upgrade.handle({ action: 'abortUpgrade', id: key }) }
    if (mode === 'concurrent') f.duringRead = async () => { f.rows = [{ ...original, name: 'new' }] }
    assert.equal((await confirm(key)).error, ['cancel', 'concurrent'].includes(mode) ? 'expired' : mode)
    assert.equal(f.writes, 0)
    assert.deepEqual(f.rows, [{ ...original, name: mode === 'concurrent' ? 'new' : original.name }])
  }
})

test('only self is exempt from pairing conflicts', async () => {
  for (const duplicate of [
    { ...original, id: 'second', linkedDeviceId: null, target: 'http://100.64.1.2:19680' },
    { ...original, id: 'third', linkedDeviceId: 'fixture', target: 'http://100.64.1.4:19680' }
  ]) {
    const { f, start } = fixture()
    f.rows.push(duplicate)
    assert.equal((await start()).error, 'conflict')
    assert.equal(f.calls.length, 0)
  }
})

test('a retained manual peer stops using Bearer while pending and cannot fall back after switching', async () => {
  const { MachineCollector } = await import('./machine-collector')
  const { f, upgrade, start, confirm } = fixture()
  let signerAvailable = true
  const collector = new MachineCollector({
    getCustomMachines: () => f.rows,
    pairingPaused: id => upgrade.paused(id),
    signRequest: () => {
      if (!signerAvailable) throw new Error('key unavailable')
      return 'Pulse1 synthetic'
    }
  })
  const auth = collector['peerAuth'](f.rows[0])
  if (typeof auth !== 'function') throw new Error('Expected dispatch-time authorization')
  const dispatch = async () => auth(original.target, 'GET')
  assert.equal(await dispatch(), 'Bearer fixture-only')
  const key = (await start()).upgrade!.key
  await assert.rejects(dispatch, /pending/)
  assert.equal((await confirm(key)).status, 'connected')
  assert.equal(await dispatch(), 'Pulse1 synthetic')
  signerAvailable = false
  await assert.rejects(dispatch, /key unavailable/)
})
