# Hesperia tests

Reader: engineers implementing or reviewing the compiler and browser runtime.

Test what an application can observe, then use focused checks to locate failures.
The [CI guide](../docs/ci.md) describes required verification, coverage, and rules
for the independent golden suite and selecting affected cases from changed paths.
The [golden browser cases](../golden/README.md)
now cover 34 authored Playwright cases across ten spec files. They run outside
framework tests in Chromium, Firefox, and WebKit. The selector and planner map
changed paths to affected specs and fall back to all discovered specs when
impact is uncertain. Release candidates run the complete suite.

| Directory  | Contract under test                                                                          |
| ---------- | -------------------------------------------------------------------------------------------- |
| `compiler` | Authored syntax, checked types, generated code, canonical meaning, and source maps           |
| `runtime`  | DOM identity, component lifetimes, effects, bindings, structural updates, and recovery       |
| `data`     | Task invocation, cancellation, query readiness, and component ownership                      |
| `tooling`  | Starter creation, checking before emission, browser builds, preview, and development reload  |
| `routing`  | Filesystem route matching, guards, departure checks, query changes, and native links         |
| `editor`   | Shared checking snapshots and the built language server's source navigation protocol         |
| `hosting`  | Captured browser builds, mount canonicalization, and standalone asset/document requests      |
| `native`   | Public native gRPC channels and finite adapters through a real Node HTTP/2 peer              |
| `browser`  | Compiled public applications in Chromium, Firefox, and WebKit                                |
| `ci`       | Golden selection and coverage receipts, workflow result and branch gates, and release policy |

Build the package before consumer checks. Run a focused suite while changing its
implementation, then run the integrated gate once dependent work is ready:

```sh
bun run build
bun test tests/runtime
bun run check
```

`bun run check` is the local integrated functional gate. Run the coverage
producer and checker below separately. Full acceptance also requires Windows/Linux
evidence and author review of the final Golden baseline
described in [the CI guide](../docs/ci.md).

`bun run test` builds the packages and runs the compiler, runtime, data, tooling,
routing, editor, hosting, and CI-selection suites. `bun run test:browser` runs
the local Playwright CLI with Bun. The installed-app browser test requires
`HESPERIA_SCHEDULING_NODE_22_23_2_EXE` to name an absolute Node 22.23.2 executable
for its scheduling compatibility check.
The browser fixture server compiles TSX and bundles the resulting application;
the browser tests exercise the bundle, including retained native objects and
synchronous DOM updates. The first counter fixture alone does not establish the
full milestone.

To run Chromium tests with a specific Chrome for Testing executable, set
`HESPERIA_CHROME_EXECUTABLE_PATH` to its absolute path. An empty, relative, or
missing file path is rejected. Without the variable, tests use the Chromium
version installed by Playwright. Firefox and WebKit keep their Playwright
executables. Playwright does not guarantee compatibility with a different
browser version.

CI provisions Chrome Headless Shell 157.0.8103.78 for browser-bearing jobs and
requires the executable path. The shell supports headless runs only. CI logs the
download and executable SHA-256 hashes and checks the browser version. The hashes
identify the downloaded bytes; they are not independently published Google
checksums.

### Workerd preview qualification

The Workerd owner in [tooling/hosting-production.test.ts](tooling/hosting-production.test.ts) builds
a Workerd V4 capture produced by the compiler and starts it through the previewProject path.
It requires workerd@1.20261024.1 and the matching @cloudflare/workerd-windows-64 or
@cloudflare/workerd-linux-64 optional package in the test workspace. The test links
those already-installed packages into its temporary application. It fails if the profile
is missing or mismatched and does not install or skip the runtime. The full bun run test
suite includes this owner. A passing module Worker test does not prove a configured
Durable Object binding or native transport drain.

