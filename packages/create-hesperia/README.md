# create-hesperia

Create a Hesperia application with a document shell, a counter route, project
configuration, and development scripts. The default starter includes an Elysia
server and a typed Eden client. A frontend-only starter is also available.

## Create an application

Use Bun to run the creator from the prerelease `alpha` tag:

```sh
bunx create-hesperia@alpha my-app
cd my-app
bun run dev
```

The destination must be new or empty. Dependencies install automatically unless
you pass `--no-install`.

By default, omitting the destination or host in a usable terminal opens an
interactive form. Supplying both uses terminal-free output. Pass `--interactive`
to open the form explicitly, or `--no-interactive` to require terminal-free
execution. Explicit interactive mode requires usable stdin and stdout terminals.
Without a terminal, a destination is required and an omitted host defaults to
Elysia. `--no-interactive` also uses that host default. The two interaction flags
cannot be combined.

When interactive creation returns a created result, Creator closes the form and
prints the package name and destination. Cleanup observations are reported
separately and cause a nonzero exit code.

`--development-runtime` selects the generated application's development runtime.
It defaults to `bun`, which the bundled browser/static starters support. The
`deployment` value is recognized, but Creator rejects it before opening the
interactive form or writing files because these starters do not have a compatible
production target. The setting is separate from the runtime that launches Creator
and from the application's production target.

Choose the frontend-only starter explicitly and install its dependencies later:

```sh
bunx create-hesperia@alpha my-frontend --host none --no-install
cd my-frontend
bun install
bun run dev
```

`--host elysia` explicitly selects the default integration. Both starters include
`bun run check`, `bun run build`, and `bun run preview`. In the Elysia starter,
`preview` builds the browser application before starting the server, and
`bun run start` serves the latest completed build. Frontend-only `preview` serves
an existing build, so run `bun run build` first.

## Read a result as JSON

Use `--json` to write one final JSON object to stdout:

```sh
bunx create-hesperia@alpha my-app --host elysia --no-install --json
```

JSON mode requires a destination, uses the Elysia host when none is supplied,
and never opens the interactive form. `--json` and `--interactive` cannot be
combined. Progress, human diagnostics, and both installer output channels go to
stderr. Standalone `--help`, `-h`, and `--version` retain their ordinary text output.

The result has these fields. Unknown optional values are omitted.

| Field                        | Meaning                                                                                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`              | `1`.                                                                                                                                                        |
| `status`                     | `"created"`, `"failed"`, or `"cancelled"`.                                                                                                                  |
| `projectRoot`, `packageName` | The resolved destination and package name, when known.                                                                                                      |
| `installation`               | `"installed"` or `"skipped"`, only when confirmed.                                                                                                          |
| `message`                    | An optional human-readable failure explanation.                                                                                                             |
| `cleanup`                    | The actual generated-file cleanup report, when available: `status` (`"not-needed"`, `"complete"`, or `"retained"`), `retainedPaths`, and optional `reason`. |
| `retirement`                 | `"not-started"`, `"complete"`, or `"incomplete"` for the owned operation resources.                                                                         |

File cleanup and resource retirement are separate. For example, project files
can be retained after an installer failure even when all operation resources
have retired. `"created"` requires confirmed retirement. An `"incomplete"`
retirement is the final snapshot for that invocation; later retirement does not
produce another stdout object. Detailed resource diagnostics remain on stderr.
If exit observation fails after installation starts, the creator requests a
bounded stop and retains the completed project. An exit status can prevent a
second stop request, but cannot confirm retirement on its own.

Creation exits with code 0, failure with code 1, and cancellation with code 130
(143 for SIGTERM). The result does not include raw causes, stacks, process IDs,
Promises, or internal operation handles.

## Edit the generated project

| File                   | Purpose                                                       |
| ---------------------- | ------------------------------------------------------------- |
| `app.tsx`              | The application's document shell and global CSS import.       |
| `src/routes/+page.tsx` | The initial counter page.                                     |
| `hesperia.config.ts`   | Build settings, development runtime, mount path, and plugins. |
| `app.config.ts`        | Application startup settings, including the page cache.       |
| `src/server.ts`        | Elysia routes, when the host integration is selected.         |

The generated project pins matching Hesperia package versions. See the
[application authoring guide](https://github.com/hesperia-js/hesperia/blob/main/docs/getting-started.md),
[project configuration guide](https://github.com/hesperia-js/hesperia/blob/main/packages/tooling/docs/project-configuration.md),
and [Elysia guide](https://github.com/hesperia-js/hesperia/blob/main/packages/elysia/docs/elysia.md)
for routes, configuration, and typed server calls.

## License

See the [license notice](https://github.com/hesperia-js/hesperia/blob/main/LICENSE),
[MPL-2.0 text](https://github.com/hesperia-js/hesperia/blob/main/COPYING), and
[commercial terms](https://github.com/hesperia-js/hesperia/blob/main/LICENSE-COMMERCIAL.md).
