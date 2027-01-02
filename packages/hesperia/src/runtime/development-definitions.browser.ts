export function importDevelopmentDefinitions(definitionsURL: URL): Promise<unknown> {
  return import(definitionsURL.href);
}
