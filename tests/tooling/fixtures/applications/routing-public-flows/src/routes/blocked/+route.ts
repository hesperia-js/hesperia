import { route } from "hesperia/routing";

console.log("SERVER_BLOCKED_LOAD");
const guard = () => false;

export default route({ guard });
