import * as os from 'node:os'

function validIPv4(ip: string): boolean {
  const parts = ip.split('.')
  return parts.length === 4 && parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)
}

export function isLanIPv4(ip: string): boolean {
  if (!validIPv4(ip)) return false
  const [a, b] = ip.split('.').map(Number)
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

// Shared address space is also used outside of VPNs. This check does not
// establish device identity and must never replace request authentication.
export function isPeerIPv4(ip: string): boolean {
  if (isLanIPv4(ip)) return true
  const [a, b] = ip.split('.').map(Number)
  return a === 100 && b >= 64 && b <= 127 && validIPv4(ip)
}

function exact(ip: string): boolean {
  return ip === '127.0.0.1' || isPeerIPv4(ip)
}

export function peerPolicy(bind: unknown, sources: unknown) {
  if (typeof bind !== 'string' || typeof sources !== 'string') return null
  const address = bind.trim()
  const list = sources.split(',').map(s => s.trim())
  if (!exact(address) || !list.every(exact)) return null
  const allowed = new Set(list)
  return {
    address,
    accepts(local?: string, remote?: string) {
      // IPv6 and IPv4-mapped addresses do not equal canonical IPv4 literals.
      return local === address && !!remote && allowed.has(remote)
    }
  }
}

export function assignedIPv4(address: string): boolean {
  try {
    return Object.values(os.networkInterfaces()).some(entries =>
      entries?.some(entry => entry.family === 'IPv4' && entry.address === address))
  } catch {
    return false
  }
}
