import {
  renderHostFor,
  type CallerProps,
  type Owner,
  type RegionValue,
  type RuntimeComponent,
  type RuntimeServices,
} from "hesperia/runtime";

export {
  bindImported,
  componentItem,
  createRuntimeClient as createClient,
  defineRuntimeComponent as defineComponent,
  dynamic,
  registerModuleImport,
  registerProjectPolicy,
  runtimeNativeItem as nativeItem,
} from "hesperia/runtime";

/** @internal Resolve compiled scalar output through its exact registered host root. */
export function text(owner: Owner<RuntimeServices>, read: () => unknown): object {
  return renderHostFor(owner).text(owner, read);
}

/** @internal Resolve a compiled child expression through the shared host reconciler. */
export function child(owner: Owner<RuntimeServices>, read: () => unknown): object {
  return renderHostFor(owner).child(owner, read);
}

/** @internal Dispatch checked terminal intrinsics without exposing a target selector. */
export function element(
  owner: Owner<RuntimeServices>,
  tag: string,
  props?: Readonly<Record<string, unknown>>,
  children?: readonly unknown[],
): object {
  return renderHostFor(owner).element(owner, tag, props, children);
}

/** @internal Preserve the shared component definition, props, slot and owner lifetime. */
export function component<P>(
  owner: Owner<RuntimeServices>,
  definition: RuntimeComponent<P, unknown>,
  props: CallerProps<P>,
  slot?: string,
): object {
  return renderHostFor(owner).component(owner, definition, props, slot);
}

/** @internal Keep conditional and keyed output in the shared structural reconciler. */
export function region(
  owner: Owner<RuntimeServices>,
  slot: string,
  read: () => RegionValue<unknown>,
): object {
  return renderHostFor(owner).region(owner, slot, read);
}
