# Vendored Saxe maintenance

Hesperia privately maintains the source for `@federicocarboni/saxe@0.8.0` to
parse standalone SVG imports. Its private parser supports only DTD-prohibited
operation. The original six-module upstream baseline remains identifiable in
Git and through the provenance below. The local specialization removes
successful DTD processing while retaining the entry point and shared parser
behavior described below.

## Provenance and license

The audited [npm package metadata](https://registry.npmjs.org/@federicocarboni%2Fsaxe/0.8.0)
identifies version `0.8.0`. Its published tarball is available at
[`saxe-0.8.0.tgz`](https://registry.npmjs.org/@federicocarboni/saxe/-/saxe-0.8.0.tgz)
with integrity `sha512-l3KPI+js9P3blZUxTxWOIDzMbsedfnRwYBzuKSG5RbsYRAJF0tOmbK9pmi4+s+7wGiv4BkjseyWYLLm3YRCThw==`
and SHA-256 `c03c8dc8ba504a6da0c479330d7fd6cce4dd706ea543169a60d0dca40fa7e0d8`.

All six TypeScript inputs embedded in the audited package's source map were
qualified against the files at upstream commit
[`d48e96df761055d7d81eccb82353c744eca82c8c`](https://github.com/federicocarboni/saxe/commit/d48e96df761055d7d81eccb82353c744eca82c8c)
byte for byte. That commit records package version `0.8.0`; its tree is
`b45bb9f2671dcea1d1536b9a78d9f238b7c7273d`. The GitHub source archive for that
commit has SHA-256
`58622f54811609b99796828183e72bde986399432c45fe29550b4c881762d200`.

The published package's build metadata describes TypeScript compilation and
esbuild bundling with a source map. Hesperia did not independently rebuild that
bundle, so this provenance does not claim reproducible-build equivalence or
independent validation of source-map semantics.

Saxe is licensed under Apache-2.0 and identifies Federico Carboni as its author.
The complete upstream license is retained in the source tree and in the
shipped documentation at [vendor/saxe/LICENSE](vendor/saxe/LICENSE). The
upstream package and source archive contain no `NOTICE` file.

## Local changes and upstream status

Hesperia first specialized `parser.ts` in source commit
`180f4cbde1fab9318d4995bb4cbf112fd40e2a39` for the DTD-prohibited profile
already selected by the standalone SVG import owner. Source commit
`b3c19c6662a1d7651e22998a5d9e73c7fef30ff0` removes residual DTD dependencies
from the parser and namespace module. At the D1/D2 source checkpoint, their
SHA-256 values were:

| Module         | SHA-256                                                            |
| -------------- | ------------------------------------------------------------------ |
| `parser.ts`    | `83b2689d73c25ab62afde284d08c43ea460a89abf0ad927edcdf63e637ea08ab` |
| `namespace.ts` | `9eec0977ac78251239f1cea825c093dd499acc735ab9fa773988d3cbcbc0a941` |

The unmodified parser is preserved at the preceding test checkpoint,
`539556127523b70115b3be10108aad8f3909db50`, with source SHA-256
`4f29f38268beb8792bd18678b5faf5505e8f29b24eb7211606872d1e17275e55`.

The private `dtd` option accepts only `"prohibit"` or omission. Other runtime
values throw `TypeError`, including calls that bypass its TypeScript type.
This explicitly contracts the internal upstream option surface. Saxe
constructors and options are not exposed by Hesperia's public tooling exports.
The changes remove the successful DTD state machine, its private helpers and
unused constants, residual empty DTD maps, default and tokenized attribute
paths, obsolete flags and an uncalled QName hook. They preserve DOCTYPE
recognition and rejection, actual element and attribute QName validation,
the live NCName hook for PI targets and entity names, namespace resolution,
common errors, and the other parser options and shared parsing paths. Both
modified modules contain a prominent Hesperia change notice under Apache-2.0
section 4(b).

Entity-provider support remains intact, including receiver binding, standalone
suppression, nullish rejection, valid empty-string replacement values,
recursion and resource limits. The post-provider `EntityDecl.EXTERNAL = 1`
sentinel check remains to preserve the rejection of a nonconforming JavaScript
provider that returns numeric `1`.

The original test checkpoint adds one malformed-DOCTYPE case to the existing
public typed-import rejection table. It preserves the distinction between a
malformed token and a recognized prohibited declaration. A second checkpoint,
`086574443dac070e60de853bed9b41bd2d505050`, preserves the D1 parser and
namespace source with the D2 assertions before the residual cleanup. Those
assertions cover DOCTYPE after the root, PI/entity NCNames, attribute QNames
and the semantic attribute value of a mounted generated SVG projection.
The same assertions are retained after the corresponding source changes.

## Decoded-text accounting

For checked SVG imports, the accepted text ceiling is 10,000,000 UTF-16 code
units per logical text run, measured after entity decoding and XML newline
normalization. One run includes adjacent ordinary text, decoded references, and
CDATA in one element. Input chunk boundaries, parser callbacks, entity spelling,
and CDATA delimiters cannot split or reset it. Preserve whitespace. An element
boundary, comment, or processing instruction ends the run. Attribute values
remain separate.

## Remaining imported-resource limits

A checked SVG import accepts at most 10 MiB (10,485,760 bytes) of raw input.
The inclusive limit is enforced before decoding or parsing. On a fresh path,
the checked importer reads no more than one byte past the limit before
refusing the SVG. If the same path is already captured, its cached Blob size is
checked before parsing; an oversized Blob remains available to the image import
that captured it.

There is no combined structural cap. The separate decoded-text ceiling applies
to each logical text run after entity decoding and XML newline normalization.
The checked-SVG byte cap is not a process-wide memory or CPU bound: an image
import may capture the full Blob before a later checked import refuses it.

The DTD-only changes above are a local Hesperia profile specialization. A human
maintainer submits public issues and pull requests. For a parser fix, record its
contract, ordinary Git commit range, public regression evidence, and actual
upstream status here. Prepare fixes for contribution to the
[upstream Saxe repository](https://github.com/federicocarboni/saxe) as work
proceeds. When changing a vendored source file, add a prominent notice to that
file stating that Hesperia changed it, as required by Apache-2.0 section 4(b).

Saxe's original decoded-text counter undercounts predefined and numeric
references and normalized carriage returns relative to literal text. Hesperia's
local parser accounts for the decoded, normalized text runs described above.

Saxe and its parser options remain internal to tooling. Historical coverage captures do not qualify a new source tree.

## Upstream contributions

Hesperia can ship qualified vendored fixes while upstream review is pending.
Contribute fixes that apply to Saxe to its upstream repository with a
reproducible case and regression evidence. Requalify a local fix when upstream
feedback identifies a correctness or security defect.
[Saxe repository](https://github.com/federicocarboni/saxe)

Upstream status checked on December 11, 2026.

- The DTD-prohibited SVG profile and the removal of its unused namespace hook
  are specific to Hesperia. The audited baseline already includes the upstream
  fix for prohibiting DOCTYPE by default. The checked SVG import tests cover
  DOCTYPE and external entity refusal.
  [Upstream issue](https://github.com/federicocarboni/saxe/issues/29) ·
  [Import control](https://github.com/hesperia-js/hesperia/blob/610705a9368af3689f01602c5cd43fcf23087578/tests/tooling/builtin-assets.test.ts#L1036-L1071)
- The local decoded-text counter in `parser.ts` is a candidate for upstream
  contribution. Hesperia has no recorded upstream submission for the counter
  change. The checked SVG text-limit tests cover decoded references, line
  endings and text joined across CDATA.
  [Parser source](https://github.com/hesperia-js/hesperia/blob/610705a9368af3689f01602c5cd43fcf23087578/packages/tooling/src/vendor/saxe/parser.ts) ·
  [Text-limit controls](https://github.com/hesperia-js/hesperia/blob/610705a9368af3689f01602c5cd43fcf23087578/tests/tooling/builtin-assets.test.ts#L487-L643)
