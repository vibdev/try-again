<img src="assets/demo.svg" alt="Someone leans back with headphones on while their terminal shows try blocks failing, rewinding, and passing on their own." width="100%">

## Give Psycho Scripts One More Chance

```
Run psychoscript code with ps-try-again: `import { execute } from "ps-try-again"`, then
`await execute(code, opts)` instead of `Runtime.make(opts).execute(code)`.
Every try in the script (top level or async function) reruns its block once on a throw,
with every script variable rewound to before the try; a second throw falls through to
catch/finally as written. Host calls aren't undone, and a host fn still running when a
try starts or throws needs `idempotent: true`.
```
<sub>library(?) for https://psychoscript.com</sub>
