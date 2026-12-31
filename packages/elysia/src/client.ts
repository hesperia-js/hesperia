import { routes } from "hesperia:plugin/elysia/app-routes";
import { effects } from "hesperia:plugin/elysia/app-effects";
import * as compilerRuntime from "hesperia/internal/compiler-runtime";
import { createElysiaHttpApi, createElysiaProviderHttpApi } from "./http-adapter.ts";
import type {
  ElysiaHttpApi,
  ElysiaValidationApi,
  ElysiaValidationOptions,
} from "./http-adapter.ts";

/** @internal The configured project supplies the checked server route tree. */
export interface ConfiguredElysiaAppAssociation {}

type ConfiguredRoutes = ConfiguredElysiaAppAssociation extends { readonly routes: infer Routes }
  ? Routes
  : never;

type RequireRouteAssociation<Defaults> = keyof Defaults extends never
  ? unknown
  : [ConfiguredRoutes] extends [never]
    ? { readonly "Configure @hesperia/elysia in hesperia.config.ts to infer route defaults": never }
    : unknown;

/**
 * Adapt a native Eden client for the Elysia App configured by the
 * `@hesperia/elysia` project plugin.
 *
 * Call this with an Eden Treaty value whose checked `App` type resolves to the
 * configured server export. The returned graph is shared by this API instance;
 * multiple calls create independent graphs over the same checked route facts.
 * Hesperia's compiler validates the association and supplies browser-safe route
 * metadata and configured browser-safe effect selectors. The server App is
 * analyzed for types and is never executed during compilation.
 *
 * @param client - Native Eden client created for the configured Elysia App.
 * @param options - Optional per-route validation defaults. Supplying
 *   `{ validation: {} }` enables per-call schema overrides without defaults.
 * @returns A Treaty-shaped API whose data members are projected to each
 *   consuming component owner.
 * @throws {TypeError} If the checked route metadata contains duplicate routes
 *   or an HTTP `SUBSCRIBE` route, which Eden reserves for WebSocket transport,
 *   or an effect declaration contains invalid route references. Validation
 *   defaults that do not match the checked route tree, or that require a newer
 *   Hesperia runtime, also throw.
 */
export function withAeolia<Client extends object>(client: Client): ElysiaHttpApi<Client>;
export function withAeolia<Client extends object, const Defaults extends object>(
  client: Client,
  options: ElysiaValidationOptions<Client, Defaults> & RequireRouteAssociation<NoInfer<Defaults>>,
): ElysiaValidationApi<Client, Defaults, ConfiguredRoutes>;
export function withAeolia<Client extends object>(
  client: Client,
  options?: { readonly validation: unknown },
): object {
  if (arguments.length === 2) return createElysiaHttpApi(client, routes, effects, options);

  if (arguments.length !== 1) return createElysiaHttpApi(client, routes, effects);

  const mark: Parameters<typeof createElysiaProviderHttpApi>[3] | undefined = Reflect.get(
    compilerRuntime,
    "markOwnedProviderProjectionV2",
  );

  return typeof mark === "function"
    ? createElysiaProviderHttpApi(client, routes, effects, mark)
    : createElysiaHttpApi(client, routes, effects);
}

export type {
  ElysiaHttpApi,
  ElysiaValidationApi,
  ElysiaValidationOptions,
  ElysiaValidationTree,
} from "./http-adapter.ts";
export { pathParameters } from "./http-adapter.ts";
