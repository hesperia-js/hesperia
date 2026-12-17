import {
  BoxRenderable,
  InputRenderable,
  SelectRenderable,
  TextRenderable,
  type CliRenderer,
  type KeyEvent,
  type Renderable,
  type SelectOption,
} from "@opentui/core";

declare const terminalHandle: unique symbol;

interface TerminalHandle {
  readonly [terminalHandle]: true;
}

type Kind = "root" | "box" | "text" | "input" | "select" | "scalar" | "anchor" | "fragment";
type Dimension = number | "auto" | `${number}%`;
type Dispatch = (payload: unknown) => void;

interface Listener {
  dispatch: Dispatch;
  generation: number;
  remove(): void;
}

interface HostNode {
  readonly handle: TerminalHandle;
  readonly kind: Kind;
  readonly output: Renderable | undefined;
  readonly children: HostNode[];
  readonly properties: Map<string, unknown>;
  readonly changed: Set<string>;
  readonly listeners: Map<string, Listener>;
  parent: HostNode | undefined;
  destroyed: boolean;
  updating: number;
  value: string;
}

interface Option {
  readonly key: string;
  readonly label: string;
  readonly description: string;
}

function dimension(value: unknown, name: string): Dimension {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;

  if (value === "auto") return value;

  if (
    typeof value === "string" &&
    /^(?:\d+(?:\.\d*)?|\.\d+)%$/u.test(value) &&
    Number.isFinite(Number(value.slice(0, -1)))
  )
    return value as `${number}%`;

  throw new Error(`Terminal ${name} must be a finite nonnegative size, auto, or percentage.`);
}

function integer(value: unknown, name: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum)
    throw new Error(`Terminal ${name} must be an integer >= ${minimum}.`);

  return value;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string") throw new Error(`Terminal ${name} must be a string.`);

  return value;
}

function options(value: unknown): readonly Option[] {
  if (!Array.isArray(value) || value.length === 0)
    throw new Error("A terminal select requires nonempty options.");

  const keys = new Set<string>();

  return Array.from(value, (entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error("Terminal select options must be key/label records.");

    const record = entry as Record<string, unknown>;

    if (Object.keys(record).some((name) => !["key", "label", "description"].includes(name)))
      throw new Error("Unsupported terminal select option property.");

    const key = string(record.key, "option key");
    const label = string(record.label, "option label");
    const description =
      record.description === undefined ? "" : string(record.description, "description");

    if (keys.has(key)) throw new Error(`Duplicate terminal select key: ${key}.`);

    keys.add(key);

    return Object.freeze({ key, label, description });
  });
}

/**
 * Connect the private creator profile to an acquired OpenTUI renderer.
 *
 * The session owns the renderer, its root and the shared Hesperia failure gate.
 * `onFailure` must close that gate synchronously, be idempotent and never throw;
 * native dispatch may already have reported the same failure through Hesperia.
 * Property batches are validated and applied by `finishInstall` before effects.
 * Synchronous host operations throw to the shared runtime's installation barrier.
 *
 * @param renderer Session-owned renderer; the adapter never destroys it or its root.
 * @param onFailure Synchronous, nonthrowing session notification for native callback failures.
 * @returns Opaque-handle operations structurally matching the shared RenderHost interface.
 */
