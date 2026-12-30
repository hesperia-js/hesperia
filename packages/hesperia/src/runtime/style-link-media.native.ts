type NativeLinkMediaSetter = (this: HTMLLinkElement, value: string) => void;

export const applyCapturedSetter = Reflect.apply;
export const capturedLinkPrototype: HTMLLinkElement | undefined = undefined;
export const capturedLinkMediaSetter: NativeLinkMediaSetter | undefined = undefined;
export const captureOrdinaryMedia:
  | typeof import("./style-link-media.browser.ts").captureOrdinaryMedia
  | undefined = undefined;
