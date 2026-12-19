// The daemon's WebSocket port is per OS user (shared/platform.ts derivePorts:
// uid 501 keeps 19222). The native host runs as the browsing user and reports
// the port in its pong; the port is saved so later worker and browser starts
// dial it first. Until a port is known, and on hosts without native messaging,
// the primary account's port is dialed. By IP, not `localhost`: the daemon
// binds 127.0.0.1 only.
export const DEFAULT_WS_PORT = 19222
// A storage read that has not answered by now is given up on: a wedged storage
// area may delay the WebSocket lane, never block it.
export const WS_PORT_RESTORE_TIMEOUT_MS = 1_000
const STORAGE_KEY = "wsPort"

let wsPort = DEFAULT_WS_PORT
// A port the native host reported in this worker's lifetime outranks a saved one.
let reportedThisRun = false
let restoring: Promise<void> | null = null
const listeners = new Set<(port: number) => void>()

type PortArea = {
  get?: (key: string) => unknown
  set?: (items: Record<string, unknown>) => unknown
}

// `session` answers a service-worker restart; `local` outlives the browser
// restart (and the extension reload) that clears `session`.
function portAreas(): PortArea[] {
  try {
    const storage = (chrome as unknown as { storage?: { session?: PortArea; local?: PortArea } }).storage
    return [storage?.session, storage?.local].filter((area): area is PortArea => !!area)
  } catch {
    return []
  }
}

function isPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535
}

function applyPort(port: number): boolean {
  if (port === wsPort) return false
  wsPort = port
  for (const area of portAreas()) {
    try { void Promise.resolve(area.set?.({ [STORAGE_KEY]: port })).catch(() => {}) } catch {}
  }
  for (const fn of listeners) fn(port)
  return true
}

async function readSavedPort(): Promise<number | undefined> {
  for (const area of portAreas()) {
    try {
      const saved = (await area.get?.(STORAGE_KEY)) as { wsPort?: unknown } | undefined
      if (isPort(saved?.wsPort)) return saved.wsPort
    } catch {}
  }
  return undefined
}

export function wsEndpoint(): string {
  return `ws://127.0.0.1:${wsPort}`
}

export function currentWsPort(): number {
  return wsPort
}

/** Adopt a port learned from the native host. Returns true when it changed. */
export function adoptWsPort(port: unknown): boolean {
  if (!isPort(port)) return false
  reportedThisRun = true
  return applyPort(port)
}

export function onWsPortChange(fn: (port: number) => void): void {
  listeners.add(fn)
}

/**
 * Worker start: reuse the port the last pong reported. Resolves once the saved
 * port is applied or given up on. A host with no storage area has nothing to
 * read, so nothing is left in flight.
 */
export function restoreWsPort(timeoutMs: number = WS_PORT_RESTORE_TIMEOUT_MS): Promise<void> {
  if (!portAreas().some((area) => typeof area.get === "function")) return Promise.resolve()
  const read = readSavedPort().then(
    (port) => { if (port !== undefined && !reportedThisRun) applyPort(port) },
    () => {},
  )
  const settled: Promise<void> = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    void read.then(() => {
      clearTimeout(timer)
      resolve()
    })
  }).then(() => {
    if (restoring === settled) restoring = null
  })
  restoring = settled
  return settled
}

/** The restore still in flight, or null. The first WebSocket dial waits on it. */
export function pendingWsPortRestore(): Promise<void> | null {
  return restoring
}

export function resetWsEndpointForTesting(): void {
  wsPort = DEFAULT_WS_PORT
  reportedThisRun = false
  restoring = null
}
