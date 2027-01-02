import { describe, expect, test } from "bun:test";
import { canonicalizeMountURL } from "../../packages/hosting/src/internal/mount.ts";
import {
  classifyBrowserStaticPath,
  snapshotBrowserStaticRouting,
} from "../../packages/hosting/src/static-routing.ts";

describe("canonicalizeMountURL", () => {
  test("normalizes the root and one trailing slash", () => {
    expect(canonicalizeMountURL("/")).toBe("/");

    expect(canonicalizeMountURL("/dashboard/")).toBe("/dashboard");

    expect(canonicalizeMountURL("/dashboard")).toBe("/dashboard");
  });

  test("saves raw Unicode in canonical URL form and is stable on re-entry", () => {
    const saved = canonicalizeMountURL("/café/影");

    expect(saved).toBe("/caf%C3%A9/%E5%BD%B1");

    expect(canonicalizeMountURL(saved)).toBe(saved);
  });

  test("accepts only canonical percent-encoded segments", () => {
    expect(canonicalizeMountURL("/team%20docs")).toBe("/team%20docs");

    expect(canonicalizeMountURL("/team%20docs/child")).toBe("/team%20docs/child");

    expect(canonicalizeMountURL("/team%20docs/")).toBe("/team%20docs");

    for (const path of ["/team%2fdocs", "/team%2Fdocs", "/team%2520docs", "/team%41"]) {
      expect(() => canonicalizeMountURL(path)).toThrow(TypeError);
    }
  });

  test("uses the browser pathname representation for path punctuation", () => {
    expect(canonicalizeMountURL("/@team/:scope+a")).toBe("/@team/:scope+a");

    expect(canonicalizeMountURL("/caret^name")).toBe("/caret%5Ename");

    expect(canonicalizeMountURL("/caret%5Ename")).toBe("/caret%5Ename");

    expect(() => canonicalizeMountURL("/%40team")).toThrow(TypeError);
  });

  test("rejects origins, delimiters, empty and traversal segments", () => {
    for (const path of [
      "dashboard",
      "//other.example/dashboard",
      "https://other.example/dashboard",
      "/dashboard?x=1",
      "/dashboard#fragment",
      "/dashboard\\child",
      "/dashboard//child",
      "/dashboard/.",
      "/dashboard/..",
      "/dashboard/%2E",
      "/dashboard/%2E%2E",
      "/dashboard/%2Fchild",
      "/dashboard/%5Cchild",
      "/dashboard/%3Fchild",
      "/dashboard/%23child",
      "/dashboard/%25child",
      "/dashboard/%",
      "/dashboard/%C0%AF",
      "/dashboard/\u0000child",
      "/dashboard/\ud800",
    ]) {
      expect(() => canonicalizeMountURL(path)).toThrow(TypeError);
    }
  });
});

test("mounted parameterized pages preserve branch, precedence and decoded segment boundaries", () => {
  const accounts = { kind: "static", value: "accounts" };
  const notes = { kind: "static", value: "notes" };
  const page = { kind: "param", value: "id" };
  const policy = {
    version: 1,
    kind: "browser-static-routing",
    mountURL: "/app",
    pages: [
      { id: "root", pattern: "/", segments: [] },
      { id: "accounts", pattern: "/accounts", segments: [accounts] },
      { id: "note", pattern: "/accounts/notes/:id", segments: [accounts, notes, page] },
      {
        id: "new",
        pattern: "/accounts/notes/new",
        segments: [accounts, notes, { kind: "static", value: "new" }],
      },
      {
        id: "file",
        pattern: "/accounts/files/*",
        segments: [accounts, { kind: "static", value: "files" }, { kind: "rest", value: "path" }],
      },
    ],
    publicFiles: ["/accounts/notes/icon.png"],
    outcomes: { page: 200, missingPage: 404, missingManaged: 404 },
  };
  const captured = snapshotBrowserStaticRouting(policy);
  const resolve = (path: string, routing = captured) =>
    classifyBrowserStaticPath(routing, new URL(`https://example.test/app${path}`));
  const hit = (routeId: string) => ({ kind: "page", routeId, status: 200 }) as const;
  const missing = { kind: "missing-page", status: 404 } as const;

  expect(resolve("/")).toStrictEqual(hit("root"));
  expect(resolve("/accounts/")).toStrictEqual(hit("accounts"));
  expect(resolve("/accounts/notes/new?draft=1")).toStrictEqual(hit("new"));
  expect(resolve("/accounts/notes/42")).toStrictEqual(hit("note"));
  expect(resolve("/accounts/%6Eotes/a%2Fb")).toStrictEqual(hit("note"));
  expect(resolve("/accounts/files/a/b/")).toStrictEqual(hit("file"));
  expect(resolve("/accounts/notes/icon.png")).toStrictEqual({
    kind: "public",
    urlPath: "/accounts/notes/icon.png",
  });
  expect(resolve("/other/notes/42")).toStrictEqual(missing);
  expect(resolve("/accounts/unknown/42")).toStrictEqual(missing);
  expect(resolve("/accounts/notes/%")).toStrictEqual(missing);

  const fallback = snapshotBrowserStaticRouting({
    ...policy,
    pages: [
      ...policy.pages,
      { id: "account", pattern: "/accounts/:id", segments: [accounts, page] },
    ],
  });

  expect(resolve("/accounts/unknown", fallback)).toStrictEqual(hit("account"));
});
