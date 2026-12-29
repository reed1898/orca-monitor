// Run from the repository root with esbuild available. Only the unmodified
// 1.8.3 server listens, on loopback. Both stores and all identities are fixtures.
const { buildSync } = require('esbuild')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pulse-upgrade-'))
const release = '6c5e2d089062ae7dd563fcf4d87b3697f3e5325a'
try {
  const archive = execFileSync('git', ['archive', release, 'src'], { maxBuffer: 16 * 1024 * 1024 })
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: archive })
  const config = { bundle: true, platform: 'node', format: 'esm' }
  buildSync({ ...config, outfile: path.join(dir, 'host.mjs'), stdin: {
    contents: "export {WideDashboardServer} from './src/wide-server'; export {LanPairing} from './src/lan-pairing'",
    resolveDir: dir
  } })
  buildSync({ ...config, entryPoints: ['src/pair-upgrade.ts', 'src/lan-auth.ts', 'src/peer-client.ts'],
    outdir: dir, outExtension: { '.js': '.mjs' } })
  fs.copyFileSync(path.join(__dirname, 'upgrade-loopback.mjs'), path.join(dir, 'check.mjs'))
  execFileSync(process.execPath, [path.join(dir, 'check.mjs')], { stdio: 'inherit' })
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}
