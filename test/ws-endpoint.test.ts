// The extension learns its user's daemon port from the native host's pong
// (extension/src/background/ws-endpoint.ts). uid 501 keeps 19222, so the
// default is unchanged; a pong naming another port moves the WebSocket lane,
// and the port is saved so later worker and browser starts dial it first.
import { afterAll, beforeEach, describe, expect, test } from "bun:test"

const session: Record<string, unknown> = {}
const local: Record<string, unknown> = {}
const area = (store: Record<string, unknown>) => ({
  set: async (v: Record<string, unknown>) => { Object.assign(store, v) },
  get: async (k: string) => ({ [k]: store[k] }),
})
const fakeChrome = { storage: { session: area(session), local: area(local) } as Record<string, unknown> }
const hadOriginalChrome = Object.prototype.hasOwnProperty.call(globalThis, "chrome")
const originalChrome = (globalThis as { chrome?: unknown }).chrome
;(globalThis as { chrome?: unknown }).chrome = fakeChrome
const mod = await import("../extension/src/background/ws-endpoint")

describe("ws-endpoint", () => {
  beforeEach(() => {
    ;(globalThis as { chrome?: unknown }).chrome = fakeChrome
    fakeChrome.storage = { session: area(session), local: area(local) }
    mod.resetWsEndpointForTesting()
    delete session.wsPort
    delete local.wsPort
  })

  // The module is shared with every other test file in the run: leave it on
  // the default port and put the global back.
  afterAll(() => {
    mod.resetWsEndpointForTesting()
    if (hadOriginalChrome) (globalThis as { chrome?: unknown }).chrome = originalChrome
    else delete (globalThis as { chrome?: unknown }).chrome
  })

  test("dials the primary account's port on loopback by IP until told otherwise", () => {
    expect(mod.wsEndpoint()).toBe("ws://127.0.0.1:19222")
  })

  test("a pong with another user's port moves the lane and notifies listeners", () => {
    const seen: number[] = []
    mod.onWsPortChange((p) => seen.push(p))
    expect(mod.adoptWsPort(19228)).toBe(true)
    expect(mod.wsEndpoint()).toBe("ws://127.0.0.1:19228")
    expect(seen).toEqual([19228])
    expect(session.wsPort).toBe(19228)
  })

  test("the same port, junk, or out-of-range values change nothing", () => {
    expect(mod.adoptWsPort(19222)).toBe(false)
    expect(mod.adoptWsPort("19228")).toBe(false)
    expect(mod.adoptWsPort(0)).toBe(false)
    expect(mod.adoptWsPort(70000)).toBe(false)
    expect(mod.adoptWsPort(undefined)).toBe(false)
    expect(mod.wsEndpoint()).toBe("ws://127.0.0.1:19222")
  })

  test("a service-worker restart restores the last reported port", async () => {
    session.wsPort = 19230
    await mod.restoreWsPort()
    expect(mod.currentWsPort()).toBe(19230)
  })

  test("a pong's port is also saved where a browser restart keeps it", () => {
    mod.adoptWsPort(19228)
    expect(local.wsPort).toBe(19228)
  })

  test("a browser restart clears session storage; the port comes back from local", async () => {
    local.wsPort = 19224
    await mod.restoreWsPort()
    expect(mod.wsEndpoint()).toBe("ws://127.0.0.1:19224")
    expect(session.wsPort).toBe(19224)
  })

  test("session storage outranks local storage", async () => {
    session.wsPort = 19226
    local.wsPort = 19224
    await mod.restoreWsPort()
    expect(mod.currentWsPort()).toBe(19226)
  })

  test("a restore is reported in flight until the saved port is applied", async () => {
    local.wsPort = 19224
    expect(mod.pendingWsPortRestore()).toBeNull()
    const restored = mod.restoreWsPort()
    expect(mod.pendingWsPortRestore()).not.toBeNull()
    expect(mod.currentWsPort()).toBe(19222)
    await restored
    expect(mod.pendingWsPortRestore()).toBeNull()
    expect(mod.currentWsPort()).toBe(19224)
  })

  test("a host without storage has nothing to wait for", async () => {
    fakeChrome.storage = {}
    void mod.restoreWsPort()
    expect(mod.pendingWsPortRestore()).toBeNull()
    delete (globalThis as { chrome?: unknown }).chrome
    void mod.restoreWsPort()
    expect(mod.pendingWsPortRestore()).toBeNull()
    expect(mod.wsEndpoint()).toBe("ws://127.0.0.1:19222")
  })

  test("a storage read that never answers is given up on, keeping the default", async () => {
    fakeChrome.storage = { session: { get: () => new Promise(() => {}), set: async () => {} } }
    await mod.restoreWsPort(20)
    expect(mod.pendingWsPortRestore()).toBeNull()
    expect(mod.wsEndpoint()).toBe("ws://127.0.0.1:19222")
  })

  test("a failing storage area neither throws nor stops the other one", async () => {
    fakeChrome.storage = {
      session: { get: async () => { throw new Error("session unavailable") }, set: async () => { throw new Error("session unavailable") } },
      local: area(local),
    }
    local.wsPort = 19224
    await mod.restoreWsPort()
    expect(mod.currentWsPort()).toBe(19224)
    expect(mod.adoptWsPort(19228)).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(local.wsPort).toBe(19228)
  })

  test("a port the native host reported in this run outranks a saved one that lands later", async () => {
    local.wsPort = 19230
    const restored = mod.restoreWsPort()
    expect(mod.adoptWsPort(19224)).toBe(true)
    await restored
    expect(mod.currentWsPort()).toBe(19224)
  })
})
