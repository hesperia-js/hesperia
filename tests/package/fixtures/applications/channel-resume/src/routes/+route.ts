import { route } from "hesperia/routing";

export default route({
  render: {
    clientRender: "required",
    ssr: "required",
    stream: "required",
    ssg: "forbidden",
    hydration: "required",
  },
});
