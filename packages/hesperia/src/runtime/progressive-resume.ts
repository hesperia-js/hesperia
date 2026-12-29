import { RenderFault } from "./owner.ts";
import {
  measureProgressiveRegion,
  parseProgressiveFrame,
  type ProgressiveProtocolLimits,
  type ProgressiveProtocolSession,
} from "./progressive-protocol.ts";

interface ProgressiveCarrierRecord {
  text: string | undefined;
  region: DocumentFragment | undefined;
  script: HTMLScriptElement | undefined;
  output: HTMLTemplateElement | undefined;
  commit: HTMLTemplateElement | undefined;
}

/** @internal Parser-backed progressive frame queue attached to the current document. */
export interface ProgressiveDocumentResume {
  /** Process complete parser-observed frames in document order until EOF. */
  consume(session: ProgressiveProtocolSession): Promise<void>;
  /** Stop observing and reject a pending consumer. */
  dispose(reason?: unknown): void;
}

const FRAME_ATTRIBUTE = "data-hesperia-progressive-frame";
const REGION_ATTRIBUTE = "data-hesperia-progressive-region";
const COMMIT_ATTRIBUTE = "data-hesperia-progressive-commit";
const RESPONSE_ATTRIBUTE = "data-hesperia-progressive-response";
const PROGRESSIVE_ATTRIBUTES = [
  FRAME_ATTRIBUTE,
  REGION_ATTRIBUTE,
  COMMIT_ATTRIBUTE,
  RESPONSE_ATTRIBUTE,
];

function resumeFault(message: string): never {
  throw new RenderFault("resume-progressive", message);
}

function sequenceAttribute(element: Element, name: string): number {
  const text = element.getAttribute(name);

  if (text === null || !/^(?:0|[1-9]\d*)$/.test(text))
    return resumeFault("A progressive carrier has an invalid sequence attribute");

  const sequence = Number(text);

  if (!Number.isSafeInteger(sequence))
    return resumeFault("A progressive carrier sequence is too large");

  return sequence;
}

function responseAttribute(element: Element): string {
  const identity = element.getAttribute(RESPONSE_ATTRIBUTE);

  if (!identity) return resumeFault("A progressive carrier has no response identity");
  return identity;
}

function exactAttributes(element: Element, expected: readonly string[]): void {
  if (element.attributes.length !== expected.length)
    resumeFault("A progressive carrier has unexpected or missing attributes");

  for (const name of expected)
    if (!element.hasAttribute(name))
      resumeFault("A progressive carrier has unexpected or missing attributes");
}

function boundedUtf8Length(value: string, maximum: number): number {
  let bytes = 0;

  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);

    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index++;
    } else bytes += 3;

    if (bytes > maximum) return resumeFault("A progressive carrier exceeded its finite byte limit");
  }

  return bytes;
}

function textBytes(script: HTMLScriptElement, maximum: number): number {
  let bytes = 0;

  for (let node = script.firstChild; node; node = node.nextSibling) {
    bytes += 16;

    if (bytes > maximum)
      return resumeFault("A progressive JSON carrier exceeded its retained-node limit");

    if (node.nodeType !== 3)
      return resumeFault("A progressive JSON carrier contains a non-text node");

    bytes += boundedUtf8Length((node as Text).data, maximum - bytes);
  }

  return bytes;
}

function scriptText(script: HTMLScriptElement, maximum: number): string {
  const pieces: string[] = [];
  let size = 0;
  let nodes = 0;

  for (let node = script.firstChild; node; node = node.nextSibling) {
    if (++nodes > Math.floor(maximum / 16))
      return resumeFault("A progressive JSON carrier exceeded its retained-node limit");

    size += 16;

    if (size > maximum)
      return resumeFault("A progressive JSON carrier exceeded its retained-node limit");

    if (node.nodeType !== 3)
      return resumeFault("A progressive JSON carrier contains a non-text node");

    const part = (node as Text).data;

    size += boundedUtf8Length(part, maximum - size);
    pieces.push(part);
  }

  return pieces.join("");
}

