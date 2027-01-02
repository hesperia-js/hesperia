export function importDevelopmentDefinitions(_definitionsURL: URL): Promise<unknown> {
  throw new TypeError("Development definitions can only be imported by the browser");
}
