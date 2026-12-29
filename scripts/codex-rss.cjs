// Bundle each revision separately with esbuild src/token-collector.ts --bundle --platform=node --outfile=/tmp/collector.cjs
// node --max-old-space-size=384 --expose-gc scripts/codex-rss.cjs /tmp/collector.cjs normal
// Repeat with fail for injected I/O failures, or sparse for the patched collector only.
// The 10.42 GB sparse case needs a sparse-capable volume and simulates long lines, not dense events.
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const home = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pulse-synthetic-'))
process.env.HOME = process.env.USERPROFILE = home
const dir = path.join(home, '.codex', 'sessions')
fs.mkdirSync(dir, { recursive: true })
const mode = process.argv[3]
const large = mode === 'sparse'
const count = large ? 200 : 1
const file = i => path.join(dir, i + '.jsonl')
const row = n => JSON.stringify({ timestamp:'2026-01-01T00:00:00Z', type:'event_msg',
  payload:{type:'token_count', info:{total_token_usage:{input_tokens:n,output_tokens:n}}}}) + '\n'
let bytes = 0, attempts = 0
for (const key of ['open', 'readFile']) {
  const orig = fsp[key]
  fsp[key] = async (p, ...args) => {
    if (path.dirname(p) !== dir) return orig(p, ...args)
    attempts++
    if (mode === 'fail') throw new Error('synthetic I/O failure')
    const result = await orig(p, ...args)
    if (key === 'open') {
      const read = result.read.bind(result)
      result.read = async (...a) => {
        const r = await read(...a)
        bytes += r.bytesRead
        return r
      }
    } else bytes += Buffer.byteLength(result)
    return result
  }
}
async function run() {
  const {TokenCollector} = require(path.resolve(process.argv[2]))
  const collector = new TokenCollector({homeDir:home, orcaDataDir:home})
  if (large) assert.ok(collector.codexReads, 'never run the baseline on large files')
  const block = Buffer.from((JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:'x'.repeat(8100)}})+'\n').repeat(128))
  for (let i = 0; i < count; i++) {
    const fd = fs.openSync(file(i),'wx')
    fs.writeSync(fd,row(10))
    if (large) {
      const size = [6010000000,3650000000][i] ?? Math.floor(760000000/198)
      fs.writeSync(fd,'\n'+row(20),size-1-row(20).length)
    } else {
      for (let j = 0; j < 64; j++) fs.writeSync(fd,block)
      fs.writeSync(fd,row(20))
    }
    fs.closeSync(fd)
  }
  const initial = fs.statSync(file(0)).size
  for (const phase of ['cold','warm','warm','append','warm']) {
    if (phase === 'append') fs.appendFileSync(file(0),row(20)+row(30))
    bytes = 0
    const result = await collector.scanCodexJsonlFiles()
    const actual = result.events.reduce((n,e)=>n+e.totalTokens,0)
    const expected = count*40 + (fs.statSync(file(0)).size > initial ? 20 : 0)
    global.gc()
    console.log({phase,bytes,attempts,expected,actual,peakKiB:process.resourceUsage().maxRSS,heap:process.memoryUsage().heapUsed})
    if (mode !== 'fail') assert.equal(actual, expected)
    if (phase === 'warm') assert.equal(bytes, 0)
    if (collector.codexReads) {
      if (phase === 'append') assert.ok(bytes <= 442)
      if (mode === 'fail') assert.equal(attempts, 1)
      if (large || mode === 'fail') assert.ok(collector.codexIncomplete)
    }
  }
}
run().finally(()=>fs.rmSync(home,{recursive:true,force:true}))
