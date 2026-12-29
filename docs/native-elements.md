# Native elements

Reader: a junior engineer who knows TypeScript, JSX, and browser event handlers.

Hesperia creates native browser objects from JSX, so you can call their methods
directly and use bindings when another part of the rendered tree supplies the object.

```tsx
import * as client from "hesperia/client";

export default function Search() {
  const input = <input type="search" />;

  client.effect(() => {
    input.focus();
  });

  return <form>{input}</form>;
}
```

Here `input` has the type `HTMLInputElement`. The effect runs after the rendered
tree is installed. Hesperia's checker preserves the native type, including when
you ask the editor for method completion.

A binding gives you a callable reference to an attached element:

```tsx
import { bind, effect } from "hesperia/client";

export default function Search() {
  const input = bind<HTMLInputElement>();

  effect(() => {
    input().focus();
  });

  return <input type="search" bind={input} />;
}
```

You can import client operations individually, as in this example, or through
the `client` namespace used above. Both forms belong to the component that calls
them and require Hesperia compilation. Import aliases work too.

Each binding has one target. Read it in an effect or an event handler; reading
it while a component body executes is a fault. A required binding must have a
value by the end of the first effect pass. Removing its target while the creating
component remains mounted also faults. The checker rejects incompatible targets,
such as attaching an `HTMLTextAreaElement` binding to an `input`.

Event attributes use the `on:` prefix. Known events receive their native event
type: a `keydown` handler receives `KeyboardEvent`, for example. An ordinary
function handler also receives the element as `this`:

```tsx
export default function FocusButton() {
  return (
    <button
      on:click={function () {
        this.focus();
      }}
    >
      Focus
    </button>
  );
}
```

Hesperia removes these listeners when their component is destroyed. Exceptions
from a handler follow rendering error handling. Custom event names receive the
base `Event` type.

Pass a handler and static options as a readonly pair when you need `capture`,
`once`, or `passive`. The same options can be composed with helpers from
`hesperia/events`:

```tsx
import { capture, once } from "hesperia/events";

export default function FocusOnce() {
  return (
    <button
      on:click={capture(
        once(function (event) {
          this.focus();
          event.clientX;
        }),
      )}
    >
      Focus once
    </button>
  );
}
```

`capture`, `once`, and `passive` each set their option to `true` and preserve the
handler and other options. `preventDefault()` and `stopPropagation()` remain
handler calls; they are not registration options. For example, a submit handler
can still call `event.preventDefault()` before reading a form.

The compiler checks option names and values before rendering. Option values must
be static booleans, and an options object cannot be spread or mutated. Constant
string keys are accepted when the compiler can resolve them. Destructuring with
a computed binding key remains outside this compiler profile and receives its
existing `HES-PATTERN` diagnostic.

The helpers are also available from the `events` export of `hesperia/client`,
including `client.events` when importing that module as a namespace. They return
a fresh handler/options pair. Sharing a `once` pair between elements gives each
element its own native listener and independent once behavior.

Suspending a cached page suppresses callback delivery while preserving its nodes
and listener registrations. A native `once` listener remains consumed after it
fires; restoring the page resumes the remaining listeners. Component destruction
removes them. For options computed at runtime, use the element's native
`addEventListener` with component cleanup.

An application that owns the whole document can pass a `Document` to `mount`.
Its shell belongs in the project's root `app.tsx`, where Hesperia permits
document-level JSX. The example below shows manual mounting. A generated
application installs the root `app.tsx` shell and its filesystem routes during
startup, so its generated entry does not also call `mount`.

```tsx
import { mount } from "hesperia";

export default function AppShell() {
  return (
    <html>
      <head>
        <title>Application</title>
      </head>
      <body>
        <main>Ready</main>
      </body>
    </html>
  );
}

mount(document, AppShell, {});
```

