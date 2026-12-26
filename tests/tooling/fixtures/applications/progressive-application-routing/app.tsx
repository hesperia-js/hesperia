import { AsyncBoundary, type Component, type Rendered } from "hesperia";
import { apiB } from "./api";

const nativeStandardsTitle = "Progressive <route> & adoption";
const nativeStandardsStyle = "#native-standards { --source: <style>&native; }";
const nativeStandardsJson = '{"payload":"<script>&native"}';

async function LayoutSibling() {
  const message = await apiB.message("layout-sibling");

  return <output id="layout-sibling-result">{message().message}</output>;
}

function LayoutSiblingLoading() {
  return <output id="layout-sibling-loading">Waiting for the layout sibling</output>;
}

export default function App(props: Component.Props<{ children: Rendered }>) {
  const renderOrigin = typeof window === "undefined" ? "server" : "browser";

  return (
    <html>
      <head>
        <title id="native-standards-title">
          {"Authored prefix:"}
          {nativeStandardsTitle}
        </title>
        <meta id="native-literal-meta" name="native-literal" content="preserved" />
        <link
          id="native-literal-link"
          rel="alternate"
          href="/native-literal.json"
          type="application/json"
        />
        <style id="native-standards-style">{nativeStandardsStyle}</style>
        <script id="native-standards-json" type="application/json">
          {nativeStandardsJson}
        </script>
      </head>
      <body>
        <output id="application-render-origin">{renderOrigin}</output>
        <nav>
          <a id="shared-link" href="/shared">
            Shared graph case
          </a>
          <a id="pending-link" href="/pending/route-42?term=retained">
            Pending route input case
          </a>
          <a id="layout-pending-link" href="/layout-pending/route-73?term=kept">
            Pending layout case
          </a>
        </nav>
        {props.children()}
        <AsyncBoundary fallback={<LayoutSiblingLoading />}>
          <LayoutSibling />
        </AsyncBoundary>
      </body>
    </html>
  );
}
