import type { Page } from "hesperia";

export default function LayoutPendingPage(props: Page.Props<{ queryParams: { term?: string } }>) {
  return (
    <output id="layout-pending-page">
      {props.params.id}|{props.queryParams().get("term") ?? "missing"}
    </output>
  );
}
