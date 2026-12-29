import { attachHostBinding, type Binding } from "./binding.ts";
import {
  isDynamic,
  invokeDevelopmentOwnerFunction,
  prepareComponent,
  instantiateRuntimeComponent,
  type RuntimeComponent,
  type CallerProps,
} from "./components.ts";
import { Owner, RenderFault, reportFault, type RuntimeServices } from "./owner.ts";
import { Scheduler } from "./scheduler.ts";
import { runtimeChild } from "./dom.ts";
import { runtimeRegion, componentItem, type RegionValue, type StructureHost } from "./structure.ts";
import {
  installRootProjectPolicy,
  projectPolicyFor,
  type CompiledProjectPolicy,
} from "./project-policy.ts";
import {
  bootstrapDataBindingRoot,
  registerDataBindingRoot,
  type DataBindingBootstrap,
} from "../data/environment.ts";

/** @internal Host output retains opaque native handles without a DOM representation. */
export type HostRendered<Handle extends object> =
  | Handle
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly HostRendered<Handle>[];

/**
 * @internal Synchronous logical output operations beneath shared generated helpers.
 * Anchors and fragments retain insertion identity without introducing native layout.
 */
export interface RenderHost<Handle extends object, Native extends object> {
  readonly root: Handle;

  isHandle(value: unknown): value is Handle;

  createElement(tag: string): Handle;

  createText(value: string): Handle;

  createAnchor(label: string): Handle;

  createFragment(): Handle;

  setText(handle: Handle, value: string): void;

  setProperty(handle: Handle, name: string, value: unknown): void;

  listen(handle: Handle, name: string, dispatch: (payload: unknown) => void): () => void;

  parent(handle: Handle): Handle | undefined;

  nextSibling(handle: Handle): Handle | undefined;

  /** Validate session, parent and cycle constraints before changing logical/native placement. */
  insert(parent: Handle, handle: Handle, before?: Handle): void;

  /** Preserve every handle and owner; an insertion point inside this range is a no-op. */
  moveRange(parent: Handle, first: Handle, last: Handle, before?: Handle): void;

  /** Remove installation while retaining logical identity and native resources. */
  detachRange(first: Handle, last: Handle): void;

  /** Release only this handle's owned resources; shared Owner disposes descendants first. */
  destroy(handle: Handle): void;

  /** Reachability is measured after a complete logical mutation, including retained moves. */
  isInstalled(handle: Handle): boolean;

  native(handle: Handle): Native | undefined;

  /** Confirm synchronous installation and request paint without awaiting presentation. */
  finishInstall(): void;
}

/** @internal Failure notification closes the session state before resource cleanup begins. */
export interface RenderHostOptions {
  /** @internal Complete resolved policy from the generated host entry. */
  readonly projectPolicy?: CompiledProjectPolicy;
  /** Explicit scope installed on the genuine document-free root before mount. */
  readonly dataBinding?: DataBindingBootstrap;
  readonly onFailure: (error: unknown) => void;
}

/** @internal Generated helper dispatch retains opaque output and validates incoming host values. */
export interface RenderHostHelpers {
  text(owner: Owner<RuntimeServices>, read: () => unknown): object;

  child(owner: Owner<RuntimeServices>, read: () => unknown): object;

  element(
    owner: Owner<RuntimeServices>,
    tag: string,
    props?: Readonly<Record<string, unknown>>,
    children?: readonly unknown[],
  ): object;

  component<P>(
    owner: Owner<RuntimeServices>,
    definition: RuntimeComponent<P, unknown>,
    props: CallerProps<P>,
    slot?: string,
  ): object;

  region(owner: Owner<RuntimeServices>, slot: string, read: () => RegionValue<unknown>): object;
}

interface RenderHostRegistration {
  readonly root: Owner<RuntimeServices>;
  readonly helpers: RenderHostHelpers;
  readonly isOpen: () => boolean;
}

const renderHosts = new WeakMap<RuntimeServices, RenderHostRegistration>();

