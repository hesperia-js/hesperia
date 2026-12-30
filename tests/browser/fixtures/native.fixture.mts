import { mount } from "hesperia";
import { createClient, type State } from "hesperia/client";
import { component, defineComponent, dynamic, element } from "hesperia/runtime";
import Native, { nativeFormEvents, nativeOptionEvents } from "../Native.tsx";

interface NativeFixtureFault {
  readonly message: string;
  readonly messageTruncated: boolean;
  readonly frames: readonly string[];
}

const nativeFramePrefix = new URL("/native.js", window.location.href).href + ":";
const nativeFrameLabels = new Set([
  "nativeSegmentNodes",
  "checkedNativeSegments",
  "nativeLayoutRangeNodes",
  "nativeRangeProjectionNodes",
  "nativeLayoutPartsFromRendered",
  "visit",
  "retainNativeRangeMoveFrames",
  "advanceNativeRangeFrames",
  "materializePass",
  "materializeNativeTableLayout",
  "replaceNativeLayoutRange",
  "refreshNativeTableLayouts",
  "adoptNativeLayoutRange",
  "rebaseMovedRangeAssociations",
  "withNativeLayoutMoveFrame",
  "moveNativeLayoutRange",
  "publishDocumentChildRange",
]);
let firstFault: NativeFixtureFault | undefined;

function captureFault(error: unknown, message: string): NativeFixtureFault {
  const frames: string[] = [];

  try {
    const stack = error instanceof Error ? error.stack : undefined;

    if (typeof stack === "string") {
      for (const line of stack.slice(0, 8192).split(/\r?\n/u)) {
        const start = line.indexOf(nativeFramePrefix);

        if (start < 0) continue;

        const location = /^([0-9]{1,9}:[0-9]{1,9})(?:$|[)\s])/u.exec(
          line.slice(start + nativeFramePrefix.length),
        )?.[1];

        if (location === undefined) continue;

        const label = /(?:^|[.\s])([A-Za-z_$][\w$]*)\s*[@(]?\s*$/u.exec(line.slice(0, start))?.[1];

        frames.push(
          (label && nativeFrameLabels.has(label) ? label + " " : "") + "native.js:" + location,
        );

        if (frames.length === 8) break;
      }
    }
  } catch {
    // Preserve the original message if the stack cannot be read.
  }

  return {
    message: message.slice(0, 512),
    messageTruncated: message.length > 512,
    frames,
  };
}

async function probeTextContent() {
  const target = document.createElement("div");
  const direct = document.createElement("p");
  let value!: State<number | undefined>;
  let booleanText!: HTMLParagraphElement;
  let numericText!: HTMLParagraphElement;
  const Probe = defineComponent((owner) => {
    value = createClient(owner).state<number | undefined>(0);
    booleanText = element(owner, "p", { textContent: false });
    numericText = element(owner, "p", { textContent: dynamic(value) });

    return [booleanText, numericText];
  });
  const probe = mount(target, Probe, {});

  function snapshot(node: HTMLParagraphElement) {
    return {
      text: node.textContent,
      count: node.childNodes.length,
      type: node.firstChild?.nodeType ?? null,
      attribute: node.getAttribute("textcontent"),
    };
  }

  function compare(node: HTMLParagraphElement, input: unknown) {
    Reflect.set(direct, "textContent", input);

    return { runtime: snapshot(node), direct: snapshot(direct) };
  }

  try {
    await probe.settled();

    const initial = compare(booleanText, false);
    const zero = compare(numericText, 0);

    value.set(undefined);
    await probe.settled();

    return [initial, zero, compare(numericText, undefined)];
  } finally {
    await probe.dispose();
  }
}

async function probeAuthoredTitle(conflict: boolean) {
  await application.dispose();

  const previous = document.documentElement;

  if (document.defaultView !== window || !previous?.isConnected)
    throw new Error("The existing native document shell must be connected");

  const errors: unknown[] = [];
  const baseline = "literal title baseline";
  let shell!: Element;
  let head!: Element;
  let title!: Element;
  let text!: ChildNode | null;

  const Left = defineComponent((owner) => {
    createClient(owner).metadata({ title: "left title" });

    return element(owner, "span");
  });
  const Right = defineComponent((owner) => {
    createClient(owner).metadata({ title: "right title" });

    return element(owner, "span");
  });
  const App = defineComponent((owner) => {
    title = element(owner, "title", {}, [baseline]);
    text = title.firstChild;
    head = element(owner, "head", {}, [title]);

    const children = conflict
      ? [component(owner, Left, {}, "left"), component(owner, Right, {}, "right")]
      : [];

    shell = element(owner, "html", {}, [head, element(owner, "body", {}, children)]);

    return shell;
  });

  const inspect = () => ({
    replacedShell: document.documentElement === shell && shell.isConnected && !previous.isConnected,
    installedHead: document.head === head && head.isConnected && head.parentNode === shell,
    installedBody: document.body?.parentNode === shell && document.body.isConnected,
    authoredTitle: document.head?.querySelector("title") === title && title.isConnected,
    authoredText:
      text?.isConnected && title.firstChild === text && text.nodeType === Node.TEXT_NODE,
    titleCount: head.querySelectorAll("title").length,
    childCount: title.childNodes.length,
    text: text?.textContent,
    contents: title.textContent,
    browserTitle: document.title,
  });

  const reports: ReturnType<typeof inspect>[] = [];
  const probe = mount(
    document,
    App,
    {},
    {
      onError(error) {
        errors.push(error);
        reports.push(inspect());
      },
    },
  );

  try {
    const installed = inspect();

    await probe.settled();

    return {
      installed,
      reports,
      settled: inspect(),
      faults: errors.map((error) => (error as { kind?: string })?.kind),
    };
  } finally {
    await probe.dispose();
  }
}

const application = mount(
  document.getElementById("app")!,
  Native,
  {},
  {
    onError(error) {
      const message = error instanceof Error ? error.message : String(error);

      document.documentElement.dataset.fault = message;
      firstFault ??= captureFault(error, message);
    },
  },
);

await application.settled();

Object.assign(window, {
  nativeFixture: {
    events: nativeFormEvents,
    optionEvents: nativeOptionEvents,
    probeTextContent,
    probeAuthoredTitle,
    firstFault: () => firstFault,
    dispose: () => application.dispose(),
  },
});

document.documentElement.dataset.ready = "true";
