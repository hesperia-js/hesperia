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

The destination must be new or empty. In an interactive terminal, the creator asks
which host integration to use: Enter selects Elysia, and option 2 selects no host.
Without an interactive terminal, it defaults to Elysia. Dependencies install
automatically unless you pass `--no-install`.

Run `bunx create-hesperia@alpha --help` to see the available options, or use
`--version` to print the installed creator version. These options run on their
own and do not create an application.

Use `--json` for a noninteractive command that writes one final JSON object to
stdout. Progress, installer output, and diagnostics go to stderr. The result has
`schemaVersion: 1`, a `status` of `created`, `failed`, or `cancelled`, and a
`retirement` of `not-started`, `complete`, or `incomplete`. It includes
`projectRoot` and `packageName` when known, `installation` only when confirmed,
an optional failure `message`, and a `cleanup` report when one exists. Unknown
optional fields are omitted.

`cleanup` describes generated files. `retirement` is `not-started` when the
creator engine was not invoked, `complete` when its owned file work and direct
installer have finished, and `incomplete` when that could not be confirmed at
the time of the result. An incomplete result is not updated later. Retirement
does not report the lifetime of the caller's output streams or other processes.
If the creator loses track of the installer after it starts, it requests a
bounded stop, keeps the completed project and reports incomplete retirement.
The command keeps its existing exit codes.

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

## Edit the generated project

| File                   | Purpose                                                 |
| ---------------------- | ------------------------------------------------------- |
| `app.tsx`              | The application's document shell and global CSS import. |
| `src/routes/+page.tsx` | The initial counter page.                               |
| `hesperia.config.ts`   | Build settings, mount path, and plugins.                |
| `app.config.ts`        | Application startup settings, including the page cache. |
| `src/server.ts`        | Elysia routes, when the host integration is selected.   |

The generated project pins matching Hesperia package versions. See the
[application authoring guide](https://github.com/hesperia-js/hesperia/blob/main/docs/getting-started.md),
[project configuration guide](https://github.com/hesperia-js/hesperia/blob/main/packages/tooling/docs/project-configuration.md),
and [Elysia guide](https://github.com/hesperia-js/hesperia/blob/main/packages/elysia/docs/elysia.md)
for routes, configuration, and typed server calls.

## License

See the [license notice](https://github.com/hesperia-js/hesperia/blob/main/LICENSE),
[MPL-2.0 text](https://github.com/hesperia-js/hesperia/blob/main/COPYING), and
[commercial terms](https://github.com/hesperia-js/hesperia/blob/main/LICENSE-COMMERCIAL.md).
