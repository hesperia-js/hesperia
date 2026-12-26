/**
 * Declare a Connect-backed Channel using an application-provided transport.
 * The selected transport must support the method in the browser environment.
 */
export { nativeGrpcChannel as browserGrpcChannel } from "./native-channel.ts";
export type { NativeGrpcChannelOptions as BrowserGrpcChannelOptions } from "./native-channel.ts";
