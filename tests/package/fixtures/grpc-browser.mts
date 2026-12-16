import { create } from "@bufbuild/protobuf";
import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { browserGrpcChannel } from "@hesperia/grpc/browser";
import { createGraph, defineContract } from "aeolia";
import { createDataApplication, createDataSecurityPartition } from "hesperia";
import { withAeolia } from "hesperia/aeolia";
import { bindImported, defineComponent, mount, RenderFault, text } from "hesperia/runtime";
import { ServiceAll } from "../../data/fixtures/grpc/service-all_pb.js";

function timeLimit(milliseconds: number) {
  const deadline = performance.now() + milliseconds;

  return async <T,>(work: PromiseLike<T>, phase: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Timed out during ${phase}`)),
            Math.max(0, deadline - performance.now()),
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}

export async function exercise() {
  const wait = timeLimit(6_000);
  const chats: string[] = [];
  const calls: AbortSignal[] = [];
  let chatHandlers = 0;
  const uploads: string[] = [];
  let finishChat!: (aborted: boolean) => void;
  const chatClosed = new Promise<boolean>((resolve) => {
    finishChat = resolve;
  });
  let allowUpload!: () => void;
  let uploadEntered!: () => void;
  const uploadAdmitted = new Promise<void>((resolve) => {
    allowUpload = resolve;
  });
  const uploadAtTransport = new Promise<void>((resolve) => {
    uploadEntered = resolve;
  });
  let resumeRead!: () => void;
  const readingAgain = new Promise<void>((resolve) => {
    resumeRead = resolve;
  });
  const transport = createRouterTransport((router) => {
    router.rpc(ServiceAll.method.bidi, async function* (requests, context) {
      chatHandlers++;

      try {
        for await (const request of requests) {
          chats.push(request.value);

          yield { value: request.value.length };

          // Close the panel while the service is waiting for the next request.
          if (chats.length === 2) resumeRead();
        }
      } finally {
        finishChat(context.signal.aborted);
      }
    });

    router.rpc(ServiceAll.method.clientStream, async (requests) => {
      let size = 0;

      for await (const request of requests) {
        uploads.push(request.value);
        size += request.value.length;
      }

      return { value: size };
    });
  });
  const contract = defineContract({
    namespace: "browser-grpc",
    operations: {
      chat: browserGrpcChannel(ServiceAll.method.bidi, {
        transport,
        key: () => "chat",
        nativeOptions(_opening, { abortSignal }) {
          calls.push(abortSignal);

          return undefined;
        },
      }),
      upload: browserGrpcChannel(ServiceAll.method.clientStream, {
        transport: {
          unary: (...args) => transport.unary(...args),
          stream: async (...args) => {
            uploadEntered();
            await uploadAdmitted;
            return transport.stream(...args);
          },
        },
        key: () => "upload",
        maxPendingSends: 1,
        sendTimeoutMs: 1_000,
      }),
    },
  });
  const graph = createGraph({ contract });
  const imported = withAeolia(graph, contract);
  const application = createDataApplication();
  const partition = createDataSecurityPartition();
  const failures: unknown[] = [];
  const bindings: {
    chat?: ReturnType<typeof imported.chat>;
    peer?: ReturnType<typeof imported.chat>;
    upload?: ReturnType<typeof imported.upload>;
  } = {};
  const chatPanel = (slot: "chat" | "peer") =>
    defineComponent((owner) => {
      const api = bindImported(owner, imported) as typeof imported;
      const chat = api.chat();

      bindings[slot] = chat;

      return text(owner, () => chat.value()?.value ?? "waiting");
    });
  const Upload = defineComponent((owner) => {
    const api = bindImported(owner, imported) as typeof imported;

    bindings.upload = api.upload();

    return text(owner, () => "upload");
  });
  const panel = document.getElementById("chat")!;
  const peerPanel = document.getElementById("peer")!;
  const rendered: string[] = [];
  const mountChat = (element: HTMLElement, slot: "chat" | "peer") =>
    mount(
      element,
      chatPanel(slot),
      {},
      {
        dataBinding: { application, security: () => ({ kind: "none" }) },
        onError: (cause) => failures.push(cause),
      },
    );
  const closed = new ConnectError("Chat panel closed", Code.Canceled);
  let peerRoot: ReturnType<typeof mount> | undefined;
  let chatRoot: ReturnType<typeof mount> | undefined;
  let uploadRoot: ReturnType<typeof mount> | undefined;
  let result;

  try {
    peerRoot = mountChat(peerPanel, "peer");
    chatRoot = mountChat(panel, "chat");
    uploadRoot = mount(
      document.getElementById("upload")!,
      Upload,
      {},
      {
        dataBinding: { application, security: () => ({ kind: "partition", partition }) },
        onError: (cause) => failures.push(cause),
      },
    );

    await wait(
      Promise.all([peerRoot.settled(), chatRoot.settled(), uploadRoot.settled()]),
      "mount",
    );

    const { chat, peer, upload } = bindings;

    if (!chat || !peer || !upload) throw new Error("The browser failed to mount all Channels");

    const outcomes = [peer, chat].map((view) =>
      Promise.resolve(view).then(
        () => false,
        (reason: unknown) => reason === closed,
      ),
    );
    const textNode = (element: HTMLElement) =>
      Array.from(element.childNodes).find((child) => child.nodeType === Node.TEXT_NODE);
    const node = textNode(panel);
    const peerNode = textNode(peerPanel);

    if (!node || !peerNode) throw new Error("Missing mounted chat text");

    rendered.push(panel.textContent ?? "");

    await wait(uploadAtTransport, "upload transport admission");

    const started = performance.now();
    const pending = upload.send(create(ServiceAll.method.clientStream.input, { value: "expired" }));
    const rejection = pending.then(
      () => {
        throw new Error("Upload completed before the transport read its input");
      },
      (cause: unknown) => cause,
    );
    let overflow: unknown;

    try {
      const extra = upload.send(
        create(ServiceAll.method.clientStream.input, { value: "overflow" }),
      );

      void extra.then(undefined, () => undefined);
    } catch (cause) {
      overflow = cause;
    }

    if (!(overflow instanceof TypeError) || !overflow.message.includes("capacity is exhausted"))
      throw new Error("The occupied upload slot admitted a second send", { cause: overflow });

    const cancelledWaiter = new AbortController();
    const waiterReason = new Error("The caller stopped waiting for upload capacity");
    let otherReleased = false;
    const otherWaiter = upload.waitForCapacity().then(() => {
      otherReleased = true;

      if (!pending.signal.aborted)
        throw new Error("The surviving waiter saw capacity before the held send expired");
    });
    const cancelledOutcome = upload.waitForCapacity({ signal: cancelledWaiter.signal }).then(
      () => ({ kind: "fulfilled" as const }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    );

    void otherWaiter.catch(() => undefined);
    cancelledWaiter.abort(waiterReason);

    const waiterOutcome = await wait(cancelledOutcome, "cancelled upload capacity waiter");

    if (waiterOutcome.kind !== "rejected" || waiterOutcome.cause !== waiterReason)
      throw new Error("The cancelled capacity waiter did not preserve the caller's reason");

    if (otherReleased || pending.signal.aborted)
      throw new Error("Cancelling one waiter disturbed the held send or the other capacity waiter");

    const cause = await wait(rejection, "configured upload send deadline");

    if (
      !pending.signal.aborted ||
      cause !== pending.signal.reason ||
      !(cause instanceof DOMException) ||
      cause.name !== "TimeoutError" ||
      cause.message !== "Channel send deadline expired" ||
      performance.now() - started >= 10_000
    )
      throw new Error("The original send did not expire before the built-in deadline", { cause });

    await wait(otherWaiter, "surviving upload capacity waiter after expiry");
    await wait(upload.waitForCapacity(), "upload capacity after expiry");
    allowUpload();

    await wait(
      upload.send(create(ServiceAll.method.clientStream.input, { value: "one" })),
      "first upload",
    );

    const sendAndRender = async (
      sender: ReturnType<typeof imported.chat>,
      value: string,
      expected: string,
      targets: ChildNode[],
    ) => {
      let observer: MutationObserver | undefined;
      const updated = new Promise<void>((resolve) => {
        observer = new MutationObserver(() => {
          if (targets.every((target) => target.textContent === expected)) resolve();
        });

        for (const target of targets) observer.observe(target, { characterData: true });
      });

      try {
        await wait(sender.send(create(ServiceAll.method.bidi.input, { value })), "chat send");
        await wait(updated, "render " + value);
      } finally {
        observer?.disconnect();
      }

      if (node.parentNode !== panel) throw new Error("Chat rendering replaced the text node");

      rendered.push(panel.textContent ?? "");
    };

    await sendAndRender(peer, "hi", "2", [peerNode, node]);

    if (peerNode.parentNode !== peerPanel) throw new Error("Peer rendering replaced the text node");

    const peerText = peerPanel.textContent;

    await wait(peerRoot.dispose(new ConnectError("Peer closed", Code.Canceled)), "peer disposal");
    peerRoot = undefined;

    if (calls.length !== 1 || calls[0]!.aborted)
      throw new Error("Closing the first panel interrupted the shared chat");

    try {
      await wait(peer.send(create(ServiceAll.method.bidi.input, { value: "stale" })), "stale send");

      throw new Error("A disposed panel sent another message");
    } catch (cause) {
      if (!(cause instanceof RenderFault && cause.kind === "disposed")) throw cause;
    }

    await sendAndRender(chat, "hello", "5", [node]);
    await wait(readingAgain, "service input");
    await wait(chatRoot.dispose(closed), "chat disposal");
    chatRoot = undefined;

    const cancelled = await wait(Promise.all(outcomes), "chat cancellation");
    const aborted = await wait(chatClosed, "chat handler cleanup");

    await wait(
      upload.send(create(ServiceAll.method.clientStream.input, { value: "three" })),
      "second upload",
    );
    await wait(upload.finish(), "finish upload");

    const response = await wait(upload, "upload response");

    result = { chats, uploads, rendered, peerText, cancelled, aborted, size: response.value };
  } catch (cause) {
    failures.push(cause);
  }

  allowUpload();
  const cleanup = timeLimit(2_000);

  for (const root of [peerRoot, chatRoot, uploadRoot]) {
    try {
      if (root) await cleanup(root.dispose(), "owner cleanup");
    } catch (cause) {
      failures.push(cause);
    }
  }

  try {
    await cleanup(graph.retire(), "Graph retirement");
  } catch (cause) {
    failures.push(cause);
  }

  if (failures.length)
    throw new AggregateError(
      failures,
      "Browser Channel failure: " + failures.map(String).join(", "),
    );

  return {
    ...result,
    chatHandlers,
    cancelledByLastPanel: calls.length === 1 && calls[0]!.reason === closed,
  };
}