The `native` profile runs separately with `bun run test:native-channel`; ordinary `test` and `check` do not select it.
The installed package jobs run this profile on Ubuntu and Windows against the
fresh workspace build with Node 22.23.2. The separate packed consumer checks
still exercise the actual release archives.
Set `HESPERIA_GRPC_NODE` to the selected absolute Node 22.23.2 executable and
`HESPERIA_GRPC_CHANNEL_OUTPUT_ROOT` to an absolute package consumer root with
TypeScript 7.0.2 and `@types/node` 22.20.2 under `node_modules`. The root can use
workspace-linked build outputs or packages installed from archives. Archive runs
require a clean external consumer populated from the selected tarballs. The Bun
test first runs a strict, no-emit NodeNext check of the `.mts` consumer against the
selected packages' public declarations, then launches the public consumer under
that Node process. Both children share one 35-second bound inside the
45-second Bun test. The consumer covers BIDI capacity and lifetime behavior,
client-streaming input typing and terminal cardinality, unary query and mutation
results, and server-stream values with normal and late-error trailers. Every RPC
uses the raw HTTP/2 peer. The wrapper checks that module resolutions match the
emitted public entries and canonical dependency roots reached through the selected
output-root paths. It does not prove that dependency symlink targets physically
remain under that root. Temporary files and the Node compile cache stay under
`<outputRoot>/.hesperia/channel-native-*`.
The caller's qualification profile must bind the output root to the exact source,
build, compiler, archive, and dependency identity. These path checks do not prove
archive origin or source freshness. The test does not install archives. This owner
covers native gRPC only and does not establish browser RPC or the full
installed-package requirement.

The VS Code extension has two real editor gates on Windows. Both use isolated
workspace, user-data, and extension directories, and both are included in
`bun run check`. Install the pinned dependencies with
`bun install --cwd editors/vscode`.

- `bun run test:editor` builds and typechecks the extension, then loads its built
  source through `--extensionDevelopmentPath`. The language server uses workspace
  packages. Native coverage capture uses this development path with its own
  instrumentation and process-observation controls.
- `bun run test:editor:installed` builds npm package candidates and a prerelease
  VSIX, installs them into isolated directories, then runs the installed
  extension against the installed application packages. It retains the result
  and candidate hashes under `.hesperia/editor-package-evidence/`. This checks
  the distribution boundary, including extension identity and physical package
  resolution outside the checkout.

Both gates exercise recognition, diagnostics, navigation, completions, and
unsaved changes. The standalone Windows CI editor job installs the exact VSIX
and npm candidates prepared by the artifact job. Full native editor coverage
remains a separate Windows and Linux gate. See
[the extension guide](../editors/vscode/README.md) for features and
[the editor release guide](../docs/editor-release.md) for commands that reuse
existing candidates or select another VS Code executable. A mocked `vscode`
module cannot replace either native gate.

The Linux editor observer has Python standard-library controls for trace parsing
and editor log retention. CI runs them before the final Linux coverage aggregate.
They do not replace native editor coverage.

```sh
python3 -B editors/vscode/tests/test_linux_observer.py -v
```

The `package` suite runs through `bun run test:package` and the full `check` gate.
It installs Hesperia package archives and Aeolia in a temporary application
outside the repository. The [package manifest helper](package/package-manifest.ts)
reads the exact Aeolia version from the workspace manifest. Local runs pack
the built workspace packages. CI supplies
`HESPERIA_RELEASE_CANDIDATE_DIR` so the installed fixtures use the same candidate
archives on Windows and Linux. Tests that deliberately modify an archive or
build a fixture retain their own preparation. Pinned registry dependencies may
need network access on a machine without a package cache.
The package checks also verify public export targets, rejected legacy paths,
compiler declarations, and the files used by the external TypeScript compiler.
`contents.test.ts` checks every release archive for its package README and guides,
plus byte-identical copies of the three root license files. Without a supplied
candidate, this test prepares archives through the release packaging command.
Installed commands must check, build, and preview the application. A Node process
then verifies the served application in all three browser engines, including a
deep route whose ordinary `api.ts` constructs a custom Aeolia query and mutation,
exports `withAeolia(graph, contract)`, and drives a real query revalidation through
the compiled package. This verifies the package boundary and one public custom
backend flow; it does not cover every milestone application feature.

