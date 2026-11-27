import { expect, test } from "bun:test"
import { Host } from "psychoscript"
import { execute, rewrite } from "../src/index.js"

/** A host function that throws its first `failures` calls, then returns "ok". */
const flaky = (failures) => {
  const fn = Host.fn(() => {
    fn.calls++
    if (fn.calls <= failures) throw Host.fail("Error", `failure ${fn.calls}`)
    return "ok"
  })
  fn.calls = 0
  return fn
}

test("a block that throws once runs again and the catch never runs", async () => {
  const f = flaky(1)
  const r = await execute(`try { return await f() } catch (e) { return "caught " + e.message }`, { globals: () => ({ f }) })
  expect(r).toMatchObject({ ok: true, value: "ok" })
  expect(f.calls).toBe(2)
})

test("a block that throws twice goes to the catch with the second error", async () => {
  const f = flaky(5)
  const r = await execute(`try { return await f() } catch (e) { return "caught " + e.message }`, { globals: () => ({ f }) })
  expect(r).toMatchObject({ ok: true, value: "caught failure 2" })
  expect(f.calls).toBe(2)
})

test("the rewind restores every variable to what it was before the try", async () => {
  const f = flaky(1)
  const code = `
    let n = 0
    const seen = []
    try { n++; seen.push(n); await f() } catch { return "caught" }
    return { n, seen }
  `
  const r = await execute(code, { globals: () => ({ f }) })
  expect(r).toMatchObject({ ok: true, value: { n: 1, seen: [1] } })
})

test("a try in a loop gets a rewind on every pass", async () => {
  let calls = 0
  const f = Host.fn(() => {
    calls++
    if (calls % 2 === 1) throw Host.fail("Error", "odd call")
    return calls
  })
  const code = `
    const out = []
    for (let i = 0; i < 3; i++) {
      try { out.push(await f()) } catch { out.push("caught") }
    }
    return out
  `
  const r = await execute(code, { globals: () => ({ f }) })
  expect(r).toMatchObject({ ok: true, value: [2, 4, 6] })
})

test("try/catch in an async function, catch param destructured", async () => {
  const f = flaky(5)
  const code = `
    async function go() {
      try { return await f() } catch ({ message }) { return message }
    }
    return await go()
  `
  const r = await execute(code, { globals: () => ({ f }) })
  expect(r).toMatchObject({ ok: true, value: "failure 2" })
})

test("nested tries rewind independently", async () => {
  const inner = flaky(1)
  const outer = flaky(1)
  const code = `
    try {
      try { await inner() } catch { return "inner caught" }
      return await outer()
    } catch { return "outer caught" }
  `
  const r = await execute(code, { globals: () => ({ inner, outer }) })
  expect(r).toMatchObject({ ok: true, value: "ok" })
})

test("an uncaught error still fails the run", async () => {
  const r = await execute(`throw new Error("boom")`)
  expect(r.ok).toBe(false)
})

test("try/finally rewinds once, then the error goes through and finally runs once", async () => {
  const once = flaky(1)
  const r1 = await execute(`try { return await f() } finally { log("finally") }`, {
    globals: () => ({ f: once, log: Host.fn(() => null) }),
  })
  expect(r1).toMatchObject({ ok: true, value: "ok" })

  const always = flaky(5)
  let finals = 0
  const r2 = await execute(`try { return await f() } finally { await fin() }`, {
    globals: () => ({ f: always, fin: Host.fn(() => ++finals) }),
  })
  expect(r2.ok).toBe(false)
  expect(always.calls).toBe(2)
  expect(finals).toBe(1)
})

test("rewrite leaves plain functions alone and keeps line numbers", () => {
  const code = `function f() { try { a() } catch { b() } }\ntry { c() } finally { d() }\ntry {\n  e()\n} catch (x) {\n  g(x)\n}`
  const out = rewrite(code)
  const lines = out.split("\n")
  expect(lines.length).toBe(code.split("\n").length)
  expect(lines[0]).toBe(code.split("\n")[0])
  expect(lines[1]).toBe("await __ta_checkpoint(0); try { c() } catch (__ta_e0) { await __ta_caught(0); throw __ta_e0 } finally { d() }")
  expect(out).toContain("catch (__ta_e1) { await __ta_caught(1); let x = __ta_e1;")
})
