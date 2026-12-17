import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return (
    <html lang="en">
      <head>
        <title>Installed Express host</title>
      </head>
      <body>{props.children()}</body>
    </html>
  );
}
