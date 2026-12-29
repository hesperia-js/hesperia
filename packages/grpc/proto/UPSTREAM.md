# Protobuf source and generation

## ServiceAll fixture

`tests/native/fixtures/grpc/service-all.proto` is an unchanged Buf fixture. Its
source header retains Buf's copyright and Apache-2.0 notice. The source SHA-256
is `655d31f2f6c6844bec5dbee0c972c34fef9cc0a83f84c8e8bbeed110ce7beb6f`.

The checked-in generated file is
`tests/native/fixtures/grpc/service-all_pb.ts`. It is 2,663 bytes and has SHA-256
`3dba92ba55046d268e9c58d1a8261f392a195f6d958ac165829786ba86b873fe`. Its
header retains the same Buf copyright and Apache-2.0 notice. The raw
`protoc-gen-es` output is guarded at SHA-256
`88d7e722b98152e182699e43263d5e7cb75c8eeb52aa8f4ff33cd588e8af3c17` before
formatting.

The generated descriptor records its logical source as `extra/service-all.proto`.
The generator copies the checked-in source to that path in a fresh work directory
before it runs Buf. Buf writes the raw descriptor to `extra/service-all_pb.ts`.
The caller copies that output to the checked-in test fixture path. Stop if Buf
does not reproduce the pinned raw digest. Do not change the source mapping or
expected hash to make a run pass.

## Pinned generator profile

Despite its legacy filename, `scripts/generate-grpc-status.ts` now generates only
the ServiceAll test fixture. It does not read or generate the removed Google
Status schema.

The script pins Node 22.23.2, Buf 1.74.0, `protoc-gen-es` 2.16.0,
`@bufbuild/protobuf` 2.16.0, and `@bufbuild/protoplugin` 2.16.0. It also checks
TypeScript 5.4.5, VFS 1.6.5, `debug` 4.4.3, and `ms` 2.1.3. Use the Windows x64
Buf sidecar, not the JavaScript package wrapper. Pass absolute paths for Node,
the Buf sidecar, the plugin, the new work directory, and the new raw-output
directory. The script installs nothing and requires at least 1 GiB of free
memory before Buf starts.

The root manifest and lock pin oxfmt 0.67.0. The unchanged `.oxfmtrc.json` has
SHA-256 `72c32f0b342b5d63f270c840c0ed17aaaa3bc6869c798714a718bd037318ae31`.
The generator preserves raw output; format a separate copy with that repository
configuration.

Run the generator twice, sequentially, with distinct new work and output
directories. Keep both directories absent before each invocation. Use the pinned
Node, Buf sidecar, and plugin paths:

```powershell
& "C:/tools/node.exe" --experimental-strip-types scripts/generate-grpc-status.ts `
  --node "C:/tools/node.exe" `
  --buf "C:/tools/node_modules/@bufbuild/buf-win32-x64/bin/buf.exe" `
  --plugin "C:/tools/node_modules/@bufbuild/protoc-gen-es/bin/protoc-gen-es" `
  --work-dir "C:/tools/new-work-1" --out "C:/tools/raw-1"
```

Repeat with separate `new-work-2` and `raw-2` paths. Preserve the raw outputs.
Copy `extra/service-all_pb.ts` into a separate formatted-copy directory for each
run. Keep the relative path. Use the pinned oxfmt 0.67.0 package's `bin/oxfmt`
entry and pass the repository's unchanged `.oxfmtrc.json`. Add `--check` for the
check pass. An external read-only formatter installation can provide this entry
without installing or linking dependencies into the source checkout. Bind the
full package and native-binding identity. Direct Node invocation does not use
Bun or a Windows command shim.

Keep the pinned Node directory in `PATH` for formatter child processes. Keep
temporary files, home directories, and caches under the owned run root. The
pinned executables and tool packages stay read-only.

Compare both raw outputs and both formatted copies byte-for-byte. If a raw output
differs, stop before formatting or copying and compare the descriptor semantics
with the existing consumer. Do not repin an unexplained difference. After both
formatted passes agree, compare the canonical result with the checked-in fixture.
Record the actual tool identities, inputs, and output paths from the authorized
run.

## Retained license file

`packages/grpc/proto/LICENSE` remains unchanged from the official
`googleapis/googleapis` revision `ebd1d23ac613b177828dad42ad8dfb13ba498279`.
Its SHA-256 is
`c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4`. The
Google Status source and generated descriptor that accompanied this license have
been removed. The ServiceAll source and generated fixture retain their own Buf
Apache-2.0 notices.