function assertBoundOwner(owner: Owner<RuntimeServices>, root: Owner<RuntimeServices>): void {
  owner.assertActive();

  let ancestor = owner;

  while (ancestor.parent) {
    if (ancestor.context !== root.context)
      throw new RenderFault("render-host-owner", "A host owner has a different runtime context");

    ancestor = ancestor.parent;
  }

  if (owner.context !== root.context || ancestor !== root)
    throw new RenderFault("render-host-owner", "A host can render only its registered owner tree");
}

/** @internal Resolve a live private host only for descendants of its exact registered root. */
export function renderHostFor(owner: Owner<RuntimeServices>): RenderHostHelpers {
  owner.assertActive();

  const registration = renderHosts.get(owner.context);

  if (owner.context.target !== "terminal-cli" || !registration || !registration.isOpen())
    throw new RenderFault("render-host-root", "This owner has no live private render host");

  assertBoundOwner(owner, registration.root);

  if (!owner.isDispatchEligible())
    throw new RenderFault(
      "render-host-owner",
      "A suspended host owner cannot dispatch generated work",
    );

  return registration.helpers;
}

/** @internal Low-level generated helpers bound to one shared lifetime tree. */
export interface BoundRenderHost<Handle extends object, Native extends object> {
  readonly owner: Owner<RuntimeServices>;
  readonly host: RenderHost<Handle, Native>;
  readonly open: boolean;

  text(owner: Owner<RuntimeServices>, read: () => unknown): Handle;

  child(owner: Owner<RuntimeServices>, read: () => unknown): Handle;

  region(owner: Owner<RuntimeServices>, slot: string, read: () => RegionValue<unknown>): Handle;

  component<P>(
    owner: Owner<RuntimeServices>,
    definition: RuntimeComponent<P, unknown>,
    props: CallerProps<P>,
    slot?: string,
  ): Handle;

  readOutput(value: unknown): HostRendered<Handle>;

  element(
    owner: Owner<RuntimeServices>,
    tag: string,
    props?: Readonly<Record<string, unknown>>,
    children?: readonly HostRendered<Handle>[],
  ): Handle;

  append(
    owner: Owner<RuntimeServices>,
    parent: Handle,
    output: HostRendered<Handle>,
    before?: Handle,
  ): void;

  park(owner: Owner<RuntimeServices>, first: Handle, last: Handle): void;

  resume(
    owner: Owner<RuntimeServices>,
    parent: Handle,
    first: Handle,
    last: Handle,
    before?: Handle,
  ): void;

  /** Publish logical membership after all native changes, before committing/effects. */
  finishInstall(): void;

  /** Close eligibility synchronously; native destroy ingress calls this before disposal. */
  closeGate(): void;

  /** Close eligibility immediately and join returned Owner cleanup Promises. */
  dispose(reason?: unknown): Promise<void>;

  /** Close eligibility, notify the session, dispose all owners, and throw the collected failure. */
  fail(error: unknown): never;
}

/** @internal Synchronous host-root lifetime; the session owns native acquisition and closure. */
export interface RenderHostRoot<
  Handle extends object,
  Native extends object,
> extends BoundRenderHost<Handle, Native> {
  mount<P>(definition: RuntimeComponent<P, unknown>, props: CallerProps<P>): void;

  settled(): Promise<void>;
}

class HostRuntimeServices implements RuntimeServices {
  readonly target = "terminal-cli";
  nextGeneration = 0;
  scheduler!: Scheduler;

  constructor(
    readonly onError: (error: unknown) => void,
    readonly warn: (message: string) => void,
  ) {}
}

