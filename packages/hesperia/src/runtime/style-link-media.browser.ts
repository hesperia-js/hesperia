type NativeLinkMediaSetter = (this: HTMLLinkElement, value: string) => void;

export const applyCapturedSetter = Reflect.apply;
const capturedFunctionToString = Function.prototype.toString;

export const capturedLinkPrototype = globalThis.HTMLLinkElement?.prototype;
// Preserve the browser's platform accessor before application modules can replace it.
export const capturedLinkMediaSetter = (() => {
  const setter = capturedLinkPrototype
    ? Object.getOwnPropertyDescriptor(capturedLinkPrototype, "media")?.set
    : undefined;

  if (!setter) return undefined;

  try {
    const source = applyCapturedSetter(capturedFunctionToString, setter, []) as string;

    return /\{\s*\[native code\]\s*\}/.test(source) ? (setter as NativeLinkMediaSetter) : undefined;
  } catch {
    return undefined;
  }
})();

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

const writeLinkMedia = isPlatformAccessor(capturedLinkMediaSetter)
  ? capturedLinkMediaSetter
  : undefined;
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

export function captureOrdinaryMedia(link: HTMLLinkElement, head: HTMLHeadElement) {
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
    !writeLinkMedia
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

  let previousLink: string | undefined;
  let previousList: string | null = null;

  return {
    sheet,
    validate,
    write(media: string) {
      validate();
      previousLink = readLinkMedia(link);
      previousList = list && readText(list);
      applyCapturedSetter(writeLinkMedia, link, [media]);

      validate();

      if (!list) return;

      if (readText(list) !== media) applyCapturedSetter(writeText, list, [media]);

      validate();
    },
    restore() {
      if (previousLink === undefined) return;

      validate();

      if (readLinkMedia(link) !== previousLink)
        applyCapturedSetter(writeLinkMedia, link, [previousLink]);

      validate();

      if (list && previousList !== null && readText(list) !== previousList)
        applyCapturedSetter(writeText, list, [previousList]);

      validate();
    },
  };
}
