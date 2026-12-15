import { redirect, route } from "hesperia/routing";

console.log("SERVER_REDIRECT_LOAD");
const guard = () => redirect("/after");

export default route({ guard });
