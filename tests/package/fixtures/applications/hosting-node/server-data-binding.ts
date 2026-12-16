import { createDataApplication, type DataBindingBootstrap } from "hesperia";

const application = createDataApplication();
const controlHeader = "x-hesperia-supplier-control";
const originalMethodHeader = "x-hesperia-original-method";
const originalUrlHeader = "x-hesperia-original-url";
const releaseHeader = "x-hesperia-supplier-release";
const releaseBody = "hesperia-supplier-release-confirmed";
const progressBody = "hesperia-supplier-progress-confirmed";

function controlOrigin(request: Request): URL | undefined {
  const value = request.headers.get(controlHeader);

  if (value === null) return undefined;

  const origin = new URL(value);

  if (
    origin.protocol !== "http:" ||
    origin.hostname !== "127.0.0.1" ||
    origin.username !== "" ||
    origin.password !== "" ||
    origin.pathname !== "/" ||
    origin.search !== "" ||
    origin.hash !== "" ||
    !Number.isInteger(Number(origin.port)) ||
    Number(origin.port) < 1 ||
    Number(origin.port) > 65535 ||
    origin.origin !== value
  )
    throw new TypeError("The supplier control must use an exact loopback HTTP origin");

  return origin;
}

export async function dataBindingForRequest(request: Request): Promise<DataBindingBootstrap> {
  const origin = controlOrigin(request);

  if (origin) {
    const headers = {
      [originalMethodHeader]: request.method,
      [originalUrlHeader]: request.url,
    };
    const heldResponse = await fetch(new URL("/supplier/hold", origin), {
      method: "POST",
      headers,
    });

    if (!heldResponse.ok)
      throw new Error(`The supplier hold endpoint returned ${heldResponse.status}`);

    const releasedBody = await heldResponse.text();

    if (releasedBody !== releaseBody)
      throw new Error("The supplier hold endpoint returned an unexpected release body");

    const progressResponse = await fetch(new URL("/supplier/returned", origin), {
      method: "POST",
      headers: {
        ...headers,
        [releaseHeader]: releasedBody,
      },
    });

    if (!progressResponse.ok)
      throw new Error(`The supplier progress endpoint returned ${progressResponse.status}`);

    const confirmedBody = await progressResponse.text();

    if (confirmedBody !== progressBody)
      throw new Error("The supplier progress endpoint returned an unexpected confirmation body");
  }

  return { application, security: () => ({ kind: "none" }) };
}
