import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function writeBrowserStaticPage(
  root: string,
  page = "export default function Page() { return null; }\n",
): Promise<void> {
  const routes = join(root, "src/routes");

  await mkdir(routes, { recursive: true });
  await writeFile(join(routes, "+page.tsx"), page);
  await writeFile(
    join(routes, "+route.ts"),
    `import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
`,
  );
}