The package suite also builds an application with linked runtime, compiler,
tooling, and Aeolia packages. The fixture explicitly links the application's
Aeolia import to the same workspace-installed Aeolia instance that the linked
runtime uses. It checks that an adapted API and raw Aeolia readables update
rendered content after a mutation in all three engines. The linked client-state
control retains its DOM node while updating. These checks catch duplicate
module instances caused by resolving one linked file under multiple path names;
they do not prove that separately installed Aeolia copies deduplicate.

### Browser stall diagnostics

The split-build route-table case, asynchronous application-routing case, and
pending-traversal cases retain diagnostics under `.hesperia/browser-diagnostics/`.
Failed selected-test and coverage-group artifacts include this directory. Browser
captures retain the original error, pending requests, native request timing, DOM,
screenshot, and trace when capture completes. Synchronous process journals start
before browser launch and remain active through cleanup, so an outer test timeout
can leave useful checkpoints even when final capture never runs.

The development-deletion cases also keep a persistent directory named
`development-deletion-*` under that diagnostics root, outside their removed
application fixture. The driver records phase begin, completion, and failure
around the original click, style, removal, identity, and counter checks. Before
navigation, a private recorder observes actual pointer and click targets, counter
node identities and mutations, fixture events, native navigation events, and
errors. A MessageChannel task observes the clicked node and current counters in
a later task; a capture-listener microtask can run before the click handler.
These observations do not expose the framework owner lifecycle or prove why a
counter did not increment.

The browser recorder admits at most 500 records per document, including reserved
cap and capture-error records. Text, node lists, mutation batches, payloads, and
pending tasks have separate bounds. The Node receiver limits the whole case to
1,200 browser records and 512,000 payload bytes, with a 6,000-byte record limit,
and writes accepted records to the existing process journal rather than stdout.
Capture-ready, setup, cap, and transport errors are distinct. Missing or truncated
records remain missing evidence. Mutation callbacks batch changes and sample node
state when delivered; they do not record every intermediate write. Node and
browser timestamps use separate clocks. Listener work, task scheduling, console
delivery, tracing, and synchronous journal writes can change timing and hide a
race. A passing instrumented case is a nonreproduction, not a product fix.

The route-table driver also records browser-native document timing at init,
DOMContentLoaded, and load, with a separate Node receipt timestamp. It matches the
exact `/dashboard/` navigation entry even if the page changes its history URL.
Setup, capture errors, and the 12-event limit have distinct records. A successful
setup does not guarantee delivery: missing samples remain missing evidence, and
zero or provisional timing fields do not establish body completion. In the real
held-body control, Firefox exposes a nonzero `responseEnd` before the final bytes
are sent, and that value can remain unchanged at load after all bytes arrive.
It therefore does not establish the actual body-completion timestamp, even in a
final sample. Native body-size fields can also remain zero after `requestfinished`.
Interpret these fields with request completion and any independent body evidence;
the actual route's measured byte counts have no independent expected-body-size assertion.
The held-parser control reads the complete document response while the server
holds a parser-blocking script in the head. Before releasing the script, it
checks the original URL, the document's `loading` state and the absence of a body.
The recorded DOMContentLoaded timestamp is diagnostic. Firefox can report
a nonzero value even before parsing finishes. Both controls sample the browser
clock and wait for it to advance before releasing the response. They require
DOMContentLoaded to start after the sample, even with coarse timestamps.
These controls also check History API correlation and ignore unrelated documents.
Console delivery and synchronous journaling can
perturb timing; native timestamps help distinguish browser progress from later
protocol receipt but do not measure browser CPU or explain missing capture.
Browser and Node time origins are separate clocks. Their raw origins and monotonic
samples are retained; small absolute epoch differences are not calibrated protocol
latency measurements. Prefer phase deltas within the same clock.