The component must produce exactly one native HTML `html` element. Hesperia
builds and validates the candidate tree before replacing the current document
element. A failure during that preparation leaves the existing shell in place;
effects run after installation and can still raise faults then. Disposing the returned
application removes the installed shell and revokes its component lifetimes.
Document mounts use the same binding, effect, async-boundary, and application
data rules as element mounts.

Native handles can be passed to browser constructors. For example, `FormData`
reads the form's current controls when the user submits it:

```tsx
import * as client from "hesperia/client";

export default function ProfileForm() {
  const submitted = client.state("");
  const form = (
    <form
      on:submit={(event) => {
        event.preventDefault();
        const data = new FormData(form);
        submitted.set(String(data.get("name")));
      }}
    >
      <input name="name" />
      <button type="submit">Read name</button>
      <output>{submitted()}</output>
    </form>
  );
  return form;
}
```

The input retains its native value while the output updates. The constructor
runs each time the handler executes. A constructor in the component body runs
during that lifetime's setup instead. Creating a browser resource does not give
it automatic Hesperia cleanup: register cleanup when needed, such as aborting
an `AbortController` used for native event listeners.

The compiler and checker track whether literal JSX creates HTML, SVG, or MathML
objects. For example, a `circle` inside `svg` has type `SVGCircleElement`, while
an `input` inside SVG's `foreignObject` has type `HTMLInputElement`. SVG values
such as `r={3}` and `viewBox="0 0 10 10"` are supplied as attribute values; the
browser exposes the corresponding native objects when you read the element.
CSS in a `style` attribute is a string.

`className` writes the `class` attribute, including on SVG elements. On HTML
`label` and `output` elements, `htmlFor` writes `for`. `aria-*` attributes retain string values:
`aria-expanded={false}` produces `aria-expanded="false"`, and `true` produces
`"true"`. A `null` or `undefined` ARIA value removes the attribute. HTML boolean
attributes such as `disabled` retain their presence-or-absence behavior.

`textContent` writes the native property. Hesperia applies an element's props
before appending its authored children, so an initial `textContent="prefix"`
followed by a child containing `"child"` produces `"prefixchild"`. A later
reactive `textContent` write replaces the current children. Removing those DOM
nodes does not by itself destroy their component lifetimes or recreate their
rendered ranges. Required and optional bindings retain their detachment rules.
Use the component's normal lifetime to release its resources.

A `<template>` creates a native `HTMLTemplateElement`. Hesperia creates literal
children in the template's actual content document, including nested templates
and content created when an async component resumes. Reactive updates keep the
existing template nodes.

An HTML template can contain a sequence of literal `<tr>` rows separated by
whitespace. The rows belong directly to that template's `content` fragment.
For a nested template, read the inner template's `content` to access its
rows. Mixing those direct rows with other elements is unsupported.

Appending an authored node that already exists to `template.content` uses native
DOM adoption. The browser moves that same node, and Hesperia keeps its event
handlers and component lifetime. Native `cloneNode(true)` and
`document.importNode()` copy the DOM structure, but they do not copy Hesperia event
handlers, bindings, or component lifetimes. A
`script[type="application/json"]` inside template content remains JSON data.
Hesperia does not synthesize script activation; native DOM operations determine
script behavior.

Bindings in template content use the same lifecycle as bindings elsewhere.
Required bindings must stay attached while their template is under the rendered
root. Moving a bound node elsewhere inside that root keeps the binding. Removing
the node or its containing template follows the normal detachment behavior.
Optional bindings publish absence and report the existing removal fault.

Server rendering has a representation limit for nonempty `template.textContent`.
The native property creates ordinary child nodes on the template element, while
HTML parsing places template children in `template.content`. Hesperia rejects
this exact nonempty server-render case. Empty and null template content remain
supported. This is a serialization limit, not a security exclusion. Browser
operations retain native behavior.

