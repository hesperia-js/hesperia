# Iterator closing on a labeled continue

The reference files reproduce the Test262 case and its root license at commit
`a801bdf7863bc44ffeb75c7d6fbddaddfdf95898`. The `.txt` suffix keeps both
files outside the test runner. [Upstream case](https://github.com/tc39/test262/blob/a801bdf7863bc44ffeb75c7d6fbddaddfdf95898/test/language/statements/for-of/iterator-close-via-continue.js) · [Upstream license](https://github.com/tc39/test262/blob/a801bdf7863bc44ffeb75c7d6fbddaddfdf95898/LICENSE)

The case exercises the synchronous `for-of` rule that closes the iterator
when a `continue` targets an enclosing loop. [ECMAScript ForIn/OfBodyEvaluation](https://tc39.es/ecma262/#sec-runtime-semantics-forin-div-ofbodyevaluation-lhs-stmt-iterator-lhskind-labelset)

The Hesperia test compiles the labeled loop and imports the emitted module.
The test passes in a finite iterable and records iterator creation, the first
step, the loop body, and the call to `return()`. One ordered assertion replaces
the upstream counters and Test262's `assert.sameValue` harness. An extra step
terminates the iterable and remains visible in the trace. The adaptation covers
this synchronous case only. [Compiler loop tests](../../../loops.test.ts)