Each `bun-parent-*.jsonl`, `node-driver-*.jsonl`, or `bun-driver-*.jsonl` file records
UTC and monotonic timestamps, process identity, and lifecycle checkpoints. An
unreferenced 100 ms timer records gaps above 250 ms; heartbeats at least one second
apart include the current process's CPU and memory usage. These are observation
intervals, not test deadlines. Each journal is limited to 2,000 records and
1,000,000 bytes, with truncation and final lifecycle records reserved within those
limits. Filesystem failures disable capture without replacing the test result.

Server events record request path and method at handler ingress, then handler
return, Promise settlement, or throw. A returned Response does not establish that
its bytes reached the browser. The tooling cases observe the actual preview
handler through a temporary `Bun.serve` hook that is restored when the server is
created; other server startup must not overlap that scope.

The tooling cases retain Playwright `pw:browser` lifecycle output in
`driver-stderr.log`, capped at 8 MiB with a truncation marker. The original error
path still receives complete decoded stderr. Parent journals separately record
Node driver exit, stdout EOF, and stderr EOF. Playwright's browser process-exit
message comes from its child-process `close` event, which includes stdio closure;
it cannot by itself separate browser OS exit from inherited open pipes. Pending
traversal records Bun activity, browser disconnect, and browser-close completion,
but does not collect that raw Playwright lifecycle stream.

Use these timestamps to compare server handling, parent scheduling, driver
scheduling, and browser progress. CPU samples describe only the process writing
the journal, not its browser descendants or the whole host. A timer gap alone
does not identify the cause of a stall. Synchronous writes bound capture volume
but can themselves affect timing. Assertions, browser coverage, and test
deadlines remain authoritative.

### Authored application fixtures

Complete static test programs live in ordinary files under
`tests/package/fixtures`, `tests/tooling/fixtures/applications`,
`tests/compiler/fixtures/applications`, and `tests/editor/fixtures/applications`.
The tests read or copy those files into
the original temporary destinations. Keep compiler-generated output, deliberately
invalid inputs, and exact-position diagnostic cases in their existing setup.

Use `tests/fixtures.code-workspace` with the Hesperia extension to edit the
application fixtures. Build the packages first so imports resolve to their
emitted declarations. The [package fixture guide](package/fixtures/README.md)
explains overlays that require the test's generated application or optional
dependencies. The standalone browser drivers under `tooling/fixtures/drivers`
have a strict JavaScript typecheck included in `bun run typecheck`.

The workspace also opens `create-hesperia` and its frontend template. Edit starter
files under `packages/create-hesperia/templates/frontend` or `templates/elysia`.
The Elysia files replace or extend the frontend starter. The creator's own
`tsconfig.json` checks that overlay against built workspace packages and is not
copied into generated applications.

The public-routing fixture has an editor `tsconfig.json`; its owning test copies
only the named application inputs, preserving their original write order. Its
browser driver reads generated URLs and coverage settings from a JSON file so
large coverage records do not enter the Windows command line.

The low-level `route-build` and `route-dynamic-imports` fixtures preserve the
guard signatures and runtime globals used by their bundle tests. Those signatures
do not represent a fully checked application. Their owning tests remain the
verification boundary; do not change the inputs solely to remove editor errors.

The compiler's class and runtime-semantic fixtures isolate JavaScript behavior
such as class reassignment, setter returns, and parameter shadowing. Keep those
operations intact. Narrow lint exceptions document the behavior being tested;
the owning compiler tests check the emitted code and its results.

Install the matching browser binaries when preparing a new development machine:

```sh
bun --no-env-file --no-install ./node_modules/@playwright/test/cli.js install chromium firefox webkit
```

The browser suite uses at most three workers to bound simultaneous browser
processes. Every configured engine still runs the complete browser test set.

Use completion signals from the operation being tested. For example, await
`settled()` for effects, a task's invocation handle for its result, or the server's
reload event after a source edit. Use controlled time for expiry policies. Avoid
sleeping for a guessed duration or assuming a fixed number of microtasks.

