import { assert, test } from 'orca/testing'
import { peerPolicy } from './peer-policy'
import { WideDashboardServer, type WideServerHandlers } from './wide-server'

const loop = '127.0.0.1'
const viewer = '100.64.1.3'
const token = 'synthetic-test-only'
const handlers = { getPeerTelemetry: () => ({ synthetic: true }) } as unknown as WideServerHandlers

test('only canonical, explicitly selected IPv4 endpoints match', () => {
  const policy = peerPolicy('100.127.255.254', viewer + ', 192.168.1.4')!
  assert.ok(policy.accepts(policy.address, viewer))
  assert.ok(policy.accepts(policy.address, '192.168.1.4'))
  assert.ok(!policy.accepts(loop, viewer))
  assert.ok(!policy.accepts(policy.address, '100.64.1.4'))
  for (const bad of [undefined, null, 1, '', ' ', '*', '0.0.0.0', '::', '::1', '::ffff:' + viewer,
    '100.64.0.0/10', '100.128.0.1', '100.63.0.1', '100.64.0.256', '100.64.01.3', 'localhost']) {
    assert.equal(peerPolicy(loop, bad), null)
    assert.equal(peerPolicy(bad, viewer), null)
    assert.equal(peerPolicy(loop, viewer + ',' + bad), null)
    if (typeof bad === 'string') assert.ok(!policy.accepts(policy.address, bad))
  }
})

test('loopback HTTP requires both socket allowlist and authentication across reload and restart', async () => {
  let server = new WideDashboardServer(handlers)
  try {
    await server.syncPeerTelemetryServer(true, 0, token, loop, loop)
    const port = server.getPeerServerPort()
    assert.ok(port > 0)
    const origin = 'http://' + loop + ':' + port
    const status = async (path: string, auth = true) => {
      const response = await fetch(origin + path, { headers: {
        connection: 'close', 'x-forwarded-for': viewer, forwarded: 'for=' + viewer,
        ...(auth ? { authorization: 'Bearer ' + token } : {})
      } })
      await response.text()
      return response.status
    }
    assert.equal(await status('/telemetry'), 200)
    assert.equal(await status('/telemetry', false), 401)
    // The same real socket source is now outside the list. No change to credentials.
    await server.syncPeerTelemetryServer(true, port, token, loop, viewer)
    for (const path of ['/telemetry', '/tokens', '/tokens/tick', '/avatars', '/pair/status']) {
      assert.equal(await status(path), 403)
      assert.equal(await status(path, false), 403)
    }
    await server.syncPeerTelemetryServer(true, port, token, loop, viewer + ',')
    assert.equal(server.getPeerServerPort(), 0)
    await assert.rejects(() => status('/telemetry'))
    await server.close()
    server = new WideDashboardServer(handlers)
    await server.syncPeerTelemetryServer(true, port, token)
    assert.equal(server.getPeerServerPort(), 0)
    await assert.rejects(() => status('/telemetry'))
    await server.syncPeerTelemetryServer(true, port, token, loop, viewer)
    assert.equal(await status('/telemetry'), 403)
    await server.syncPeerTelemetryServer(true, port, token, loop, loop)
    assert.equal(await status('/telemetry'), 200)
  } finally {
    await server.close()
  }
})

test('loss of assigned address shuts the listener and does not reopen automatically', async () => {
  let assigned = false
  const server = new WideDashboardServer(handlers, () => assigned)
  try {
    await server.syncPeerTelemetryServer(true, 0, token, loop, loop)
    assert.equal(server.getPeerServerPort(), 0)
    assigned = true
    await server.syncPeerTelemetryServer(true, 0, token, loop, loop)
    const port = server.getPeerServerPort()
    assert.ok(port > 0)
    assigned = false
    await new Promise(resolve => setTimeout(resolve, 1200))
    assigned = true
    assert.equal(server.getPeerServerPort(), 0)
    assert.ok(server.getPeerServerError())
    await assert.rejects(() => fetch('http://' + loop + ':' + port + '/telemetry'))
    await Promise.all([server.syncPeerTelemetryServer(true, 0, token, loop, loop),
      server.syncPeerTelemetryServer(true, 0, token, loop, '')])
    assert.equal(server.getPeerServerPort(), 0)
  } finally {
    await server.close()
  }
})
