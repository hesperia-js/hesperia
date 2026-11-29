# Standards evidence index

This index connects selected Hesperia contracts to their existing test owners and
upstream reference cases. It is a starting point, not a complete standards or
browser-support matrix. A test in this table is a source reference; it is not a
claim that the test passed on the current checkout.

The [test guide](../README.md) describes how to build and run the owners. Browser
fixtures compile Hesperia source before the browser exercises the emitted app.
Keep a direct browser control separate from the compiled-app assertion. Record
the tested revision, platform, browser version, and result with each run.

## Selected contracts

| Contract                                                                       | Hesperia test owner and assertion                                                                                                                                                                                                            | Upstream material and limits                                                                                                                                                                       | Evidence still needed                                                                                          |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A `once` listener is removed before nested dispatch.                           | The compiled event-pair case in [native.spec.ts](../browser/native.spec.ts) dispatches again from the handler and expects one call. The same case has a separate native browser control.                                                     | [Pinned WPT original and notice](../browser/fixtures/standards/wpt-dom-events/README.md). The runnable adaptation covers the recursive dispatch assertion, not all cases in the original.          | Bind the owner to the candidate under review and the applicable released-browser rows.                         |
| A passive listener cannot cancel an event by setting `returnValue` to `false`. | The same compiled event-pair case compares passive and ordinary handlers, including dispatch results and the resulting event state. The direct browser control is asserted separately.                                                       | [Pinned WPT original and notice](../browser/fixtures/standards/wpt-dom-events/README.md). Hesperia's pair options use boolean values; upstream getter and numeric-coercion cases are not included. | Bind the owner to the candidate under review and the applicable released-browser rows.                         |
| Native event options retain per-element lifetime and cleanup.                  | [native.spec.ts](../browser/native.spec.ts) covers once, capture, passive handling, disposal, and cached-route restoration. [native-event-options.test.ts](../runtime/native-event-options.test.ts) covers runtime lifetime and suspension.  | These are Hesperia tests. The WPT references above do not establish every lifetime assertion.                                                                                                      | Map remaining required lifetime assertions and released-browser results.                                       |
| Checked imported markup retains its native behavior and ownership.             | [imported-markup.spec.ts](../browser/imported-markup.spec.ts) exercises a compiled application. [builtin-assets.test.ts](../tooling/builtin-assets.test.ts) covers import modes, XML and namespace errors, and active-content rejection.     | These are product-specific assertions, not an unchanged WPT parser or sanitizer suite. No additional upstream adaptation is selected in this index.                                                | Reconcile the remaining security and import assertions and their applicable browser evidence.                  |
| Direct History calls and routing preserve their respective state.              | [navigation-state.browser.test.ts](../routing/navigation-state.browser.test.ts) exercises direct History URL arguments and fallback state across reload and traversal.                                                                       | These are Hesperia browser tests. No pre-startup History adaptation is selected here.                                                                                                              | Decide the supported pre-startup case and bind any selected assertion to the actual compiled application.      |
| Managed styles retain the expected cascade and lifecycle.                      | [css-runtime.spec.ts](../browser/css-runtime.spec.ts) checks composition order and style release in a compiled app. [imported-markup.spec.ts](../browser/imported-markup.spec.ts) covers imported markup.                                    | Computed style and managed-link assertions are not a claim about every `document.styleSheets` ordering case. No upstream CSSOM adaptation is selected here.                                        | Determine the required CSSOM assertions and collect applicable browser results.                                |
| Compiler transforms preserve selected JavaScript semantics.                    | [try-spread.test.ts](../compiler/try-spread.test.ts) compiles and executes cases for catch scope, abrupt completion, and spread. [template-literals.test.ts](../compiler/template-literals.test.ts) covers template evaluation and coercion. | These are Hesperia tests; they are not represented as Test262-derived cases.                                                                                                                       | Map other transform-sensitive contracts and select focused Test262 material where it adds a missing assertion. |
| A synchronous `for-of` closes its iterator on a `continue` to an outer loop.   | [loops.test.ts](../compiler/loops.test.ts) imports the compiled loop and observes one iterator, one step, one body visit, then one close.                                                                                                    | [Pinned Test262 original, license, and adaptation](../compiler/fixtures/standards/test262-for-of/README.md). The test covers the synchronous labeled-continue case.                                | Run the emitted-module case on the candidate under review.                                                     |

The event adaptations passed Chromium, Firefox, and WebKit on Ubuntu and Windows
in [the #101 run](https://github.com/hesperia-js/hesperia/actions/runs/45919376277).
That run tested its recorded pull-request preview, not every later revision. Its
Playwright engines are not a substitute for released desktop and mobile browsers.
The DOM Standard defines [listener invocation](https://dom.spec.whatwg.org/#concept-event-listener-inner-invoke)
and [`returnValue`](https://dom.spec.whatwg.org/#dom-event-returnvalue).

## Open coverage

The rows above do not enumerate every Hesperia contract. Source diagnostics,
emitted CSS, representative serialized DOM states, and browser structure,
style, and behavior each need their own mapped assertions where applicable.
Validation tool limits and any proposed repair need separate qualification.
No repair rule is selected by this index.

Release evidence still needs the recorded minimum and current stable versions
of Chrome on desktop and Android, Edge on desktop, Firefox on desktop and Android,
and Safari on macOS and iOS. Exact versions and infrastructure are not recorded
here. A skipped or unavailable row is missing evidence, not a pass; an emulated
device is not evidence from a released mobile browser.

When adding a selected upstream case, retain its immutable revision, original
path, required resources, specification, notice, and adaptation limits with the
case. Normal test runs must not fetch a moving upstream suite. Add the compiled
Hesperia owner and its distinct observable assertion to this index, then record
candidate-specific results without treating a browser-only control as product
evidence.
