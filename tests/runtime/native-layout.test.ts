import { expect, test } from "bun:test";
import {
  planTableLayout,
  type NativeLayoutPart,
} from "../../packages/hesperia/src/runtime/native-layout.ts";

function element(name: string) {
  return {
    kind: "element",
    source: { name },
    name,
    namespace: "http://www.w3.org/1999/xhtml",
  } as const;
}

function range(id: string, parts: readonly NativeLayoutPart[] = []) {
  return { kind: "range", source: { id }, revision: 0, parts } as const;
}

test("an empty keyed range reopens before the next range in the same implicit table body", () => {
  const first = element("tr");
  const last = element("tr");
  const pending = range("pending");
  const empty = range("slot", [pending]);
  const next = range("next", [last]);
  const marker = { kind: "comment", source: {}, value: "rows" } as const;

  const plan = planTableLayout("table", [first, marker, empty, next]);
  const token = plan.groups[0]?.token;

  expect(token?.kind).toBe("tbody");
  expect(plan.groups).toHaveLength(1);
  expect(plan.placements[1]?.groupToken).toBe(token);
  expect(plan.ranges[0]?.emptyPosition?.groupToken).toBe(token);
  expect(plan.ranges[0]?.emptyPosition?.before).toBe(next.source);
  expect(plan.ranges[1]?.parent).toBe(empty.source);
  expect(plan.ranges[1]?.emptyPosition?.before).toBe(next.source);

  const row = element("tr");
  const ready = { ...pending, revision: 1, parts: [row] };
  const updated = planTableLayout("table", [first, marker, { ...empty, parts: [ready] }, next]);

  expect(updated.groups).toHaveLength(1);
  expect(updated.placements[2]?.part).toBe(row);
  expect(updated.placements[3]?.part).toBe(last);
  expect(updated.ranges[1]?.source).toBe(pending.source);
  expect(updated.ranges[1]?.revision).toBe(1);
  expect(updated.ranges[1]?.segments[0]?.first).toBe(row.source);
  expect(updated.ranges[1]?.segments[0]?.last).toBe(row.source);
  expect(updated.ranges[1]?.emptyPosition).toBeUndefined();
  expect(plan.ranges[1]?.revision).toBe(0);
  expect(plan.ranges[1]?.emptyPosition?.before).toBe(next.source);
});

test("a range crossing an explicit table body keeps its row groups and insertion points distinct", () => {
  const first = element("tr");
  const second = element("tr");
  const explicit = element("tbody");
  const before = range("before");
  const between = range("between");
  const outer = range("outer", [before, first, between, explicit, second]);
  const plan = planTableLayout("table", [outer]);
  const [left, right] = plan.groups;
  const [projection, leading, trailing] = plan.ranges;

  expect(plan.groups).toHaveLength(2);
  expect(left?.token).not.toBe(right?.token);
  expect(projection?.segments).toHaveLength(3);
  expect(projection?.segments[0]?.groupToken).toBe(left?.token);
  expect(projection?.segments[1]?.groupToken).toBeNull();
  expect(projection?.segments[1]?.first).toBe(explicit.source);
  expect(projection?.segments[2]?.groupToken).toBe(right?.token);
  expect(leading?.emptyPosition?.groupToken).toBe(left?.token);
  expect(leading?.emptyPosition?.before).toBe(first.source);
  expect(trailing?.emptyPosition?.groupToken).toBe(left?.token);
  expect(trailing?.emptyPosition?.before).toBeNull();
});

test("a table range cannot reuse a row source or move a cell outside its row", () => {
  const row = element("tr");
  const cell = element("td");

  expect(() => planTableLayout("table", [row, range("copy", [{ ...row }])])).toThrow(
    "source reference cannot occur twice",
  );
  expect(() => planTableLayout("tbody", [range("cells", [cell])])).toThrow(
    "not admitted in this table context",
  );
  expect(planTableLayout("tr", [cell]).placements[0]?.part).toBe(cell);
});
