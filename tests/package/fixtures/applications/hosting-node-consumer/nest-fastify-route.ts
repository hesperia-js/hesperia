import { route } from "hesperia/routing";

export default route({
  headers: { Connection: "keep-alive", "X-Route-Control": "retained" },
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "required",
  },
});
