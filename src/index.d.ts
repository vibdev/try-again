import type { Runtime } from "psychoscript"

type MakeOptions = Parameters<typeof Runtime.make>[0]
type Result = Awaited<ReturnType<ReturnType<typeof Runtime.make>["execute"]>>

/** Returns `code` with every awaitable try/catch instrumented for a rewind. Line numbers are unchanged. */
export function rewrite(code: string): string

/**
 * Runs `code` on psychoscript, like `Runtime.make(options).execute(code, { signal })`. The first time a try block
 * throws, the run rewinds to just before that try, with every variable restored, and runs the block again; a second
 * throw goes to the catch.
 */
export function execute(code: string, options?: MakeOptions & { signal?: AbortSignal }): Promise<Result>