The local `test:coverage` and checker pair measures the in-process suites. It is
bounded evidence, not the complete browser-and-editor milestone gate:

```sh
bun run test:coverage
bun run scripts/ci/check-coverage.ts
```

The first command creates the in-process coverage report. The second enforces
the complete executable-source inventory and both coverage floors. It fails
if any executable source is absent from the report, even when the measured
subset reaches 90%. The inventory includes package sources, the VS Code
extension sources, and the direct-child TypeScript files in `scripts/` and
`scripts/ci/`; see [the CI guide](../docs/ci.md) for the exact scope.

The local checker retains its 90% line and function diagnostic. CI acceptance
uses the combined Windows and Linux captures: line coverage must be strictly
above 85%, and function coverage must be at least 90%. Unmeasured branch
coverage is not evidence about branches. Tests must distinguish failures such as
absent data versus a committed `undefined`, stale work versus the current task,
and ordinary updates versus component recreation. Executing the same lines in a
different test is not a substitute for those distinctions.

Coverage excludes generated `dist` copies, temporary compiler output, test
fixtures and helpers, generated data-URL modules, and dependencies. The LCOV file is written to
`.hesperia/coverage/lcov.info`.
The `test:coverage` report measures the in-process suites above; browser and
editor subprocesses do not contribute to it. A source file absent from that
report is unmeasured, not fully covered.

### Complete cross-owner coverage

The platform capture caller is `bun run test:coverage:final [Code launcher]
[expected-version-prefix]`. Both arguments are optional; CI passes the verified
editor path and actual resolved stable version. Without the second argument,
local coverage requires the extension's existing `engines.vscode` compatibility
range. An explicit version or prefix adds a strict identity check. It invokes the measured owner launcher
and final coverage driver. Run it after `bun install --frozen-lockfile` and
`bun run build`; the caller does not rebuild the workspace. A successful exit
means all four coverage owners and native evidence completed and passed capture
validation. It does not decide the combined coverage threshold. Local full
capture requires all three Playwright engines. Full CI runs each owner as an
independent job on each OS, then admits all four groups in that OS aggregate;
see [coverage groups and artifact admission](../docs/ci.md) for the commands and
workflow execution binding.

On Windows, supply a compatible VS Code `Code.exe` path. CI resolves current
stable above the extension's engine and API baseline and checks Microsoft's
archive checksum, application manifest, product commit, and executable metadata.
On Linux, supply the package-owned compatible VS Code launcher; the CI runner
checks Microsoft's metadata checksum and product commit, installs Python 3,
Xvfb, and `strace`, and sets `DONT_PROMPT_WSL_INSTALL=1`. The Code version check
validates the launcher but does not open the GUI, run extension-host assertions,
or measure coverage; the final command performs the editor capture. CI prints
apt installation output and the installed versions of `code`, `python3`, `xvfb`,
and `strace`, but it does not capture a complete immutable manifest of every
Code runtime dependency. Those apt-resolved package versions are not pinned to
a snapshot.

For example, use the exact launcher path prepared by the platform setup:

Windows PowerShell:

```powershell
bun run test:coverage:final "$env:VSCODE_CODE_PATH"
```

Linux bash:

```sh
DONT_PROMPT_WSL_INSTALL=1 bun run test:coverage:final "$VSCODE_CODE_PATH"
```

The final driver runs ordinary Bun coverage with the CI test suite included,
the compiled project-worker owner separately, the Chromium CSS
capture ([scenario contract](../scripts/ci/browser-css-coverage-contract.ts)),
and the real editor owner. A separate owner records the final driver's support
hits. Each run keeps its original run ID, output path, native or worker proof,
and canonical maps. The join admits runs only when their source paths, authored
file hashes, full population, and canonical maps match. It adds their hits to
one inventory within each platform capture, counting each authored line or
function once even when several owners contribute hits. CI then combines the two
platform captures by authored location: a line or function counts once if either
platform covered it. The combined result must exceed 85% for lines and reach
90% for functions. Branches are informational.