function isTemplate(value: Node): value is HTMLTemplateElement {
  return (
    value.nodeType === 1 &&
    (value as Element).namespaceURI === "http://www.w3.org/1999/xhtml" &&
    (value as Element).localName === "template"
  );
}

function isScript(value: Node): value is HTMLScriptElement {
  return (
    value.nodeType === 1 &&
    (value as Element).namespaceURI === "http://www.w3.org/1999/xhtml" &&
    (value as Element).localName === "script"
  );
}

function marked(element: Element): boolean {
  return PROGRESSIVE_ATTRIBUTES.some((attribute) => element.hasAttribute(attribute));
}

function precedingSibling(node: Node): Node {
  if (!node.previousSibling) return resumeFault("Progressive carrier siblings are incomplete");
  return node.previousSibling;
}

/** @internal Observe inert bounded carrier pairs after their trailing commit template appears. */
export function observeProgressiveDocument(
  document: Document,
  limits: ProgressiveProtocolLimits,
  signal?: AbortSignal,
): ProgressiveDocumentResume {
  const MutationObserverType = document.defaultView?.MutationObserver;

  if (!MutationObserverType)
    return resumeFault("Progressive resume requires MutationObserver support");

  if (
    !Number.isSafeInteger(limits.maxBoundaryBytes) ||
    limits.maxBoundaryBytes < 1 ||
    !Number.isSafeInteger(limits.maxFrameBytes) ||
    limits.maxFrameBytes < 1 ||
    !Number.isSafeInteger(limits.maxQueuedBytes) ||
    limits.maxQueuedBytes < 1 ||
    !Number.isSafeInteger(limits.maxQueuedEvents) ||
    limits.maxQueuedEvents < 1
  )
    return resumeFault("Progressive carrier limits are invalid");

  const scripts = new Set<HTMLScriptElement>();
  const regions = new Set<HTMLTemplateElement>();
  const commits = new Set<HTMLTemplateElement>();
  const pairedCommits = new WeakSet<HTMLTemplateElement>();
  const queued: ProgressiveCarrierRecord[] = [];
  const waiters: (() => void)[] = [];
  const observers = new Set<MutationObserver>();
  const maxCarrierMarkers = BigInt(limits.maxQueuedEvents) * 3n;
  let activeRecord: ProgressiveCarrierRecord | undefined;
  let attachedSession: ProgressiveProtocolSession | undefined;
  let sessionAbortTask: Promise<void> | undefined;
  let failure: unknown;
  let failureSet = false;
  let eof = false;
  let consuming = false;
  let disposed = false;

  const wake = (): void => {
    for (const resolve of waiters.splice(0)) resolve();
  };

  const stopObservers = (): void => {
    for (const observer of observers) observer.disconnect();
    observers.clear();
    document.removeEventListener("DOMContentLoaded", onDomContentLoaded);
    signal?.removeEventListener("abort", onAbort);
  };

  const closeRecord = (record: ProgressiveCarrierRecord): void => {
    if (record.script) {
      record.script.parentNode?.removeChild(record.script);
      scripts.delete(record.script);
    }

    if (record.output) {
      record.output.parentNode?.removeChild(record.output);
      regions.delete(record.output);
    }

    if (record.commit) {
      record.commit.parentNode?.removeChild(record.commit);
      commits.delete(record.commit);
    }

    record.text = undefined;
    record.region = undefined;
    record.script = undefined;
    record.output = undefined;
    record.commit = undefined;
  };

  const releaseCarriers = (): void => {
    stopObservers();

    if (activeRecord) {
      closeRecord(activeRecord);
      activeRecord = undefined;
    }

    while (queued.length) closeRecord(queued.pop()!);
    for (const script of scripts) script.parentNode?.removeChild(script);
    for (const region of regions) region.parentNode?.removeChild(region);
    for (const commit of commits) commit.parentNode?.removeChild(commit);
    scripts.clear();
    regions.clear();
    commits.clear();
  };

  const abortSession = (reason: unknown): Promise<void> | undefined => {
    if (!attachedSession) return undefined;

    if (!sessionAbortTask) {
      try {
        sessionAbortTask = attachedSession.abort(reason);
      } catch (error) {
        sessionAbortTask = Promise.reject(error);
      }

      void sessionAbortTask.catch(() => undefined);
    }

    return sessionAbortTask;
  };

  const fail = (reason: unknown): void => {
    if (failureSet || disposed) return;
    failureSet = true;
    failure = reason;
    abortSession(reason);
    releaseCarriers();
    wake();
  };

  const options: MutationObserverInit = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: PROGRESSIVE_ATTRIBUTES,
  };

  const addObserver = (target: Node): void => {
    const observer = new MutationObserverType((records) => {
      try {
        for (const record of records) {
          if (record.type === "childList") {
            for (let index = 0; index < record.addedNodes.length; index++)
              discover(record.addedNodes.item(index)!);
          } else if (record.type === "attributes") discover(record.target);
        }

        collectCommittedPairs();
        enforceQueuedLimit();
        wake();
      } catch (error) {
        fail(error);
      }
    });

    observer.observe(target, options);
    observers.add(observer);
  };

  const discover = (root: Node): void => {
    let node: Node | null = root;

    while (node) {
      if (node.nodeType === 1) {
        const element = node as Element;
        const hasMarkers = marked(element);

        if (isTemplate(node)) {
          const template = node as HTMLTemplateElement;

          if (template.hasAttribute(REGION_ATTRIBUTE) || template.hasAttribute(COMMIT_ATTRIBUTE)) {
            if (
              template.hasAttribute(REGION_ATTRIBUTE) === template.hasAttribute(COMMIT_ATTRIBUTE) ||
              !template.hasAttribute(RESPONSE_ATTRIBUTE)
            )
              resumeFault("A progressive template has an invalid carrier role");

            if (template.hasAttribute(REGION_ATTRIBUTE) && !regions.has(template)) {
              if (BigInt(scripts.size + regions.size + commits.size) >= maxCarrierMarkers)
                resumeFault("Progressive carrier event count exceeded its finite limit");

              regions.add(template);
              enforceQueuedLimit();
            }

            if (template.hasAttribute(COMMIT_ATTRIBUTE) && !commits.has(template)) {
              if (BigInt(scripts.size + regions.size + commits.size) >= maxCarrierMarkers)
                resumeFault("Progressive carrier event count exceeded its finite limit");

              commits.add(template);
              enforceQueuedLimit();
            }
          } else if (hasMarkers)
            resumeFault("A progressive template has an unsupported carrier marker");
        } else if (isScript(node)) {
          if (hasMarkers) {
            if (!element.hasAttribute(FRAME_ATTRIBUTE) || !element.hasAttribute(RESPONSE_ATTRIBUTE))
              resumeFault("A progressive JSON script has an invalid carrier role");

            if (!scripts.has(node as HTMLScriptElement)) {
              if (BigInt(scripts.size + regions.size + commits.size) >= maxCarrierMarkers)
                resumeFault("Progressive carrier event count exceeded its finite limit");

              scripts.add(node as HTMLScriptElement);
              enforceQueuedLimit();
            }
          }
        } else if (hasMarkers)
          resumeFault("Progressive carrier markers are attached to an unsupported native element");
      }

      if (node.firstChild) {
        node = node.firstChild;
        continue;
      }

      while (node && node !== root && !node.nextSibling) node = node.parentNode;
      if (!node || node === root) break;
      node = node.nextSibling;
    }
  };

  const markerWeight = (element: Element): number => {
    let bytes = 64;

    for (let index = 0; index < element.attributes.length; index++) {
      const attribute = element.attributes.item(index)!;

      bytes += boundedUtf8Length(attribute.name, limits.maxQueuedBytes - bytes);
      bytes += boundedUtf8Length(attribute.value, limits.maxQueuedBytes - bytes);
    }

    return bytes;
  };

  const enforceQueuedLimit = (): void => {
    if (
      queued.length > limits.maxQueuedEvents ||
      BigInt(scripts.size + regions.size + commits.size) > maxCarrierMarkers
    )
      return resumeFault("Progressive carrier event count exceeded its finite limit");

    let total = 0;

    for (const script of scripts) {
      total += textBytes(script, limits.maxFrameBytes) + markerWeight(script);

      if (total > limits.maxQueuedBytes)
        return resumeFault("Progressive parser carriers exceeded the bounded queue budget");
    }

    for (const region of regions) {
      total +=
        measureProgressiveRegion(region.content, limits, false).estimatedBytes +
        markerWeight(region);

      if (total > limits.maxQueuedBytes)
        return resumeFault("Progressive parser regions exceeded the bounded queue budget");
    }

    for (const commit of commits) {
      if (commit.content.childNodes.length !== 0)
        return resumeFault("A progressive commit template must be empty");

      total += markerWeight(commit);

      if (total > limits.maxQueuedBytes)
        return resumeFault("Progressive commit carriers exceeded the bounded queue budget");
    }

    total += queued.length * 96;

    if (total > limits.maxQueuedBytes)
      return resumeFault("Progressive queued frames exceeded the bounded queue budget");
  };

  const collectCommittedPairs = (): void => {
    for (const commit of commits) {
      if (pairedCommits.has(commit)) continue;
      const sequence = sequenceAttribute(commit, COMMIT_ATTRIBUTE);
      const response = responseAttribute(commit);

      exactAttributes(commit, [COMMIT_ATTRIBUTE, RESPONSE_ATTRIBUTE]);

      if (commit.content.childNodes.length !== 0)
        return resumeFault("A progressive commit template must be empty");

      const prior = precedingSibling(commit);
      let output: HTMLTemplateElement | undefined;
      let scriptNode: Node;

      if (isTemplate(prior) && prior.hasAttribute(REGION_ATTRIBUTE)) {
        output = prior;
        scriptNode = precedingSibling(output);
      } else scriptNode = prior;

      if (
        !isScript(scriptNode) ||
        !scriptNode.hasAttribute(FRAME_ATTRIBUTE) ||
        scriptNode.parentNode !== commit.parentNode ||
        (output && output.parentNode !== commit.parentNode)
      )
        return resumeFault("Progressive carrier frames are not adjacent to their commit sentinel");

      const script = scriptNode;

      exactAttributes(script, ["type", FRAME_ATTRIBUTE, RESPONSE_ATTRIBUTE]);

      if (
        script.type !== "application/json" ||
        sequenceAttribute(script, FRAME_ATTRIBUTE) !== sequence ||
        responseAttribute(script) !== response ||
        (output && responseAttribute(output) !== response)
      )
        return resumeFault("Progressive carrier sequence or response scope conflicts");

      if (output) exactAttributes(output, [REGION_ATTRIBUTE, RESPONSE_ATTRIBUTE]);
      const text = scriptText(script, limits.maxFrameBytes);
      const frame = parseProgressiveFrame(text, limits.maxFrameBytes);

      if (frame.sequence !== sequence || frame.responseIdentity !== response)
        return resumeFault("Progressive carrier markers disagree with their frame payload");

      if (frame.kind === "boundary-terminal" && frame.outcome === "fulfilled") {
        if (!output || output.getAttribute(REGION_ATTRIBUTE) !== frame.boundary.key)
          return resumeFault("A fulfilled boundary frame has no matching native region template");
      } else if (
        frame.kind === "boundary-terminal" &&
        frame.outcome === "failed" &&
        frame.errorView
      ) {
        if (!output || output.getAttribute(REGION_ATTRIBUTE) !== frame.errorView.boundary.key)
          return resumeFault("A selected error view has no matching native region template");
      } else if (output)
        return resumeFault("A terminal without a selected output cannot carry a native region");

      if (frame.kind === "boundary-terminal" && frame.outcome === "fulfilled") {
        let retainedBytes = textBytes(script, limits.maxFrameBytes);

        for (const marker of [script, ...(output ? [output] : []), commit]) {
          const weight = markerWeight(marker);

          if (weight > limits.maxBoundaryBytes - retainedBytes)
            return resumeFault("A progressive terminal exceeded its finite boundary byte limit");

          retainedBytes += weight;
        }

        if (output) {
          const regionBytes = measureProgressiveRegion(
            output.content,
            limits,
            false,
          ).estimatedBytes;

          if (regionBytes > limits.maxBoundaryBytes - retainedBytes)
            return resumeFault("A progressive terminal exceeded its finite boundary byte limit");
        }
      }

      if ((queued.length + 1) * 96 > limits.maxQueuedBytes)
        return resumeFault("Progressive queued frames exceeded the bounded queue budget");

      if (queued.length >= limits.maxQueuedEvents)
        return resumeFault("Progressive queued frame count exceeded its finite limit");

      queued.push({
        text,
        region: output?.content,
        output,
        script,
        commit,
      });
      pairedCommits.add(commit);
    }
  };

  const onDomContentLoaded = (): void => {
    try {
      collectCommittedPairs();
      enforceQueuedLimit();
      eof = true;
      wake();
    } catch (error) {
      fail(error);
    }
  };

  const onAbort = (): void =>
    fail(signal?.reason ?? new RenderFault("cancelled", "Progressive resume was aborted"));

  try {
    addObserver(document);
    discover(document);
    collectCommittedPairs();
    enforceQueuedLimit();
  } catch (error) {
    fail(error);
  }

  if (!failureSet && !disposed) {
    document.addEventListener("DOMContentLoaded", onDomContentLoaded, { once: true });
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    if (!failureSet && !disposed && document.readyState !== "loading") onDomContentLoaded();
  }

  return {
    async consume(session) {
      if (consuming) return resumeFault("A progressive document has one frame consumer");
      consuming = true;
      attachedSession = session;

      try {
        while (true) {
          if (failureSet) throw failure;
          const record = queued.shift();

          if (record) {
            const text = record.text;

            if (text === undefined)
              resumeFault("A queued progressive carrier was already released");

            const region = record.region;

            activeRecord = record;

            try {
              await session.accept(text, region);
              if (failureSet) throw failure;
            } catch (error) {
              closeRecord(record);
              if (activeRecord === record) activeRecord = undefined;
              throw error;
            }

            closeRecord(record);
            if (activeRecord === record) activeRecord = undefined;
            enforceQueuedLimit();

            if (session.complete) {
              if (!eof) {
                await new Promise<void>((resolve) => waiters.push(resolve));
                continue;
              }

              if (queued.length || scripts.size || regions.size || commits.size)
                return resumeFault("Progressive carriers followed the complete marker");

              stopObservers();
              attachedSession = undefined;
              sessionAbortTask = undefined;
              return;
            }

            continue;
          }

          if (eof) {
            if (scripts.size || regions.size || commits.size)
              return resumeFault("The document ended with an uncommitted progressive carrier");

            await session.eof();
            attachedSession = undefined;
            sessionAbortTask = undefined;
            return;
          }

          await new Promise<void>((resolve) => waiters.push(resolve));
        }
      } catch (error) {
        fail(error);
        const firstFailure = failure;
        const secondaryFailures: unknown[] = [];

        if (!Object.is(error, firstFailure)) secondaryFailures.push(error);

        try {
          await abortSession(firstFailure);
        } catch (secondary) {
          if (!secondaryFailures.some((existing) => Object.is(existing, secondary)))
            secondaryFailures.push(secondary);
        }

        attachedSession = undefined;
        sessionAbortTask = undefined;

        if (secondaryFailures.length)
          throw new AggregateError(
            [firstFailure, ...secondaryFailures],
            "Progressive response and cleanup failed",
            {
              cause: firstFailure,
            },
          );

        throw firstFailure;
      }
    },
    dispose(reason?: unknown) {
      if (disposed) return;
      disposed = true;
      stopObservers();

      if (!failureSet) {
        failureSet = true;
        failure =
          arguments.length === 0
            ? new RenderFault("disposed", "Progressive document observation disposed")
            : reason;
      }

      abortSession(failure);
      releaseCarriers();
      wake();
    },
  };
}
