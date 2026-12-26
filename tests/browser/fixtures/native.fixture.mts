import { mount } from "hesperia";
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
    firstFault: () => firstFault,
    dispose: () => application.dispose(),
  },
});

document.documentElement.dataset.ready = "true";
