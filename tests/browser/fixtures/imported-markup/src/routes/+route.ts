import { route } from "hesperia/routing";

const guard = () => true;

export default route({
  guard,
  render: {
    clientRender: "required",
    ssr: "forbidden",
    stream: "forbidden",
    ssg: "forbidden",
    hydration: "forbidden",
  },
});
