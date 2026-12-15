# Vendored Saxe maintenance

Hesperia maintains a private copy of `@federicocarboni/saxe@0.8.0` for
standalone SVG imports.

## Provenance and license

The audited [npm package metadata](https://registry.npmjs.org/@federicocarboni%2Fsaxe/0.8.0)
identifies version `0.8.0`. Its published tarball is available at
[`saxe-0.8.0.tgz`](https://registry.npmjs.org/@federicocarboni/saxe/-/saxe-0.8.0.tgz)
with integrity `sha512-l3KPI+js9P3blZUxTxWOIDzMbsedfnRwYBzuKSG5RbsYRAJF0tOmbK9pmi4+s+7wGiv4BkjseyWYLLm3YRCThw==`
and SHA-256 `c03c8dc8ba504a6da0c479330d7fd6cce4dd706ea543169a60d0dca40fa7e0d8`.

All six TypeScript inputs embedded in the audited package's source map match the
files at upstream commit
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

## Local changes

`parser.ts` is specialized for DTD-prohibited operation and counts decoded
logical text runs after XML newline normalization. `namespace.ts` removes an
unused DTD QName hook while retaining namespace-aware name validation. Both
modified files carry Hesperia change notices. The other four TypeScript modules
retain the upstream baseline.

A checked SVG import accepts at most 10 MiB (10,485,760 bytes) of raw input.
The limit is inclusive and is enforced before decoding and parsing.

For checked SVG imports, the decoded-text ceiling is 10,000,000 UTF-16 code
units per logical text run, after entity decoding and XML newline normalization.
Adjacent ordinary text, references, and CDATA share a run across input chunks
and parser callbacks. An element boundary, comment, or processing instruction
ends the run. Attribute values are bounded separately.

The parser and its options are internal to tooling. When updating the vendor,
retain the license and notices and verify checked SVG import behavior through
its public owner. Historical coverage captures do not qualify a new source tree.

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
