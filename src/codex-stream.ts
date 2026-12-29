import type { FileHandle } from 'node:fs/promises'

const MAX_LINE = 1024 * 1024
const CHUNK = 128 * 1024

export interface Cursor {
  offset: number
  line: number
  skipping: boolean
  incomplete: boolean
  partial: boolean
  anchor: string
}

// Verify the bytes just before the checkpoint in case a writer truncated and
// regrew the same inode between polls. Never use character counts as offsets.
export async function anchorAt(file: FileHandle, end: number): Promise<string> {
  const buf = Buffer.alloc(Math.min(64, end))
  if (!buf.length) return ''
  const { bytesRead } = await file.read(buf, 0, buf.length, end - buf.length)
  if (bytesRead !== buf.length) throw new Error('Codex file changed during read')
  return buf.toString('hex')
}

export async function readCodexLines(
  file: FileHandle, size: number, cursor: Cursor,
  consume: (line: string, index: number) => void
): Promise<void> {
  const buf = Buffer.alloc(CHUNK)
  let position = cursor.offset
  let parts: Buffer[] = []
  let length = 0
  cursor.partial = false

  while (position < size) {
    const { bytesRead } = await file.read(buf, 0, Math.min(CHUNK, size - position), position)
    if (!bytesRead) throw new Error('Codex file truncated during read')
    const chunk = buf.subarray(0, bytesRead)
    let start = 0
    while (start < bytesRead) {
      const newline = chunk.indexOf(10, start)
      const end = newline < 0 ? bytesRead : newline
      if (!cursor.skipping) {
        length += end - start
        if (length > MAX_LINE) {
          cursor.incomplete = cursor.skipping = true
          parts = []
        } else if (newline < 0) {
          // Copy raw bytes only across reads, including any split UTF-8 sequence.
          parts.push(Buffer.from(chunk.subarray(start, end)))
        } else {
          const line = parts.length
            ? Buffer.concat([...parts, chunk.subarray(start, end)], length).toString('utf8')
            : chunk.toString('utf8', start, end)
          consume(line.trim(), cursor.line)
        }
      }
      if (newline < 0) break
      cursor.line++
      cursor.skipping = false
      length = 0
      parts = []
      start = newline + 1
    }
    position += bytesRead
  }
  cursor.offset = size
  if (parts.length) {
    // Existing exports can end in a valid object without LF. Consume it once,
    // then wait for the separator. Replay only an unfinished record on growth.
    const tail = Buffer.concat(parts, length).toString('utf8').trim()
    try {
      JSON.parse(tail)
    } catch {
      cursor.offset -= length
      cursor.partial = true
      return
    }
    consume(tail, cursor.line)
    cursor.skipping = true
  }
}
