import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "required",
  },
});
