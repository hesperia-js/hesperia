# Installed Hosting HTTP test inputs

`hosting-installed-http.test.ts` keeps its ordinary mode. With no admitted-consumer variables set, the test packs the four local Hesperia packages or uses an explicitly supplied release archive, creates a temporary consumer, installs its dependencies, and removes that temporary workspace after the suite.

The private admitted modes reuse an already installed external consumer. The Express and Elysia profiles use `HESPERIA_EXPRESS_ADMITTED_CONSUMER` and `HESPERIA_EXPRESS_ADMITTED_CONSUMER_SHA256`. The Elysia descriptor uses its closed `hesperia-elysia-admitted-consumer-v1` schema. The H3 modes use separate pairs below. Each descriptor variable must name an absolute path to the reviewed descriptor, and its paired SHA variable must match the descriptor's full SHA-256. Set `HESPERIA_RELEASE_CANDIDATE_DIR` to the same release-candidate directory named in the descriptor. Missing pairs or a mismatched candidate path fail setup instead of falling back to ordinary mode.

The test does not install packages in admitted mode. It validates the supplied consumer root and runs the existing installed-package type and HTTP consumers from a unique scratch directory below that root. The consumer root remains externally owned. Private mode performs one full admission before creating scratch and one full input verification in `afterAll`. Each child launch also rechecks the small pinned inputs, the selected executable, archive and P2 file identities, and the `node_modules` directory identity; the owner then recursively checks scratch immediately before spawning. These per-command checks do not reread archive bytes or rebuild the installed-tree inventory. The full passes do reread all candidate archives through the inherited SRI reader and compute the complete installed-tree inventory. Their cost is UNMEASURED. The inherited reader has no abort signal, so a setup guard cannot interrupt an archive read already in flight; the outer job still needs time and memory limits. The marked scratch directory is removed only if owned processes, setup, the test body, filesystem operations, and final input verification all settle successfully; private `afterEach` leaves app directories in place for evidence retention. If cancellation occurs after the unique scratch directory is created but before its ownership marker is established, the helper records the path and retains the directory because it cannot prove cleanup ownership. It also retains scratch when another ownership or verification check fails. The test writes evidence to the descriptor's new, exclusive `evidenceDirectory`, which must stay outside the consumer, source checkout, candidate directory, descriptor, P2 archive, Bun and Node executables, and Bun configuration.

Run only this owner when using an admitted consumer. Set `HESPERIA_EXPRESS_ADMITTED_CONSUMER` to the descriptor path, `HESPERIA_EXPRESS_ADMITTED_CONSUMER_SHA256` to its reviewed digest, `HESPERIA_RELEASE_CANDIDATE_DIR` to the exact candidate directory, `HESPERIA_PACKAGE_TEST_ROOT` to the source package root containing the P2 Aeolia override, and `HESPERIA_EXPRESS_NODE` to the selected Node 22 executable. Then invoke the pinned Bun 1.4.4 executable in this form, substituting the reviewed absolute paths:

```powershell
& '<Bun 1.4.4 executable>' --no-env-file --no-install --config='<reviewed neutral bunfig.toml>' test tests/package/hosting-installed-http.test.ts
```

The helper requires the neutral configuration to disable preloads and automatic installation and checks the executable and configuration bytes. It rejects ambient `BUN_OPTIONS`, `NODE_OPTIONS`, and `NODE_PATH`. This invocation is specific to this owner; the broader package test suite still has owners with their own installation setup.

## Descriptor fields

The descriptor uses the closed `hesperia-express-admitted-consumer-v1` schema.

