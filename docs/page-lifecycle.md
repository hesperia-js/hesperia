# Cached page lifecycle

The route host owns page cache entries. A cached entry retains one `Owner`
subtree and the native nodes created by that subtree. The host parks those
nodes outside the mounted container, then calls `owner.suspend()`. The runtime
marks the subtree suspended, disconnects its reactive observers, releases feed
listeners, disconnects binding membership observers, and runs each registered
effect cleanup once. Component bodies do not run again.

Restoration has the reverse ordering. The host must put the retained native
nodes back into their rendered position before calling `owner.resume()`. Resume
marks the complete subtree mounted, reconnects binding observers and feed
listeners, and tracks each retained render work item against the current
readables. That refreshes the DOM from the newest stored values. It then runs
effects in the existing children-first, sibling, and registration order. The
component bodies remain untouched.

The host must keep cached page owners separate from visible shared layouts.
Disposing a layout must not dispose an inactive cached page, and restoring one
history entry must resume only that entry's subtree. A cached page task may
continue and settle its Aeolia stores while the page is suspended; those
settlements do not render the parked DOM or run the page's effects. Eviction is
different from suspension: the host calls `owner.dispose(reason)`, which revokes
the subtree and removes its native nodes synchronously, then returns a Promise
that joins cleanup callbacks which returned Promises. The callback list is
invoked once in reverse registration order; callbacks are not awaited one at a
time. A rejected join preserves the original failures, including `undefined`,
in callback invocation order.

A server session retains this order within each Owner, even if cleanup
Promises settle in reverse. If a cleanup returns another Owner's disposal
Promise, the session reports the original causes once. A detached child
can still contribute a failure after its nodes have left the tree.
When the other Owner belongs to a different session, each session reports
the failure through its own retirement Promise.

Disposal cancels queued render and effect work without a final render or effect
flush. Async effect cleanup remains a separate lifecycle from `client.cleanup`.

The first retirement entry chooses how failures are reported. A join-first
`dispose()` reports its failures through the returned Promise and does not also
send them through the Owner error route. A `disposeSync()` entry
revokes immediately and reports synchronous failures through that route; any
observed asynchronous failures are reported once when they settle. A later
`dispose()` joins that same operation without changing its reporting mode.
Repeated or reentrant disposal returns the same operation. A reporter exception
still escapes a synchronous `disposeSync()` call.

Cleanup return values of `undefined`, `null`, or another primitive are ignored.
For an object or function return, the runtime uses the native Promise observer
without reading an arbitrary `then` property. If that observer cannot attach,
the runtime records the attachment cause as an incomplete-retirement fault and
continues teardown, because the returned work may still be running. A cleanup
join covers returned cleanup work and actual Owner-owned releases; unrelated
or unreturned work is outside that join. It also does not extend owner-bound
write access across an `await`. The application's `settled()` retains its
render-and-effect meaning and does not wait for retirement.

These methods are runtime integration seams for the route host. They are not
an authored lifecycle callback API. The host should use the history entry as
the cache identity, preserve query-entry sharing of the existing page owner,
and apply its configured FIFO bound before evicting entries.
