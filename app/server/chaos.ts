/**
 * Seeded, reproducible latency on the server's answers. Off unless asked for.
 *
 * Seeded rather than random, so a run can be repeated with the same delays. The
 * generator advances once per delayed request.
 *
 * `tests/e2e/README.md` says what it is for, and which seed reproduces what.
 */

/** Per-endpoint delay ranges, in milliseconds. */
export interface Profile {
  min: number
  max: number
}

/** What each endpoint can be delayed by. Health is never delayed: `npm run dev` waits on it. */
export const PROFILE: Readonly<Record<string, Profile>> = {
  'PATCH /api/tasks/reorder': { min: 0, max: 400 },
  'PATCH /api/tasks/:id/complete': { min: 0, max: 250 },
  'PATCH /api/tasks/:id': { min: 0, max: 150 },
  'POST /api/tasks': { min: 0, max: 150 },
  'DELETE /api/tasks/:id': { min: 0, max: 150 },
  'GET /api/tasks': { min: 0, max: 60 },
}

export const DEFAULT_PROFILE: Profile = { min: 0, max: 0 }

/**
 * A 32-bit mulberry generator.
 *
 * Small, well-known, and — the part that matters here — entirely reproducible
 * from its seed. `Math.random` cannot be seeded.
 */
export function generator(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface ChaosEnv {
  SENTRA_CHAOS?: string | undefined
}

/**
 * The seed, or null for off.
 *
 * Any value that is not a whole number is off rather than an error. This is a
 * debugging switch, and refusing to start because somebody typed `SENTRA_CHAOS=`
 * would be a worse failure than ignoring it — but `SENTRA_CHAOS=0` is a valid
 * seed and must not be read as "false".
 */
export function seedFrom(env: ChaosEnv): number | null {
  const raw = env.SENTRA_CHAOS
  if (raw === undefined || raw.trim() === '') return null

  const parsed = Number(raw)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

export interface Chaos {
  enabled: boolean
  seed: number | null
  /** Milliseconds to delay this request. Always 0 when disabled. */
  delay: (route: string) => number
}

export const OFF: Chaos = { enabled: false, seed: null, delay: () => 0 }

/**
 * A chaos source for one process.
 *
 * The generator is shared across routes and advances once per delayed request,
 * so the *sequence* of delays is what the seed decides — which is the thing a
 * reproduction needs. Per-route generators would make a delay depend on how many
 * requests of that kind came before it, and two runs that differ by one extra
 * `GET` would diverge.
 */
export function chaosFrom(env: ChaosEnv): Chaos {
  const seed = seedFrom(env)
  if (seed === null) return OFF

  const random = generator(seed)
  return {
    enabled: true,
    seed,
    delay: (route) => {
      const { min, max } = PROFILE[route] ?? DEFAULT_PROFILE
      return Math.round(min + random() * (max - min))
    },
  }
}