export function createTerminalHost(renderer: CliRenderer, onFailure: (error: unknown) => void) {
  const records = new WeakMap<object, HostNode>();
  const pending = new Set<HostNode>();

  const make = (kind: Kind, output?: Renderable): HostNode => {
    const handle = Object.freeze({}) as TerminalHandle;
    const node: HostNode = {
      handle,
      kind,
      output,
      children: [],
      properties: new Map(),
      changed: new Set(),
      listeners: new Map(),
      parent: undefined,
      destroyed: false,
      updating: 0,
      value: "",
    };

    records.set(handle, node);

    return node;
  };
  const root = make("root", renderer.root);

  const read = (handle: TerminalHandle, allowDestroyed = false): HostNode => {
    const node = handle && typeof handle === "object" ? records.get(handle) : undefined;

    if (!node) throw new Error("Terminal handle belongs to another host.");

    if (node.destroyed && !allowDestroyed) throw new Error("Terminal handle has been destroyed.");

    return node;
  };

  const active = (): void => {
    if (renderer.isDestroyed || root.output!.isDestroyed)
      throw new Error("Terminal renderer is closed.");
  };

  const concrete = (node: HostNode): HostNode[] => {
    if (node.output) return [node];

    return node.children.flatMap(concrete);
  };

  const container = (node: HostNode | undefined): HostNode | undefined => {
    while (node && !node.output) node = node.parent;

    return node;
  };

  const textOnly = (node: HostNode): boolean =>
    node.kind === "scalar" ||
    node.kind === "anchor" ||
    (node.kind === "fragment" && node.children.every(textOnly));

  const content = (node: HostNode): string => {
    if (node.kind === "scalar") return node.value;

    return node.children.map(content).join("");
  };

  const refreshText = (node: HostNode | undefined): void => {
    const parent = container(node);

    if (parent?.kind !== "text" || parent.destroyed) return;

    const value = parent.properties.get("content");

    (parent.output as TextRenderable).content = typeof value === "string" ? value : content(parent);
  };

  const installed = (node: HostNode): boolean => {
    if (node.destroyed || renderer.isDestroyed || root.output!.isDestroyed) return false;

    let current: HostNode | undefined = node;

    while (current && current !== root) {
      if (current.destroyed || current.output?.isDestroyed) return false;

      const parent = container(current.parent);

      if (current.output && parent?.kind !== "text" && current.output.parent !== parent?.output)
        return false;

      current = current.parent;
    }

    return current === root;
  };

  const nextConcrete = (node: HostNode, boundary: HostNode): Renderable | undefined => {
    let current = node;

    while (current !== boundary) {
      const parent = current.parent;

      if (!parent) return undefined;

      const siblings = parent.children;
      const index = siblings.indexOf(current);

      for (const sibling of siblings.slice(index + 1)) {
        const next = concrete(sibling)[0];

        if (next) return next.output;
      }

      current = parent;
    }

    return undefined;
  };

  const validatePlacement = (
    parent: HostNode,
    moving: readonly HostNode[],
    before: HostNode | undefined,
  ): void => {
    active();

    if (!["root", "box", "text", "fragment"].includes(parent.kind))
      throw new Error(`Terminal ${parent.kind} cannot contain children.`);

    if (before && before.parent !== parent)
      throw new Error("Terminal insertion anchor is not a child of the target parent.");

    for (const node of moving) {
      if (node === root) throw new Error("The borrowed terminal root cannot be moved.");

      for (let ancestor: HostNode | undefined = parent; ancestor; ancestor = ancestor.parent) {
        if (ancestor === node) throw new Error("Terminal insertion would create a cycle.");
      }

      for (const entry of concrete(node)) {
        if (entry.output!.isDestroyed) throw new Error("Cannot place destroyed native output.");
      }
    }

    const destination = container(parent);

    if (destination?.output?.isDestroyed) throw new Error("Terminal parent output was destroyed.");

    if (destination?.kind === "text") {
      if (destination.properties.has("content"))
        throw new Error("Terminal text cannot combine content with children.");

      if (!moving.every(textOnly))
        throw new Error("Terminal text children must be scalar text and logical fragments.");
    }
  };

  const place = (parent: HostNode, moving: readonly HostNode[], before?: HostNode): void => {
    validatePlacement(parent, moving, before);

    if (before && moving.includes(before)) return;

    if (
      moving.every((node) => node.parent === parent) &&
      parent.children[parent.children.indexOf(moving[moving.length - 1]!) + 1] === before
    )
      return;

    const previous = new Set(moving.map((node) => node.parent));

    for (const node of moving) {
      if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1);
    }

    const index = before ? parent.children.indexOf(before) : parent.children.length;

    parent.children.splice(index, 0, ...moving);

    for (const node of moving) node.parent = parent;

    const destination = container(parent);
    const output = destination?.kind === "text" ? undefined : destination?.output;
    const last = moving[moving.length - 1]!;
    const anchor = output ? nextConcrete(last, destination!) : undefined;

    for (const entry of moving.flatMap(concrete)) {
      const native = entry.output!;

      if (output) {
        const children = output.getChildren();
        const position = children.indexOf(native);

        if (native.parent === output && position >= 0 && children[position + 1] === anchor)
          continue;

        if (output.insertBefore(native, anchor) < 0)
          throw new Error("Native terminal placement did not install output.");
      } else if (native.parent) native.parent.remove(native);
    }

    for (const old of previous) refreshText(old);

    refreshText(parent);
  };

  const range = (first: HostNode, last: HostNode): readonly HostNode[] => {
    const parent = first.parent;

    if (!parent || parent !== last.parent)
      throw new Error("Terminal range endpoints must have the same logical parent.");

    const start = parent.children.indexOf(first);
    const end = parent.children.indexOf(last);

    if (start < 0 || end < start) throw new Error("Terminal range endpoints are out of order.");

    return parent.children.slice(start, end + 1);
  };

  const normalize = (node: HostNode, name: string, value: unknown): unknown => {
    const cleared = value === undefined || value === null;

    if (name === "width" && ["box", "text", "input", "select"].includes(node.kind)) {
      const fallback = node.kind === "input" || node.kind === "select" ? "100%" : "auto";

      return dimension(cleared ? fallback : value, name);
    }

    if (name === "height") {
      if (node.kind === "select") return integer(value, "select height", 1);

      if (node.kind === "box" || node.kind === "text")
        return dimension(cleared ? "auto" : value, name);
    }

    if (node.kind === "box") {
      if (name === "flexDirection") {
        const direction = cleared ? "column" : value;

        if (!["column", "column-reverse", "row", "row-reverse"].includes(direction as string))
          throw new Error("Unsupported terminal flexDirection.");

        return direction;
      }

      if (name === "gap") {
        const gap = dimension(cleared ? 0 : value, name);

        if (gap === "auto") throw new Error("Terminal gap cannot be auto.");

        return gap;
      }

      if (name === "focusable") {
        if (!cleared && typeof value !== "boolean")
          throw new Error("Terminal focusable must be boolean.");

        return cleared ? false : value;
      }
    }

    if (node.kind === "text" && name === "content")
      return cleared ? undefined : string(value, name);

    if (node.kind === "input") {
      if (name === "value") return string(value, name);

      if (name === "maxLength") return integer(value, name);

      if (name === "placeholder") return cleared ? "" : string(value, name);
    }

    if (node.kind === "select") {
      if (name === "options") return options(value);

      if (name === "selectedIndex") return cleared ? 0 : integer(value, name);
    }

    throw new Error(`Unsupported terminal ${node.kind} property: ${name}.`);
  };

  const validateProperties = (node: HostNode): void => {
    if (node.output?.isDestroyed)
      throw new Error("Terminal output was destroyed before installation.");

    if (node.kind === "input") {
      string(node.properties.get("value"), "input value");

      integer(node.properties.get("maxLength"), "input maxLength");
    }

    if (node.kind === "select") {
      integer(node.properties.get("height"), "select height", 1);

      const values = node.properties.get("options") as readonly Option[] | undefined;
      const index = integer(node.properties.get("selectedIndex"), "selectedIndex");

      if (!values?.length || index >= values.length)
        throw new Error("Terminal selectedIndex must identify a current select option.");
    }

    if (node.kind === "text" && node.properties.has("content") && node.children.length)
      throw new Error("Terminal text cannot combine content with children.");
  };

  const applyProperties = (node: HostNode): void => {
    const values = node.properties;
    const changed = node.changed;
    const output = node.output!;

    node.updating++;

    try {
      if (changed.has("width")) output.width = values.get("width") as Dimension;

      if (changed.has("height")) output.height = values.get("height") as Dimension;

      if (node.kind === "box") {
        const box = output as BoxRenderable;

        if (changed.has("flexDirection"))
          box.flexDirection = values.get("flexDirection") as
            | "column"
            | "column-reverse"
            | "row"
            | "row-reverse";

        if (changed.has("gap")) box.gap = values.get("gap") as number | `${number}%`;

        if (changed.has("focusable")) box.focusable = values.get("focusable") as boolean;
      } else if (node.kind === "text") refreshText(node);
      else if (node.kind === "input") {
        const input = output as InputRenderable;

        if (changed.has("maxLength")) input.maxLength = values.get("maxLength") as number;

        if (changed.has("value") || changed.has("maxLength"))
          input.value = values.get("value") as string;

        if (changed.has("placeholder")) input.placeholder = values.get("placeholder") as string;
      } else if (node.kind === "select") {
        const select = output as SelectRenderable;

        if (changed.has("options")) {
          select.options = (values.get("options") as readonly Option[]).map((entry) => ({
            name: entry.label,
            description: entry.description,
            value: entry.key,
          }));
        }

        if (changed.has("selectedIndex") || changed.has("options"))
          select.selectedIndex = values.get("selectedIndex") as number;
      }

      changed.clear();
    } finally {
      node.updating--;
    }
  };

  return {
    root: root.handle,

    isHandle(value: unknown): value is TerminalHandle {
      return value !== null && typeof value === "object" && records.has(value);
    },

    createElement(tag: string): TerminalHandle {
      active();

      let node: HostNode;

      switch (tag) {
        case "box":
          node = make("box", new BoxRenderable(renderer, {}));
          break;
        case "text":
          node = make("text", new TextRenderable(renderer, { content: "" }));
          break;
        case "input":
          // Required authored fields arrive separately and are admitted together at finishInstall.
          node = make("input", new InputRenderable(renderer, { value: "", maxLength: 0 }));
          break;
        case "select":
          node = make("select", new SelectRenderable(renderer, { options: [], height: 1 }));
          break;
        default:
          throw new Error(`Unsupported terminal intrinsic: ${tag}.`);
      }

      const defaults: Readonly<Record<string, unknown>> =
        tag === "box"
          ? { width: "auto", height: "auto", flexDirection: "column", gap: 0, focusable: false }
          : tag === "text"
            ? { width: "auto", height: "auto" }
            : tag === "input"
              ? { width: "100%", placeholder: "" }
              : { width: "100%", selectedIndex: 0 };

      for (const [name, value] of Object.entries(defaults)) {
        node.properties.set(name, value);

        node.changed.add(name);
      }

      pending.add(node);

      return node.handle;
    },

    createText(value: string): TerminalHandle {
      active();

      string(value, "text");

      const node = make("scalar", new TextRenderable(renderer, { content: value }));

      node.value = value;

      return node.handle;
    },

    createAnchor(_label: string): TerminalHandle {
      active();

      return make("anchor").handle;
    },

    createFragment(): TerminalHandle {
      active();

      return make("fragment").handle;
    },

    setText(handle: TerminalHandle, value: string): void {
      active();

      const node = read(handle);

      if (node.kind !== "scalar") throw new Error("Expected a scalar terminal text handle.");

      string(value, "text");

      (node.output as TextRenderable).content = value;

      node.value = value;

      refreshText(node.parent);
    },

    setProperty(handle: TerminalHandle, name: string, value: unknown): void {
      active();

      const node = read(handle);
      const normalized = normalize(node, name, value);

      if (name === "content" && normalized !== undefined && node.children.length)
        throw new Error("Terminal text cannot combine content with children.");

      if (name === "content" && normalized === undefined) node.properties.delete(name);
      else node.properties.set(name, normalized);

      node.changed.add(name);

      pending.add(node);
    },

    listen(handle: TerminalHandle, name: string, dispatch: Dispatch): () => void {
      active();

      const node = read(handle);
      const allowed =
        (name === "keydown" &&
          (node.kind === "box" || node.kind === "input" || node.kind === "select")) ||
        (node.kind === "input" && ["input", "change", "enter"].includes(name)) ||
        (node.kind === "select" && ["selectionChanged", "itemSelected"].includes(name));

      if (!allowed) throw new Error(`Unsupported terminal ${node.kind} event: ${name}.`);

      const previous = node.listeners.get(name);

      if (previous) {
        previous.dispatch = dispatch;

        const generation = ++previous.generation;

        return () => {
          if (previous.generation === generation) previous.remove();
        };
      }

      const listener: Listener = { dispatch, generation: 1, remove: () => undefined };
      const callback = (...payload: unknown[]): void => {
        if (node.updating || !installed(node) || node.listeners.get(name) !== listener) return;

        try {
          if (name === "keydown") listener.dispatch(payload[0] as KeyEvent);
          else if (node.kind === "input")
            listener.dispatch(string(payload[0], `input ${name} payload`));
          else if (node.kind === "select") {
            const option = payload[1];

            if (option === null && name === "selectionChanged") {
              const index = integer(payload[0], `select ${name} index`, -1);

              listener.dispatch({ key: null, index });

              return;
            }

            if (!option || typeof option !== "object")
              throw new Error("Terminal select event has no option record.");

            const index = integer(payload[0], `select ${name} index`);
            const key = string((option as SelectOption).value, "selection key");
            const values = node.properties.get("options") as readonly Option[] | undefined;

            if (!values || values[index]?.key !== key)
              throw new Error("Terminal select event does not identify a current option.");

            listener.dispatch({ key, index });
          }
        } catch (error) {
          onFailure(error);
        }
      };

      if (name === "keydown") {
        node.output!.onKeyDown = callback;

        listener.remove = () => {
          if (node.listeners.get(name) !== listener) return;

          node.listeners.delete(name);

          node.output!.onKeyDown = undefined;
        };
      } else {
        node.output!.on(name, callback);

        listener.remove = () => {
          if (node.listeners.get(name) !== listener) return;

          node.listeners.delete(name);

          node.output!.off(name, callback);
        };
      }

      node.listeners.set(name, listener);

      return () => {
        if (listener.generation === 1) listener.remove();
      };
    },

    parent(handle: TerminalHandle): TerminalHandle | undefined {
      return read(handle, true).parent?.handle;
    },

    nextSibling(handle: TerminalHandle): TerminalHandle | undefined {
      const node = read(handle);

      return node.parent?.children[node.parent.children.indexOf(node) + 1]?.handle;
    },

    insert(parent: TerminalHandle, handle: TerminalHandle, before?: TerminalHandle): void {
      place(read(parent), [read(handle)], before === undefined ? undefined : read(before));
    },

    moveRange(
      parent: TerminalHandle,
      first: TerminalHandle,
      last: TerminalHandle,
      before?: TerminalHandle,
    ): void {
      const moving = range(read(first), read(last));

      place(read(parent), moving, before === undefined ? undefined : read(before));
    },

    detachRange(first: TerminalHandle, last: TerminalHandle): void {
      const moving = range(read(first), read(last));

      place(make("fragment"), moving);
    },

    destroy(handle: TerminalHandle): void {
      const node = read(handle, true);

      if (node === root || node.destroyed) return;

      node.destroyed = true;

      pending.delete(node);

      const errors: unknown[] = [];
      const attempt = (run: () => void): void => {
        try {
          run();
        } catch (error) {
          errors.push(error);
        }
      };

      for (const listener of Array.from(node.listeners.values())) attempt(listener.remove);

      const parent = node.parent;

      if (parent) parent.children.splice(parent.children.indexOf(node), 1);

      node.parent = undefined;

      if (node.children.length) {
        const retained = make("fragment");

        retained.children.push(...node.children);

        for (const child of retained.children) child.parent = retained;

        node.children.length = 0;
      }

      if (node.output && !node.output.isDestroyed) attempt(() => node.output!.destroy());

      attempt(() => refreshText(parent));

      if (errors.length) throw new AggregateError(errors, "Terminal handle cleanup failed.");
    },

    isInstalled(handle: TerminalHandle): boolean {
      return installed(read(handle, true));
    },

    native(handle: TerminalHandle): InputRenderable | SelectRenderable | undefined {
      const node = read(handle);

      return node.kind === "input" || node.kind === "select"
        ? (node.output as InputRenderable | SelectRenderable)
        : undefined;
    },

    finishInstall(): void {
      active();

      const batch = [...pending];

      for (const node of batch) validateProperties(node);

      for (const node of batch) {
        applyProperties(node);

        pending.delete(node);
      }

      renderer.requestRender();
    },
  };
}