/** @internal Create the ordinary Owner and Scheduler with a document-free private host context. */
export function createRenderHostRoot<Handle extends object, Native extends object>(
  host: RenderHost<Handle, Native>,
  options: RenderHostOptions & { readonly warn?: (message: string) => void },
): RenderHostRoot<Handle, Native> {
  let onError = options.onFailure;
  const context = new HostRuntimeServices(
    (error) => onError(error),
    options.warn ?? (() => undefined),
  );
  const owner = new Owner<RuntimeServices>(context, null, "root");
  let projectPolicy: CompiledProjectPolicy | undefined;
  let runtime: BoundRenderHost<Handle, Native>;

  try {
    context.scheduler = new Scheduler(owner);

    registerDataBindingRoot(owner, "createRenderHostRoot options.dataBinding");

    const suppliedProjectPolicy = options.projectPolicy;

    if (suppliedProjectPolicy !== undefined)
      installRootProjectPolicy(owner, undefined, suppliedProjectPolicy);

    projectPolicy = suppliedProjectPolicy === undefined ? undefined : projectPolicyFor(owner);

    runtime = bindRenderHost(owner, host, options);
  } catch (cause) {
    const errors = owner.disposeWithErrors(cause);

    if (errors.length)
      throw new AggregateError([cause, ...errors], "Host root setup and cleanup failed", { cause });

    throw cause;
  }

  onError = (error) => {
    if (runtime.open) runtime.fail(error);

    options.onFailure(error);
  };

  return {
    ...runtime,
    get open() {
      return runtime.open;
    },
    mount(definition, props) {
      owner.assertActive();

      if (owner.state !== "building" || !owner.executingBody)
        throw new RenderFault("render-host-root", "A host root can mount only once");

      try {
        context.scheduler.reconcile(() => {
          installRootProjectPolicy(owner, definition, projectPolicy);

          bootstrapDataBindingRoot(owner, options.dataBinding);

          const instance = instantiateRuntimeComponent<unknown>(
            owner,
            prepareComponent(definition, props),
            runtime.readOutput,
          );

          if (instance.output instanceof Promise)
            throw new RenderFault(
              "host-async",
              "The private host profile requires synchronous output",
            );

          runtime.append(owner, host.root, runtime.readOutput(instance.output));

          context.scheduler.commit(owner);
        });

        context.scheduler.requestEffects();
      } catch (error) {
        if (runtime.open) runtime.fail(error);

        throw error;
      }
    },
    settled: () => context.scheduler.settled(),
  };
}

/**
 * @internal Bind opaque output to a fresh shared root Owner and Scheduler.
 */