| Field                         | What the test checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source`                      | Full Git commit and tree IDs plus a SHA-256 for the external source-selection record. The test matches `source.commit` to the candidate commit. It treats `tree` and the selection-record digest as externally reviewed metadata; it does not read the selection record or prove how the archives were built.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `consumer`                    | Canonical consumer root, exact `package.json` SHA-256, and raw `bun.lock` SHA-256. The test retains both files in the evidence directory and does not parse lock semantics.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `candidate`                   | Canonical release-candidate directory, manifest SHA-256, source commit, version, and exactly the four Hesperia archive pins. Each pin records `name`, `version`, `file`, `bytes`, `sha256`, and `integrity`. Before each full `readReleaseCandidate` pass can read any archive bytes, the helper validates every manifest row, rejects duplicate names/paths and malformed values, and confirms that every archive path names a canonical regular file contained in the candidate's `archives` directory. It compares row metadata and file stat identities before and after the inherited reader returns. These stat comparisons are metadata observations, not content proof; the inherited reader verifies SRI for all candidate archives. The helper also compares each selected archive's path, size, and SHA-256 with its pin. |
| `aeoliaP2`                    | Exact Aeolia P2 version, canonical archive path, byte count, SHA-256, and SHA-512 SRI. The test checks the actual source package's Aeolia override against the canonical file URL and rehashes the archive.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `tools`                       | Canonical Bun and Node executable paths, versions, and SHA-256 digests. Admitted mode requires Bun 1.4.4 and Node 22.23.2. The Node consumer also reports its actual runtime version.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `bunConfig`                   | Canonical path and SHA-256 of the reviewed neutral Bun configuration. The test checks its exact bytes: `preload = []` and `[install] auto = 'disable'`. Private Bun children also receive `--no-env-file`, `--no-install`, and this explicit configuration.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `nodeModules.inventorySha256` | SHA-256 of the full installed-tree inventory described below. The test computes it during initial admission and once more in final `afterAll` verification. Per-command checks verify the root directory identity, not a second full inventory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `evidenceDirectory`           | Absolute path to a directory that does not exist yet. The test creates it without overwriting earlier evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The inventory digest uses compact UTF-8 JSON with no trailing newline:

```text
SHA256(UTF8(JSON.stringify({ entries, packages })))
```

Both arrays sort by normalized POSIX relative path using JavaScript string ordering. The serialized property order is fixed: directory rows use `path`, `kind`; file rows use `path`, `kind`, `bytes`, `sha256`; link rows use `path`, `kind`, `target`, `canonicalTarget`; package rows use `path`, `name`, `version`, `manifestSha256`; the top-level object uses `entries`, `packages`. Each `entries` row records every directory, regular file, and symlink. File rows include byte count and SHA-256. Link rows retain the literal link target and its canonical target relative to the `node_modules` root; links must resolve inside that root. `packages` records package-root manifests whose declared name matches their physical package path, together with the relative directory and manifest SHA-256. Nested `package.json` files that are not package roots remain covered as ordinary file entries. The test streams regular files while hashing and checks directory listings before and after traversal.

In addition to matching the inventory digest, the helper checks the selected versions of Aeolia, the four Hesperia packages, Express, the pinned Express declaration packages, and TypeScript 7.0.2. The compiler package declares TypeScript 7.0.2 and the owner runs its `node_modules/typescript/bin/tsc` for both consumer projects. The helper inspects the physical root aliases for runtime dependencies, direct declaration dependencies, and TypeScript. That filesystem check does not establish how Bun or Node resolved an import. The separate producer and Node consumer processes run from scratch under the supplied root; their actual resolution paths must be asserted by the consumer owner. The test does not interpret `bun.lock` edges or establish a full semantic dependency graph. That review remains an external admission requirement.

The consumer manifest must retain the existing name, `private`, and module type, the six runtime dependencies, the two direct declaration dependencies, and the 17 exact overrides. Hesperia dependency and override values use the absolute archive paths written by the current test owner. The Aeolia override uses the canonical `file:` URL derived from the P2 archive path.

## Evidence and limits

Before removing scratch, the test records the descriptor and its accepted SHA-256 in the admission receipt, consumer and source package manifests, raw lock, release-candidate manifest and archive receipt, P2 identity, tool and configuration identities, and the actual installed-tree inventory. The installed Node test records its command, working directory, PID, timestamps, output, and observed exit status. It also copies the actual fixture application and completed build output into the evidence directory while they still exist under scratch.

Only a successful run with retained command and inventory evidence would show that this owner used the reviewed installed-tree bytes and selected archive bytes for that run. This source change has not been executed. Full passes use the inherited reader's whole-buffer archive reads; resource cost is UNMEASURED. Per-command stat comparisons and pre/post full passes are not atomic isolation, so the supplied consumer, candidate, P2 archive, tools, and configuration must remain externally immutable during the run. The descriptor identifies the archive candidate's source commit; the controlled launch must separately retain the exact test-runner checkout and profile identity, because the helper snapshots checkout paths and manifests but does not read Git identity. The helper does not prove the source-selection record's contents, source-to-archive provenance, or lockfile edge semantics. It does not generate a descriptor, install dependencies, use a workspace junction, or change target-profile availability. A prepared descriptor and this source code are not a completed runtime qualification. The package tests, type checks, and runtime cases remain unrun for this source change.

## Passive Host parser observation

The two existing Express owners now collect a passive parser observation from the real installed fixture process: the normal HTTP owner and the supplier-retirement owner. The collector runs after `createTargetedHost` has successfully created its server resource, inside the fixture's existing cleanup boundary. It does not add a test case or change the inherited HTTP, close, event, or retirement assertions. A Host creation failure keeps the original `fixtureFailure` and nonzero exit; it does not produce a synthetic success observation. Collector errors are recorded as observation errors so the original result and cleanup path remain intact.

### What the receipt observes and derives

The child receipt uses schema `hesperia-host-parser-passive-observation-v1`. Its `observed` fields report the same child PID, working directory, executable and runtime versions, platform, architecture, process configuration, `execArgv`, Host boundary, public Hosting and Express imports, package manifests, installed emitted Host file hashes, resolver configuration, and real `.node` records from `createRequire(import.meta.url).cache`. A cache enumeration with no `.node` entries means only that the observed cache was empty at that point; it does not establish that no native module loaded.

The `derived` fields follow the installed emitted Hosting path from the public entry through the targeted and native Host modules to `native-module-closure.js` and its `parseSync` path. The child carries source-relative reference pins only. It does not infer or read a source checkout. The parent resolves those pins under the admitted `sourcePackageRoot`, checks the selected source bytes, and joins them to the child's installed emitted-file observations. Until that parent comparison succeeds, `sourceVerification` remains `parent-source-root-required`.

Parser selection is derived from the actual Host issuer and its package search order. The nearest applicable `oxc-parser` package determines the entry; farther or unrelated copies can coexist. The selected package's manifest, version, main entry, and conditions must match the sealed installed inventory. The associated bindings loader is derived from the adjacent `src-js/bindings.js` source pin. For Bun and symlink-preserving Node, a distinct raw Hosting import alias must first converge on the same alias-relative emitted Host files and nearest OXC parser package main. That parser-main match does not prove that the alias issuer also resolves the same adjacent `bindings.js`, optional-package and local-native candidates, WASI candidate, or applicable resolver-config ancestry. The parent records an explicit alias-to-binding partial gap because those selections are not independently joined. It writes the partial receipt and then fails the owner expectation. A different path string alone is not a failure. This does not require one global parser copy or a loader-hook event token. The recorded condition inputs are not represented as a complete runtime active-condition set.

The native-use claim combines that selected loader branch with a same-child cache record and file identity. The validator checks the native path, package manifest, file hash, parser and binding versions, version-check branch, platform inputs, local candidates, and scoped WASI cache records. A native load followed by a version mismatch can still lead to a WASI fallback, so finding a native cache row alone is insufficient. A WASI cache record in the retained package/local scope makes fallback possible or leaves selection unproved; it is not treated as proof that WASI won. Full native selection requires the matching selected native record and branch premises with fallback excluded.

### Resolver and loader inputs

The receipt inventories `package.json`, `tsconfig.json`, `jsconfig.json`, and `bunfig.toml` along the fixture, Hosting, parser-issuer, and bindings-loader ancestor paths through the filesystem root. It records present and absent files, byte counts, hashes, relevant fields, parse status, and any resolvable `extends` chain. The parent verifies that census, its anchors, and the effective inputs against the admitted install and actual command.

The effect depends on the executor. Node 22.23.2 does not read `tsconfig.json` or apply its `paths` mapping; Bun documents path remapping from `tsconfig.json` and `jsconfig.json` ([Node TypeScript support](https://nodejs.org/download/release/v22.23.2/docs/api/typescript.html), [Bun module resolution](https://bun.com/docs/runtime/module-resolution#path-re-mapping)). Package manifests still matter to package resolution. A present TypeScript config is not, by itself, evidence of a runtime incompatibility. For Bun, the receipt ties any explicit `--config` selection to the child arguments and selected file bytes/effect; the admitted validator expects the descriptor-pinned neutral config.

Privacy is limited by field. `NAPI_RS_NATIVE_LIBRARY_PATH`, `NODE_OPTIONS`, `NODE_PATH`, and `BUN_OPTIONS` are recorded only as absent or present. The three named nonsecret NAPI inputs—`NAPI_RS_FORCE_WASI`, `NAPI_RS_WASI_FLAVOR`, and `NAPI_RS_ENFORCE_VERSION_CHECK`—retain their exact value or null. The receipt also records `process.versions.webcontainer` as absent or present. An override that can alter loader or fallback selection leaves the affected graph or native-use claim incomplete; it does not by itself establish a product incompatibility.

### Admission and retained evidence

The parent adds validation only after the existing normal HTTP and supplier-retirement assertions. For admitted Node baseline and Bun rows, and N22-DRIFT only when its exact receipt is selected, it checks the child identity against the executor pin and command journal; binds the journal's arguments, working directory, PID, stdout, and stderr to the actual fixture run; verifies source pins, installed imports and files against the descriptor inventory; and validates parser, bindings-loader, cache, branch, and resolver evidence. The evidence file is `<evidencePrefix>-host-parser-observation.json`. The final admitted ledger re-reads and hashes that receipt and its matched command journal before scratch cleanup.

If an admitted observation is incomplete or ambiguous, the parent retains a `partial` receipt with concrete `gaps` before the owner expectation fails. When admission is absent, the local Node baseline remains `unadmitted-local-smoke`: it is diagnostic only and makes no sealed-graph or native-runtime claim. Acquiring a newer Node binary does not select the N22-DRIFT receipt or change the captured Node 22.23.2 policy; that row is admitted only under its exact selected receipt.

The fixture and parent validator are source changes, not runtime results. No admitted parser selection, native cache match, resolver branch, or complete Host parse proof has been executed. Tests, type checks, builds, formatter, lint, and runtime qualification for this source cut remain UNRUN.

## N22-DRIFT execution receipt

The Express admitted-consumer profile keeps its pinned Node 22.23.2 executable as the baseline. The optional `N22-DRIFT` case uses a separate receipt with the closed `hesperia-n22-drift-execution-v1` schema. The receipt binds to the exact admitted-consumer descriptor SHA-256. That one link retains the existing source, profile, archive, P2, consumer, lock, tool, Bun configuration, and installed-tree checks.

The receipt names the fixed case and one executor with `kind: "node"`, a canonical absolute executable path, one exact numeric Node 22 version, and the executable SHA-256. The version uses the `22.<minor>.<patch>` form and must differ from 22.23.2.

Set `HESPERIA_EXPRESS_N22_DRIFT_RECEIPT` to the canonical receipt path. Set `HESPERIA_EXPRESS_N22_DRIFT_RECEIPT_SHA256` to its separately reviewed SHA-256. The receipt's `descriptorSha256` must match the exact admitted descriptor digest. `HESPERIA_EXPRESS_NODE` still selects only the descriptor's pinned Node 22.23.2 baseline.

Only the Express admitted-consumer profile accepts this receipt. If both receipt variables are absent, the named case is reported as `UNSELECTED` and skipped. If one variable is missing, setup fails. An invalid receipt, changed receipt or binary, or child identity mismatch also fails. The case never falls back to the baseline.

The installed child must report its own `process.execPath` and `process.versions.node`. The test compares both values with the admitted receipt before the case passes. Admission retains the original receipt bytes as `n22-drift-execution-receipt.json` and rechecks the receipt and executable hashes before launch and during final verification. The evidence directory must remain disjoint from both paths.

The Node-target Bun cases use the admitted Bun executable. Admission checks the launcher's `Bun.version`; each fixture child reports its own `process.versions.bun` separately from its Node compatibility fields. These cases do not use the N22-DRIFT receipt. Each selected executor runs both the normal successful HTTP owner and the separate supplier-retirement owner. An expected abort does not establish successful serving. No alternate Node version or receipt instance is selected by this source change.

## Node framework profile

The Node framework cases use the closed `hesperia-node-framework-admitted-consumer-v1` descriptor. It has the same fields and source, archive, P2, tool, neutral configuration, containment, installed-tree and evidence checks as the Express descriptor. The exact schema selects the additional package set; it does not accept an arbitrary framework or dependency map.

The selected additional runtime dependencies and overrides are Fastify `5.12.4`, `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express` and `@nestjs/platform-fastify` at `12.0.3`, RxJS `7.8.2` and `reflect-metadata` `0.2.2`. Express remains `5.2.1`, Node remains `22.23.2`, and the inherited declaration, compiler and Aeolia archive pins are unchanged. This gives 13 runtime dependencies, two direct declaration dependencies and 24 exact overrides. No optional validation, transformation, static-view or other framework packages are selected by this profile.

Use this descriptor for the complete Node framework owner. The original `hesperia-express-admitted-consumer-v1` remains a closed Express-only profile with its existing manifest and admission rules. It does not grant the new Fastify or Nest cases; those cases reject an Express-only descriptor before launching their native consumer. There is no fallback installation or silent skipped qualification.

The new cases copy the three ordinary `fastify-native-runtime.mjs`, `nest-express-native-runtime.mjs` and `nest-fastify-native-runtime.mjs` fixtures into the owned scratch workspace for strict `checkJs` checking against the actual installed packages before launching them under the admitted Node executable. The original Express declaration fixture remains unchanged. Express-only admission checks its original two type inputs; Node framework admission also checks the three native fixtures. Compiler strictness and existing deadlines are unchanged.

Bun producer and Node consumer resolution witnesses include the three new Hosting subpaths and all seven additional framework/required-peer imports. The witnesses still require canonical entries under the admitted module root and the exact importer working directory. The complete pre/post installed-tree inventory remains independent from those process resolution observations.

Each fixture loads the real completed Node/fetch capture with the public Hosting reader and loader, then drives the actual framework listener. Nest fixtures register the real value provider before application creation and attach the exact app/platform/server before initialization. Their supplier-retirement controls use real HTTP requests to the captured application's existing configured data-binding loopback protocol; a direct `Host.handle` call cannot substitute for native adapter proof.

Nest's direct `app.close()` retains its native provider-hook error policy. The Hosting integration's cached `close()` separately joins the original framework close and original Host-resource close so cleanup faults remain observable. Keep the full framework close promise outside native transport drain and outside its own pre-close hooks. Preserve original failed cleanup and pending producer work; do not report a socket close as Runtime retirement.

## H3 profiles

The Node and Bun H3 cases use separate closed descriptor schemas. Both require
`HESPERIA_RELEASE_CANDIDATE_DIR` to match the release candidate in the
descriptor. Each descriptor variable names an absolute reviewed descriptor, and
its paired SHA variable must match the descriptor's full SHA-256.

| Profile | Descriptor                              | Descriptor environment pair                                                          | Selected runtime and types                                                                                      |
| ------- | --------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Node H3 | `hesperia-h3-node-admitted-consumer-v1` | `HESPERIA_H3_NODE_ADMITTED_CONSUMER` and `HESPERIA_H3_NODE_ADMITTED_CONSUMER_SHA256` | H3 `2.0.8`, srvx `1.0.6`, Node `22.23.2`, TypeScript `7.0.2`, and `@types/node` `22.20.2`                       |
| Bun H3  | `hesperia-h3-bun-admitted-consumer-v1`  | `HESPERIA_H3_BUN_ADMITTED_CONSUMER` and `HESPERIA_H3_BUN_ADMITTED_CONSUMER_SHA256`   | H3 `2.0.8`, Bun `1.4.4`, Node `22.23.2` for descriptor validation, TypeScript `7.0.2`, and `@types/bun` `1.4.2` |

The Node case keeps the existing `HESPERIA_EXPRESS_NODE` executable selection
and checks the direct srvx Node provider association. It consumes
`@hesperia/hosting/h3/node` through `createH3NodeHostServer`. The Bun case uses the
Hosting-owned Bun listener with the H3 app's actual `app.fetch` method and
consumes `@hesperia/hosting/h3/bun` through
`createH3BunNativeMiddleware`. Both cases use the existing installed HTTP test
owner and retain their admission, manifest, lock, installed-tree, command, and
runtime evidence. The Node and Bun descriptors do not fall back to another
profile or install dependencies.

## Elysia RC.1 profile

The Elysia case uses the closed `hesperia-elysia-admitted-consumer-v1` descriptor.
It inherits the source, archive, P2, neutral Bun configuration, containment,
evidence, and pre/post installed-tree checks.

The selected profile adds Elysia `2.0.0-rc.1`, `@elysia/eden` `2.0.0-rc.1`,
`typebox` `1.3.0`, `exact-mirror` `1.2.6`, and `openapi-types` `12.1.3` to the
base Express consumer. It has 11 runtime dependencies, three direct declaration
dependencies, and 24 exact overrides. Root/WS02 must bind the actual archive and
resolver closure before installed qualification.

The declaration profile retains `@types/bun` `1.4.2` and `bun-types` `1.4.2`
from the source foundation. It also keeps the existing Node/Express declaration
pins and TypeScript dependency. These packages provide declarations; the native
runtime remains Bun `1.4.4`. The Node framework version map, descriptor, and
Node-only type configuration remain unchanged. Each admitted profile runs its
selected native cases. The Elysia case rejects an Express-only or Node-framework
descriptor, and Node-framework cases keep their original schema gate. Normal
temporary-install mode includes both finite framework sets.

The owning case is `installed Elysia preserves native mapping, progressive
delivery and producer retirement` in `hosting-installed-http.test.ts`. It uses
the ordinary `hosting-elysia-build.ts` producer and `elysia-native-runtime.mjs`
child fixture. The separate generated `tsconfig.elysia-consumer.json` inherits
the strict/checkJs options, changes its type context to `["node", "bun"]`, and
checks only the Elysia inputs. Existing Node fixtures and strictness are
preserved. The saved Bun ESM witness records the actual Hosting internal and
adapter imports plus the selected Elysia, Eden, and peer package paths.

The complete build copies the existing `applications/hosting-node` app and
applies only the Bun/Elysia configuration overlay. The progressive build copies
the same app, then overlays the byte-identical authored `+route.ts` and
`api-base.ts` from the existing `progressive-application-routing` fixture. That
route requires streaming; `/app/` does not enter its `/pending/route-data` API
gate. The producer checks the actual descriptor, canonical Bun module ABI, and
selected delivery plan before it calls `writeBuild`.

The native child uses stock Elysia `listen()` and `stop()`, the real captured
resource, and a JSON POST inside the Hesperia mount. The Host miss therefore
precedes Elysia body parsing. The child records the original request and final
response identities, frontend output, and separate application-initiated and
Hosting-initiated close paths. Both close paths remain pending while the
captured server-data-binding supplier HTTP request is held. They join its
returned notification. Post-native `onStop` and a refused new HTTP connection
show that the listener stopped; a cleared `app.server` property alone does not.

The progressive response must contain parsed shell-frame JSON with the matching
sequence and response commit from the actual body. Plan metadata alone is not
enough. The cancellation case aborts a real native request while its captured
data-binding supplier is held. Close must remain pending until release and
record the actual outcome and errors. This case covers cancellation before
response publication for a progressive request; it does not claim delayed
cancellation after the first stream chunk.

The isolated adapter imports Elysia's public `borrow` helper for framework
response mapping. Its optional Elysia peer is a separate Root/WS02 manifest
adoption; the source edit in this pick adds the export only. Package resolution,
build/type checks, native response mapping, cancellation, and physical
retirement still need qualification. Fixture source and version metadata do not
qualify the profile.