On successful capture, `.hesperia/coverage/final-runs/<runId>/` contains the
platform `lcov.info`, versioned `platform-coverage-capture.json` receipt, and
`final-coverage-summary.json`, which lists the original family run IDs and
output paths. Capture failures exit nonzero and leave a failed summary listing
the families completed before failure. CI retains bounded producer bundles and
final and original run directories in separate per-platform artifacts, including
after failure. It excludes temporary build-control and launcher directories.
The group manifest verifies every original file by SHA-256 and binds all
four groups to the same checkout SHA, Actions run ID, and attempt. Admission
preserves the original bytes, source maps, transform hashes, and UUIDs while
mapping coverage paths to the aggregate checkout in memory. A failed or missing
group cannot create an accepted platform receipt.
The combined job downloads those artifacts separately; each downloaded root
contains `coverage/` and `ec/`. It runs:

```sh
bun run scripts/ci/run-combined-coverage.ts \
  --windows-root .coverage-artifacts/windows \
  --linux-root .coverage-artifacts/linux \
  --output .hesperia/coverage/combined
```

The command requires one valid capture receipt in each root and rejects
incomplete or mismatched source populations, authored hashes, and location
maps. It writes `combined-coverage-summary.json`, `lcov.info`,
`coverage-final.json`, and `html/index.html` before returning exit 1 when the
numeric threshold fails. Exit 0 means the combined threshold passed; exit 2
means evidence was missing, incomplete, or inconsistent and no combined report
was written. CI retains the combined output in a separate
`hesperia-coverage-combined` artifact even after a threshold failure. Existing
per-platform reports and historical 90% floor results stay separate and are
not reinterpreted as combined acceptance. Use emitted and saved summaries to
locate records instead of guessing a run ID. The final editor family completes its positive artifact
capture and 27 common artifact rejection controls. Linux also runs one positive
raw-only creator replay and five Linux-specific rejection controls, for 32
rejection controls on Linux; Windows adds six Windows-only artifact checks,
for 33 total. The family then runs
two real native process-rejection controls: one for the extension host and one
for the language server. Each native control launches a VS Code session, adding
two sessions per platform's final editor capture. Their subcapture directories
are separate, and their child coverage stays outside the positive family. This
does not replace the dedicated Windows `vscode` job. Full milestone acceptance also requires
successful complete per-platform results, matched source populations and the
combined coverage gate, and author review of the Golden baseline.

The ordinary Linux capture creates a private helper under the real Extension
Host. The observer retains that helper before allowing it to fork, then holds
the child's admission until the helper group has exited and the child's actual
parent has changed. The full baseline retains both genuine process events; the
raw-only creator replay removes exactly the helper event. The fixture completes
before normal deactivation and is absent from both native kill-control sessions.

Linux failure cleanup discovers late traced descendants within the existing
five-second tracer drain budget. Before signaling a newly retained descendant,
it checks raw ancestry, kernel generation, and association with the retained
live tracer. Incomplete identities cannot become admitted process images;
unresolved cleanup or incomplete raw traces keep the capture rejected.
For a child first sampled after its creator exits, executable inheritance uses
the same complete retained-creator adoption proof as process ancestry. The
capture and independent validator each check that proof before accepting a
parent mismatch; executable-image and raw execution ordering checks still apply.

The separate capture tools each gather evidence from a specific owner:

- `bun run scripts/ci/run-coverage.ts <test-path>...` captures the selected Bun
  tests. When running the dedicated compiled-worker test, it also validates
  that worker's captures.
- `bun run scripts/ci/coverage-owner-launcher.ts scripts/ci/run-browser-css-coverage.ts`
  captures the fixture server
  alongside the eleven selected Chromium page scenarios described below.
- `bun run scripts/ci/run-editor-coverage.ts [Code.exe] [expected-version-prefix]`
  captures the real VS Code extension host and language server.

