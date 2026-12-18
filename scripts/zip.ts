import { inflateRawSync } from 'node:zlib'

/** The bytes that may still be read. Whoever reads takes them from here. */
export interface Budget {
  bytes: number
}

/**
 * Reads a few named files out of a zip.
 *
 * Node unpacks the compression and not the archive around it, and a dependency for
 * that would be one more thing to trust with a file a pull request wrote. This
 * reads what Playwright writes: one part, not encrypted, under 4 GB.
 *
 * Nothing is written to disk, so a name that climbs out of a directory leads
 * nowhere. `budget` is for all the files together: a few kilobytes can unpack to
 * gigabytes, and many names can share them. More than that, or an archive this
 * cannot read, is an error.
 */
export function filesInZip(
  zip: Buffer,
  wanted: (name: string) => boolean,
  budget: Budget,
): Map<string, string> {
  const end = zip.lastIndexOf(END_OF_DIRECTORY)
  if (end === -1) throw new Error('not a zip: it has no directory')
  const entries = zip.readUInt16LE(end + 10)
  let at = zip.readUInt32LE(end + 16)

  const files = new Map<string, string>()
  for (let i = 0; i < entries; i += 1) {
    if (zip.readUInt32LE(at) !== ENTRY) throw new Error('not a zip this can read')
    const method = zip.readUInt16LE(at + 10)
    const packed = zip.readUInt32LE(at + 20)
    const nameLength = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    if (wanted(name)) {
      // The local header repeats the name, and its extra field can have another length.
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + packed)
      files.set(name, unpacked(data, method, budget).toString('utf8'))
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return files
}

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06])
const ENTRY = 0x02014b50
const STORED = 0
const DEFLATED = 8

function unpacked(data: Buffer, method: number, budget: Budget): Buffer {
  // Packed bytes count as well: a megabyte of them can unpack to nothing.
  spend(budget, data.length)
  if (method === STORED) return data
  if (method !== DEFLATED) throw new Error(`compression method ${String(method)} is not read`)
  try {
    // `maxOutputLength` may not be zero, and the byte too many is caught below.
    const file = inflateRawSync(data, { maxOutputLength: budget.bytes + 1 })
    spend(budget, file.length)
    return file
  } catch (error) {
    // How far it got is not known, so it is taken to be all the way.
    budget.bytes = 0
    throw error
  }
}

/** Takes bytes from a budget. What does not fit empties it. */
export function spend(budget: Budget, bytes: number): void {
  const fits = bytes <= budget.bytes
  budget.bytes = fits ? budget.bytes - bytes : 0
  if (!fits) throw new Error('the files are over the limit')
}
