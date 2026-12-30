type NativeLinkMediaSetter = (this: HTMLLinkElement, value: string) => void;

export const applyCapturedSetter = Reflect.apply;
const capturedFunctionToString = Function.prototype.toString;

export const capturedLinkPrototype = globalThis.HTMLLinkElement?.prototype;
// Preserve the browser's platform accessor before application modules can replace it.
const linkSetter = capturedLinkPrototype
  ? Object.getOwnPropertyDescriptor(capturedLinkPrototype, "media")?.set
  : undefined;

export const capturedLinkMediaSetter =
  linkSetter && isPlatformAccessor(linkSetter) ? (linkSetter as NativeLinkMediaSetter) : undefined;

function platformGetter<T extends object, K extends keyof T>(prototype: T | undefined, key: K) {
  const get = prototype && Object.getOwnPropertyDescriptor(prototype, key)?.get;

  if (!get || !isPlatformAccessor(get)) return undefined;

  return (target: T): T[K] => applyCapturedSetter(get, target, []);
}

function isPlatformAccessor(accessor: unknown): boolean {
  if (typeof accessor !== "function") return false;

  try {
    const source = applyCapturedSetter(capturedFunctionToString, accessor, []) as string;

    return /^function\s*[^{]*\{\s*\[native code\]\s*\}$/.test(source);
  } catch {
    return false;
  }
}

const readSheet = platformGetter(capturedLinkPrototype, "sheet");
const readLinkMedia = platformGetter(capturedLinkPrototype, "media");
const readParent = platformGetter(globalThis.Node?.prototype, "parentNode");
const readDocument = platformGetter(globalThis.Node?.prototype, "ownerDocument");
const readHead = platformGetter(globalThis.Document?.prototype, "head");
const readOwner = platformGetter(globalThis.StyleSheet?.prototype, "ownerNode");
const readMedia = platformGetter(globalThis.StyleSheet?.prototype, "media");
const readText = platformGetter(globalThis.MediaList?.prototype, "mediaText");
const setter = globalThis.MediaList
  ? Object.getOwnPropertyDescriptor(MediaList.prototype, "mediaText")?.set
  : undefined;
const writeText = setter && isPlatformAccessor(setter) ? setter : undefined;

export function captureOwnedMedia(link: HTMLLinkElement, head: HTMLHeadElement) {
  if (
    !readSheet ||
    !readLinkMedia ||
    !readParent ||
    !readDocument ||
    !readHead ||
    !readOwner ||
    !readMedia ||
    !readText ||
    !writeText ||
    !capturedLinkMediaSetter
  )
    throw new TypeError("Native stylesheet media accessors are unavailable");

  const sheet = readSheet(link);
  const list = sheet && readMedia(sheet);
  const document = readDocument(head);
  const ownsSheet = () =>
    !!document &&
    readHead(document) === head &&
    readParent(link) === head &&
    readSheet(link) === sheet &&
    (!sheet || (readOwner(sheet) === link && readMedia(sheet) === list));
  const validate = () => {
    if (!ownsSheet()) throw new TypeError("The prepared stylesheet changed ownership");
  };

  validate();

  let previous: string | undefined;

  return {
    sheet,
    validate,
    prepare(media: string, ordinarySheet: StyleSheet | null) {
      validate();

      // An ordinary CSSOM transition can leave the attribute at the next target.
      // Reassigning that same attribute need not update the live stylesheet.
      if (ordinarySheet && sheet !== ordinarySheet)
        throw new TypeError("The ordinarily selected sheet was replaced");

      const reflected = readLinkMedia(link);
      const listWrite =
        list && sheet === ordinarySheet && reflected === media
          ? { receiver: list, setter: writeText }
          : undefined;

      return {
        listWrite,
        validate() {
          validate();

          if (readLinkMedia(link) !== reflected)
            throw new TypeError("The prepared link media changed");
        },
      };
    },
    write(media: string) {
      validate();

      // Writing link.media can restart loading and detach the very sheet we own.
      if (list) {
        previous = readText(list);
        applyCapturedSetter(writeText, list, [media]);
      } else {
        previous = readLinkMedia(link);
        applyCapturedSetter(capturedLinkMediaSetter, link, [media]);
      }

      validate();
    },
    restore() {
      if (previous === undefined) return;

      validate();

      if (list) {
        if (readText(list) !== previous) applyCapturedSetter(writeText, list, [previous]);
      } else if (readLinkMedia(link) !== previous)
        applyCapturedSetter(capturedLinkMediaSetter, link, [previous]);

      validate();
    },
  };
}
