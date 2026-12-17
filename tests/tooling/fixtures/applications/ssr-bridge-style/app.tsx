import type { Component, Rendered } from "hesperia";

export default function App(props: Component.Props<{ children: Rendered }>) {
  return (
    <html lang="en">
      <head>
        <title>Native development SSR</title>
      </head>
      <body>{props.children()}</body>
    </html>
  );
}
