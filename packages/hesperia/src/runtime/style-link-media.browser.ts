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