Selecting `tests/tooling/create-hesperia.test.ts` captures 18 piped Creator commands
on Windows and 19 on Ubuntu. On each platform the 12 help, version, and invalid
argument commands exit in preflight and contribute the CLI entry and capture
helper. The six admitted Windows commands and seven admitted Ubuntu commands must
also contribute Creator and both template modules. On Windows, the separate
ConPTY wrapper contributes the seventh admitted command only after the runner
matches its checked child and confirms cancellation exit 130. The runner retains
the full authored source
population and verifies each child against its original source maps, runtime hits,
and natural exit. The installation fixture still supplies its original preload.

Selecting `tests/package/check-installed.test.ts` captures five installed Tooling
commands, including three `--fix` invocations and the intentional tool-failure
case. Each fragment must contain genuine hits from `cli-main.ts`, `check.ts`, and
`coverage-installed-cli.ts`. Other Tooling sibling hits are accepted when present.
The receiver requires five distinct child ordinals from the current run. Existing
failure cases retain their natural nonzero exits.

Run both owners together through the measured launcher:

```sh
bun run scripts/ci/coverage-owner-launcher.ts scripts/ci/run-coverage.ts -- tests/tooling/create-hesperia.test.ts tests/package/check-installed.test.ts
```

These captures do not individually establish the complete milestone coverage
gate. Preserve each run's identity and combine evidence only when it refers to
the same source files and content hashes, with mappings validated against that
source inventory. Recording package execution in a process does not prove that
its parent verification script was captured. Initial
uninstrumented setup and operations after a capture's last snapshot remain
unobserved.

### Browser CSS coverage capture

Use this separate capture to verify that coverage includes the compiler running
in the fixture server and the runtime executing in the browser:

```sh
bun run scripts/ci/coverage-owner-launcher.ts scripts/ci/run-browser-css-coverage.ts
```

The capture selects eleven Chromium page scenarios: successful and failed
direct mounts, successful and failed Document mounting, three async cases
covering composition, bindings, and recovery, three route-host lifecycle cases,
and imported markup. The [scenario
and owner contract](../scripts/ci/browser-css-coverage-contract.ts) defines their
selection. A fixture-server owner is captured alongside the pages. The runner
requires receipts and coverage artifacts for all twelve owners, plus
positive hits for each owner's required authored sources.

Each run keeps its records, coverage artifacts, and merged `lcov.info` under
`.hesperia/coverage/browser-css-runs/<runId>/`. The command prints that directory
and the LCOV path. Files with no recorded hits remain in the measured source
population.

During this capture, the generated coverage preload and fixture server write a
startup journal to stderr with the `[browser-css-startup]` prefix and to
`.hesperia/browser-diagnostics/browser-css-startup/<runId>/`. It records the
authored preload import, initial fixture build, imported-markup preparation,
host creation, server return, and first health request. Each role records its
PID, sequence, and monotonic timestamps. The fixture closes its journal after
the first health request; a missing later phase or final record remains partial
evidence, including when the existing 30-second readiness deadline kills it.

Each role is limited to 32 records, 32 KiB, and 1 KiB per line, including the
stderr prefix. Cap and sink errors use reserved records when a sink survives.
A failed sink cannot change the original startup result. A partial write can
leave a truncated last line in that sink; the other sink may retain its error.
Failed coverage-group artifacts retain this diagnostics directory and the
actual group stderr. Successful runs may show the prefix in the job log, but
the workflow does not upload successful startup journals.

The journal begins after its helper's static imports. The fixture's first body
record also follows the fixture's static imports, so those earlier parse,
linking, and import gaps remain unobserved. Synchronous writes can affect
timing. The records identify the last observed startup boundary; they do not
establish the cause of a timeout. This test support stays outside the existing
executable coverage-source population; the coverage runner keeps its existing
source ownership and admission checks.

This capture runs separately from the ordinary coverage and browser commands.
Its selected scenarios verify this capture path only; complete browser, editor,
application-startup, and CI coverage have separate evidence requirements for
milestone acceptance. The full browser suite and standalone VS Code job remain
independent CI gates, not inputs to the combined coverage report.
