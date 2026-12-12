import {
  registerModuleImport,
  bootstrapApplication
} from "./main-ef2fwypq.js";

// hesperia-generated:/tmp/hesperia-v1-capture-neutral-r2/project/.hesperia/generated/startup.js
async function start(mountPath, generatedAssets, modulePreloads) {
  await bootstrapApplication(window, {
    configuration: () => ({}),
    shell: () => registerModuleImport((() => {
      try {
        const __hesperiaImportSource = "hesperia-app-shell";
        return __hesperiaImportSource === "hesperia-app-shell" ? import("./da8a8138a607cbf5-swf2nk89.js") : (async () => {
          throw new TypeError("Dynamic import source escaped its finite target set.");
        })();
      } catch (__hesperiaImportError) {
        return (async () => {
          throw __hesperiaImportError;
        })();
      }
    })()).then((module) => module.default),
    routes: () => registerModuleImport((() => {
      try {
        const __hesperiaImportSource_1 = "hesperia-app-routes";
        return __hesperiaImportSource_1 === "hesperia-app-routes" ? import("./route-table-8jxwdfej.js") : (async () => {
          throw new TypeError("Dynamic import source escaped its finite target set.");
        })();
      } catch (__hesperiaImportError_1) {
        return (async () => {
          throw __hesperiaImportError_1;
        })();
      }
    })()).then((module) => module.default)
  }, {
    mountPath,
    generatedAssets,
    modulePreloads
  });
}
export {
  start
};

//# debugId=0F4E9712C748DDE164756E2164756E21
//# sourceMappingURL=main-br18z6vd.js.map
