import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, test } from 'orca/testing'
import { TokenCollector } from './token-collector'

const now = new Date(2026, 11, 1, 12).getTime()
function usage(n: number, timestamp = now) {
  return JSON.stringify({
    type: 'event_msg', timestamp: new Date(timestamp).toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: {
      input_tokens: n, output_tokens: n, cached_input_tokens: n / 2, reasoning_output_tokens: n / 2
    } } }
  })
}

async function fixture(run: (c: TokenCollector, file: string) => Promise<void>) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'pulse-codex-'))
  try {
    const dir = path.join(home, '.codex', 'sessions')
    await fs.mkdir(dir, { recursive: true })
    await run(new TokenCollector({ homeDir: home, orcaDataDir: home }), path.join(dir, 'test.jsonl'))
  } finally {
    await fs.rm(home, { recursive: true, force: true })
  }
}

async function scan(c: TokenCollector) {
  const { events } = await c['scanCodexJsonlFiles']()
  Object.assign(c, { events })
  return c.buildUsageView('today', 'codex', null, now)
}

test('Codex resumes raw UTF-8 fragments and preserves deltas across midnight and concurrent reads', () =>
  fixture(async (c, file) => {
    const prefix = '{"type":"session_meta","payload":{"id":"'
    const meta = ' '.repeat(128 * 1024 - prefix.length - 1) + prefix + '雪","model":"gpt-5"}}\r\n'
    const bytes = Buffer.from(meta + usage(10, now - 86400000) + '\n' + usage(14))
    await fs.writeFile(file, bytes.subarray(0, 128 * 1024))
    assert.ok((await scan(c)).summary.codexIncomplete)
    await fs.appendFile(file, bytes.subarray(128 * 1024, bytes.length - 4))
    assert.equal((await scan(c)).previousSummary?.totalTokens, 20)
    await fs.appendFile(file, bytes.subarray(bytes.length - 4))
    const [a, b] = await Promise.all([c['parseCodexJsonlFile'](file), c['parseCodexJsonlFile'](file)])
    assert.ok(a === b)
    assert.equal(a.events[1].sessionId, '雪')
    assert.equal(a.events[1].model, 'gpt-5')
    await fs.appendFile(file, '\n' + usage(14) + '\n' + usage(16) + '\n')
    const view = await scan(c)
    assert.ok(!view.summary.codexIncomplete)
    assert.equal(view.summary.totalTokens, 12)
    assert.equal(view.summary.cacheReadTokens, 3)
    assert.equal(view.summary.reasoningTokens, 3)
    assert.equal(view.summary.requests, 2)
    assert.equal(view.previousSummary?.totalTokens, 20)
    assert.equal((await scan(c)).summary.totalTokens, 12)
  }))

test('Codex skips an overlong record through LF and resets on truncate, regrowth and rotation', () =>
  fixture(async (c, file) => {
    await fs.writeFile(file, usage(10) + '\n' + 'x'.repeat(2 * 1024 * 1024))
    assert.ok((await scan(c)).summary.codexIncomplete)
    await fs.appendFile(file, usage(100) + '\n' + usage(20) + '\n')
    const view = await scan(c)
    assert.ok(view.summary.codexIncomplete)
    assert.equal(view.summary.totalTokens, 40)
    await fs.writeFile(file, usage(4))
    assert.equal((await scan(c)).summary.totalTokens, 8)
    await fs.writeFile(file, usage(6) + '\n' + usage(8) + '\n')
    assert.equal((await scan(c)).summary.totalTokens, 16)
    await fs.rename(file, file + '.old')
    await fs.writeFile(file, usage(2) + '\n' + usage(4) + '\n')
    assert.equal((await scan(c)).summary.totalTokens, 8)
    await fs.rm(file)
    await scan(c)
    assert.equal(c['codexFileCache'].size, 0)
  }))

test('Codex backs off a failed read and retries after expiry', () =>
  fixture(async (c, file) => {
    const attempt = () => c['parseCodexJsonlFile'](file).then(() => true, () => false)
    assert.equal(await attempt(), false)
    await fs.writeFile(file, usage(10))
    assert.equal(await attempt(), false)
    assert.ok((await scan(c)).summary.codexIncomplete)
    c['codexFailures'].get(file)!.retryAt = 0
    assert.equal((await scan(c)).summary.totalTokens, 20)
    assert.equal(c['codexFailures'].size, 0)
  }))

test('live sampling and history share I/O and resume a failed append exactly once', () =>
  fixture(async (c, file) => {
    await fs.writeFile(file, usage(10) + '\n')
    let reads = 0
    const read = c['readCodexFile'].bind(c)
    c['readCodexFile'] = async path => {
      reads++
      await new Promise(resolve => setTimeout(resolve, 30))
      return read(path)
    }
    await Promise.all([scan(c), c['sampleActiveCodexAndClaudeFiles'](Date.now())])
    assert.equal(reads, 1)
    await fs.appendFile(file, usage(14) + '\n')
    c['readCodexFile'] = async () => { throw new Error('synthetic failure') }
    const failed = await scan(c)
    assert.equal(failed.summary.totalTokens, 20)
    assert.ok(failed.summary.codexIncomplete)
    c['readCodexFile'] = read
    c['codexFailures'].get(file)!.retryAt = 0
    const recovered = await scan(c)
    assert.equal(recovered.summary.totalTokens, 28)
    assert.equal(recovered.summary.requests, 2)
    assert.ok(!recovered.summary.codexIncomplete)
  }))
