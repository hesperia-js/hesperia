import { route } from "hesperia/routing";
import { browserGuard } from "./guard-helper.ts";

export default route({
  guard: browserGuard,
  headers: { "x-route-root": "root" },
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "required",
  },
  load: async () => ({ marker: "safe" }),
});
