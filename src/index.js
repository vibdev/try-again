// try-again: every try/catch in a psychoscript program gets one rewind.
//
// Before the program compiles, each try statement with a catch is rewritten (on the same line, so line numbers in
// errors still match the source):
//
//   try { ... } catch (e) { ... }
//     becomes
//   await __ta_checkpoint(0); try { ... } catch (__ta_e0) { await __ta_caught(0); let e = __ta_e0; ... }
//
// At __ta_checkpoint the run is suspended and its snapshot kept. The first time that try reaches __ta_caught, the run
// resumes from the snapshot instead: it is back before the try with every variable as it was, and the block runs
// again. If it throws a second time, the catch runs as written. A try inside a loop gets a fresh rewind on each pass.

import { parse } from "acorn"
import { Host, Runtime, fromBytes, toBytes } from "psychoscript"

const FUNCTION = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])

/** Walks an ESTree node, calling enter(node, ancestors) for each. */
function walk(node, enter, ancestors = []) {
  if (!node || typeof node.type !== "string") return
  enter(node, ancestors)
  ancestors.push(node)
  for (const key in node) {
    const child = node[key]
    if (Array.isArray(child)) for (const c of child) walk(c, enter, ancestors)
    else if (child && typeof child.type === "string") walk(child, enter, ancestors)
  }
  ancestors.pop()
}

/**
 * Instruments every try the program can `await` in (top level and async functions). A try in a plain function is
 * left alone: psychoscript can only suspend a run at an `await`.
 */
export function rewrite(code) {
  const ast = parse(code, {
    ecmaVersion: "latest",
    sourceType: "script",
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
  })
  const edits = [] // { at, remove, text }
  let tries = 0

  const canAwait = (ancestors) => {
    for (let i = ancestors.length - 1; i >= 0; i--) if (FUNCTION.has(ancestors[i].type)) return ancestors[i].async
    return true
  }

  walk(ast, (node, ancestors) => {
    if (node.type !== "TryStatement" || !canAwait(ancestors)) return
    const id = tries++
    const h = node.handler
    const tmp = `__ta_e${id}`
    edits.push({ at: node.start, remove: 0, text: `await __ta_checkpoint(${id}); ` })
    if (!h) {
      // try/finally: a catch that rewinds once, then lets the error through as before.
      edits.push({ at: node.block.end, remove: 0, text: ` catch (${tmp}) { await __ta_caught(${id}); throw ${tmp} }` })
      return
    }
    let bind = ""
    if (h.param) {
      bind = ` let ${code.slice(h.param.start, h.param.end)} = ${tmp};`
      edits.push({ at: h.param.start, remove: h.param.end - h.param.start, text: tmp })
    } else {
      edits.push({ at: h.start, remove: h.body.start - h.start, text: `catch (${tmp}) ` })
    }
    edits.push({ at: h.body.start + 1, remove: 0, text: ` await __ta_caught(${id});${bind}` })
  })

  edits.sort((a, b) => b.at - a.at)
  let out = code
  for (const e of edits) out = out.slice(0, e.at) + e.text + out.slice(e.at + e.remove)
  return out
}

/**
 * Runs `code` like `Runtime.make(options).execute(code, { signal })`, with one rewind per try/catch. Every other
 * option goes to `Runtime.make` unchanged. Host functions still running when a try is entered or caught must be
 * `idempotent` (the run is suspended there).
 */
export async function execute(code, options = {}) {
  const { signal, globals: userGlobals, ...runtimeOptions } = options

  // What the current step stops on, and the parked call it answers when it resumes (the resumed run re-issues the
  // call it was suspended in, with the same key).
  let current
  const park = (kind, call, id) => {
    const key = String(call.key)
    if (current.answer === key) {
      current.answer = undefined
      return null
    }
    current.stop({ kind, key, id })
    return new Promise(() => {})
  }
  const parkFn = (kind) => Host.fn(([id], call) => park(kind, call, Number(id)), { type: "async", idempotent: true })

  const runtime = Runtime.make({
    ...runtimeOptions,
    globals: (run) => ({
      ...userGlobals?.(run),
      __ta_checkpoint: parkFn("checkpoint"),
      __ta_caught: parkFn("caught"),
    }),
  })

  /** Runs from the code or a snapshot until the program finishes or parks. */
  async function step({ bytes, answer }) {
    const stopped = new Promise((stop) => (current = { stop, answer }))
    const program = bytes ? runtime.resume(fromBytes(bytes)) : runtime.program(rewritten)
    const running = program.run({ signal })
    const first = await Promise.race([running.then((result) => ({ result })), stopped.then((stop) => ({ stop }))])
    if (first.result) return first
    const outcome = await program.suspend()
    await running.catch(() => {})
    if (!outcome.state) throw new Error(`try-again: could not suspend the run: ${JSON.stringify(outcome)}`)
    return { stop: first.stop, bytes: toBytes(outcome.state) }
  }

  const rewritten = rewrite(code)
  const checkpoints = new Map() // try id -> { key, bytes, rewound }
  let next = {}
  for (;;) {
    const { result, stop, bytes } = await step(next)
    if (result) return result
    const cp = checkpoints.get(stop.id)
    if (stop.kind === "checkpoint") {
      checkpoints.set(stop.id, { key: stop.key, bytes, rewound: false })
      next = { bytes, answer: stop.key }
    } else if (cp && !cp.rewound) {
      cp.rewound = true
      next = { bytes: cp.bytes, answer: cp.key }
    } else {
      next = { bytes, answer: stop.key }
    }
  }
}
