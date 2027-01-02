import type { Component, Rendered } from "hesperia";
import Overview from "./packages.svg" with { type: "svg" };

export default function App(props: Component.Props<{ children: Rendered }>) {
  return (
    <html lang="en">
      <head>
        <title>Hesperia source atlas</title>
      </head>
      <body>
        <header>
          <a href="#files">
            <Overview width="148" />
            Explore 12 packages
          </a>
        </header>
        {props.children()}
      </body>
    </html>
  );
}