HTML `src` attributes accept a native `Blob` as well as a URL string on any HTML
element except `script`; executable elements remain string-only. A video `poster`
accepts the same values. For responsive images, `srcset`
accepts either the browser's usual string or pairs such as
`[[smallImage, "480w"], [largeImage, "960w"]]`; each source can be a Blob or a URL
string, and each descriptor uses native `w` or `x` notation. Hesperia creates an
object URL for each Blob source and updates the existing element when a reactive
value changes. It revokes an old object URL after replacement and releases the
current one when the element is destroyed. A page kept in the route cache retains
its object URLs until restoration or final destruction. Author-supplied URL
strings remain untouched and are never revoked by Hesperia. These attributes do
not change executable-markup restrictions. `File` values are accepted as Blob
subtypes, including files from another same-origin Document. Hesperia creates
each object URL through the target element's Document. If that Document has no
URL API, the render reports a `blob-url` fault instead of stringifying the File
or Blob. Authored `iframe`, `embed`, and `object` elements are rejected with
guidance to use the official `Embed` component from `hesperia/embed`; direct
calls to the native element runtime are guarded the same way. Independently
created browser DOM is outside this JSX policy.

See the [Embed guide](embed.md) for sandbox permissions, iframe events, Blob
sources, and sizing behavior.

HTML `title`, `style`, `textarea`, and inert
`<script type="application/json">` elements accept scalar text and reactive scalar
expressions. Their text uses the parent element for response resumption, so
rendering markers do not become part of the text. HTML `title` and `style` belong
in the document head. An SVG `title` remains an SVG element and follows the
ordinary foreign-content path.

Textarea children provide its native default text. Editing the control changes
its live value. A later default-text update follows the browser's dirty-value
behavior and does not replace a user's live edit. This does not make a separate
JSX `value` property serializable as an ordinary textarea attribute. Server
materialization of distinct default and live values remains a current gap.

Rows authored directly inside a table render inside a `tbody`. Adjacent rows
share that group even when a component, conditional, or keyed list supplies them.
A component boundary does not create a separate `tbody`. Direct `col` output uses
the corresponding `colgroup` placement, and explicit row or column groups keep
their authored positions. Empty output can later produce rows or columns in the
same logical position. Keyed updates retain compatible component instances and
their native nodes while the table placement changes.

Server rendering uses the same table placement before serializing HTML. Response
resumption claims the existing groups, rows, and range markers. It preserves
native node identity and edits made before the generated entry runs; it does not
reconstruct the visible table by rerunning its component body. A logical child
range can span multiple physical groups, so removal and boundary replacement
cover every segment of that range.

A table child still has to fit its native table context. The compiler diagnoses
known invalid literal output. When a component or another opaque value supplies
invalid output, rendering faults before publishing the new table placement.
Use ordinary elements outside the table for content that the HTML parser would
move out of that context.

Paragraphs with text and phrasing children preserve their native tree, including
`<strong>`, `<br />`, and `<img />`. Invalid block content inside a paragraph
remains a diagnostic.

Literal JSX whitespace follows the normal JSX normalization rules. To preserve
exact whitespace, use a scalar string expression, such as
`<textarea>{"\nfirst"}</textarea>`.

Server output must survive HTML parsing with the same text, namespaces, and
addressable nodes. Raw script and style text cannot use HTML character references
to escape an embedded closing tag without changing the text. Hesperia reports
output that cannot make that round trip; it does not silently rewrite the
authored JSON, CSS, or script. Native DOM methods remain available through native
element handles.

The table placement and structural-region resumption implementation still needs
integrated compiler, runtime, and browser qualification, including nested template
adoption and allocation after claim. These source contracts do not establish
that qualification.

Current integration gaps include nonempty `template.textContent` serialization,
script data blocks with types other than static `application/json`, executable
JSX script behavior, and separate server-rendered control state. Dynamic MathML
`annotation-xml` encodings also remain unsupported when a child's namespace
depends on that encoding. These are framework gaps, not additional security
exclusions. Compiler diagnostics appear in `hesperia check` and the editor with
authored source locations, including unsaved changes.