export function bindRenderHost<Handle extends object, Native extends object>(
  root: Owner<RuntimeServices>,
  host: RenderHost<Handle, Native>,
  options: RenderHostOptions,
): BoundRenderHost<Handle, Native> {
  root.assertActive();

  if (
    root.parent ||
    root.state !== "building" ||
    root.context.target !== "terminal-cli" ||
    root.context.executionGate ||
    renderHosts.has(root.context)
  )
    throw new RenderFault("render-host-root", "A render host requires a fresh, unbound root owner");

  let open = true;
  const membershipChecks = new Set<() => void>();
  const ownedHandles = new WeakMap<Owner<RuntimeServices>, Set<Handle>>();

  root.context.executionGate = {
    get open() {
      return open;
    },
  };

  const closeGate = (): void => {
    if (!open) return;

    open = false;
  };

  const dispose = (
    reason: unknown = new RenderFault("cancelled", "Host session closed"),
  ): Promise<void> => {
    closeGate();

    return root.dispose(reason);
  };

  const fail = (error: unknown): never => {
    closeGate();

    const errors = [error];

    try {
      options.onFailure(error);
    } catch (failure) {
      errors.push(failure);
    }

    errors.push(...root.disposeWithErrors(error));

    if (errors.length === 1) throw error;

    throw new AggregateError(errors, "Host installation and cleanup failed");
  };

  const operate = <T>(owner: Owner<RuntimeServices>, run: () => T): T => {
    assertBoundOwner(owner, root);

    try {
      return run();
    } catch (error) {
      if (!open) throw error;

      return fail(error);
    }
  };

  const own = (owner: Owner<RuntimeServices>, handle: Handle): Handle => {
    let handles = ownedHandles.get(owner);

    if (!handles) {
      handles = new Set<Handle>();

      ownedHandles.set(owner, handles);

      const owned = handles;

      owner.onRelease(() => {
        const depth = (handle: Handle): number => {
          let value = 0;

          for (let parent = host.parent(handle); parent; parent = host.parent(parent)) value++;

          return value;
        };

        const errors: unknown[] = [];
        const ordered = [...owned].map((handle) => {
          try {
            return { handle, depth: depth(handle) };
          } catch (error) {
            errors.push(error);

            return { handle, depth: 0 };
          }
        });

        ordered.sort((left, right) => right.depth - left.depth);

        for (const { handle } of ordered) {
          try {
            host.destroy(handle);
          } catch (error) {
            errors.push(error);
          }
        }

        owned.clear();

        if (errors.length) throw new AggregateError(errors, "Host output cleanup failed");
      });
    }

    handles.add(handle);

    return handle;
  };

  const append = (
    owner: Owner<RuntimeServices>,
    parent: Handle,
    output: HostRendered<Handle>,
    before?: Handle,
  ): void => {
    operate(owner, () =>
      owner.context.scheduler.reconcile(() => {
        if (output == null || typeof output === "boolean") return;

        if (host.isHandle(output)) host.insert(parent, output, before);
        else if (typeof output === "string" || typeof output === "number")
          host.insert(parent, own(owner, host.createText(String(output))), before);
        else if (Array.isArray(output)) {
          for (const child of output) append(owner, parent, child, before);
        } else
          throw new RenderFault("render-value", "Expected scalar children or an owned host handle");
      }),
    );
  };

  const readOutput = (value: unknown): HostRendered<Handle> => {
    const arrays = new Set<unknown>();

    const read = (value: unknown): HostRendered<Handle> => {
      if (
        value == null ||
        typeof value === "boolean" ||
        typeof value === "string" ||
        typeof value === "number"
      )
        return value;

      if (host.isHandle(value)) return value;

      if (Array.isArray(value) && !arrays.has(value)) {
        arrays.add(value);

        const result = value.map(read);

        arrays.delete(value);

        return result;
      }

      throw new RenderFault(
        "render-value",
        "Expected scalar children or a handle owned by this host",
      );
    };

    return read(value);
  };

  const region = (
    parent: Owner<RuntimeServices>,
    slot: string,
    read: () => RegionValue<unknown>,
  ): Handle =>
    operate(parent, () =>
      parent.context.scheduler.reconcile(() => {
        const owner = new Owner(parent.context, parent, `${parent.identity}/${slot}`);
        const fragment = own(owner, host.createFragment());
        const operations: StructureHost<Handle, unknown, RuntimeServices> = {
          fragment: (owner) => own(owner, host.createFragment()),
          anchor: (owner, label) => own(owner, host.createAnchor(label)),
          append: (owner, parent, output) => append(owner, parent, readOutput(output)),
          insert: (parent, handle, before) => host.insert(parent, handle, before),
          parent: (handle) => host.parent(handle),
          moveRange: (parent, first, last, before) => host.moveRange(parent, first, last, before),
          instantiate: (owner, prepared) =>
            instantiateRuntimeComponent<unknown>(owner, prepared, readOutput),
        };

        return runtimeRegion(parent, slot, read, operations, fragment, owner);
      }),
    );

  root.onRelease(() => {
    closeGate();

    membershipChecks.clear();

    if (renderHosts.get(root.context)?.root === root) renderHosts.delete(root.context);
  });

  const runtime: BoundRenderHost<Handle, Native> = {
    owner: root,
    host,
    get open() {
      return open;
    },
    closeGate,
    dispose,
    fail,
    append,
    readOutput,
    region,

    component(owner, definition, props, slot) {
      return region(owner, slot ?? String(owner.children.length), () =>
        componentItem(definition, props, slot ?? "component"),
      );
    },

    child(owner, read) {
      return operate(owner, () =>
        owner.context.scheduler.reconcile(() => {
          const fragment = own(owner, host.createFragment());
          const start = own(owner, host.createAnchor("hesperia"));
          const end = own(owner, host.createAnchor("/hesperia"));

          host.insert(fragment, start);

          host.insert(fragment, end);

          runtimeChild(owner, read, start, end, {
            isHandle: (value): value is Handle => host.isHandle(value),
            scalar: (value, previous) => {
              const handle =
                previous && typeof previous.value !== "object"
                  ? previous.nodes[0]!
                  : own(owner, host.createText(""));

              host.setText(handle, String(value));

              return { value, nodes: [handle] };
            },
            describe: (handle) => ({ value: handle, nodes: [handle] }),
            parent: (handle) => host.parent(handle),
            nextSibling: (handle) => host.nextSibling(handle),
            insert: (parent, handle, before) => host.insert(parent, handle, before),
            detach: (handle) => host.detachRange(handle, handle),
            park: (_part, handles) => {
              for (const handle of handles) host.detachRange(handle, handle);
            },
          });

          return fragment;
        }),
      );
    },

    park(owner, first, last) {
      operate(owner, () =>
        root.context.scheduler.reconcile(() => {
          owner.suspend();

          host.detachRange(first, last);
        }),
      );
    },

    resume(owner, parent, first, last, before) {
      operate(owner, () =>
        root.context.scheduler.reconcile(() => {
          host.moveRange(parent, first, last, before);

          owner.resume();
        }),
      );
    },

    text(owner, read) {
      return operate(owner, () => {
        const handle = own(owner, host.createText(""));

        owner.context.scheduler.render(owner, () =>
          operate(owner, () => {
            const value = read();

            if (
              value != null &&
              typeof value !== "boolean" &&
              typeof value !== "string" &&
              typeof value !== "number"
            )
              throw new RenderFault("render-value", "Text children must be scalar values");

            host.setText(handle, value == null || typeof value === "boolean" ? "" : String(value));
          }),
        );

        return handle;
      });
    },

    element(owner, tag, props = {}, children = []) {
      return operate(owner, () =>
        owner.context.scheduler.reconcile(() => {
          const handle = own(owner, host.createElement(tag));

          for (const [name, value] of Object.entries(props)) {
            if (name === "key") continue;

            if (name === "bind") {
              if (value === undefined) continue;

              const target = host.native(handle);

              if (!target)
                throw new RenderFault(
                  "binding-target",
                  "This host element has no native binding target",
                );

              const refresh = attachHostBinding(value as Binding<Native>, owner, target, () =>
                host.isInstalled(handle),
              );

              membershipChecks.add(refresh);

              owner.onRelease(() => membershipChecks.delete(refresh));
            } else if (name.startsWith("on:")) {
              const read = isDynamic(value) ? value.read : () => value;
              const release = host.listen(handle, name.slice(3), (payload) => {
                if (!owner.isCommitted()) return;

                operate(owner, () => {
                  try {
                    const handler = read();

                    if (handler == null) return;

                    if (typeof handler !== "function")
                      throw new RenderFault(
                        "host-event",
                        "A host event handler must be a function",
                      );

                    invokeDevelopmentOwnerFunction(owner, handler, undefined, [payload]);
                  } catch (error) {
                    reportFault(owner, error);
                  }
                });
              });

              owner.onRelease(release);
            } else if (isDynamic(value)) {
              owner.context.scheduler.render(owner, () =>
                operate(owner, () => {
                  host.setProperty(handle, name, value.read());
                }),
              );
            } else host.setProperty(handle, name, value);
          }

          for (const child of children) append(owner, handle, child);

          return handle;
        }),
      );
    },

    finishInstall() {
      operate(root, () => {
        host.finishInstall();

        for (const refresh of membershipChecks) refresh();
      });
    },
  };

  root.context.installation = { finish: runtime.finishInstall, fail };

  const assertDispatchOwner = (owner: Owner<RuntimeServices>): void => {
    assertBoundOwner(owner, root);

    renderHostFor(owner);
  };

  const helpers: RenderHostHelpers = {
    text(owner, read) {
      assertDispatchOwner(owner);

      return runtime.text(owner, read);
    },
    child(owner, read) {
      assertDispatchOwner(owner);

      return runtime.child(owner, read);
    },
    element(owner, tag, props, children = []) {
      assertDispatchOwner(owner);

      return operate(owner, () => runtime.element(owner, tag, props, children.map(readOutput)));
    },
    component(owner, definition, props, slot) {
      assertDispatchOwner(owner);

      return runtime.component(owner, definition, props, slot);
    },
    region(owner, slot, read) {
      assertDispatchOwner(owner);

      return runtime.region(owner, slot, read);
    },
  };

  renderHosts.set(root.context, { root, helpers, isOpen: () => open });

  return runtime;
}
