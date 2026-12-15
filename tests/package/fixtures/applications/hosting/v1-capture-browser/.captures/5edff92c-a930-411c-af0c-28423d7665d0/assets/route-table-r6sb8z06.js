import {
  registerModuleImport
} from "./main-ef2fwypq.js";

// hesperia-generated:/tmp/hesperia-v1-capture-neutral-r2/project/.hesperia/generated/route-table.js
var node1 = {
  id: "/early",
  pattern: "/early",
  segments: [{
    kind: "static",
    value: "early"
  }],
  files: { page: {
    filename: "src/routes/early/+page.tsx",
    load: () => registerModuleImport((() => {
      try {
        const __hesperiaImportSource = "hesperia-route-module:0";
        return __hesperiaImportSource === "hesperia-route-module:0" ? import("./356eb5b14ed2a3fb-sjmy6r45.js") : (async () => {
          throw new TypeError("Dynamic import source escaped its finite target set.");
        })();
      } catch (__hesperiaImportError) {
        return (async () => {
          throw __hesperiaImportError;
        })();
      }
    })()).then((module) => module.default)
  } },
  children: [],
  viewStyles: { page: {
    destination: '["route","/early","page","destination",null]',
    loading: '["route","/early","page","loading",null]',
    errors: []
  } }
};
var node0 = {
  id: "/",
  pattern: "/",
  segments: [],
  files: {
    page: {
      filename: "src/routes/+page.tsx",
      load: () => registerModuleImport((() => {
        try {
          const __hesperiaImportSource_1 = "hesperia-route-module:1";
          return __hesperiaImportSource_1 === "hesperia-route-module:1" ? import("./633d77984db22924-a2kmadqw.js") : (async () => {
            throw new TypeError("Dynamic import source escaped its finite target set.");
          })();
        } catch (__hesperiaImportError_1) {
          return (async () => {
            throw __hesperiaImportError_1;
          })();
        }
      })()).then((module) => module.default)
    },
    guard: {
      filename: "/assets/routes/guard-a5weq2wk.js",
      load: () => registerModuleImport((() => {
        try {
          const __hesperiaImportSource_2 = "./routes/guard-a5weq2wk.js";
          return __hesperiaImportSource_2 === "./routes/guard-a5weq2wk.js" ? import("./routes/guard-a5weq2wk.js") : (async () => {
            throw new TypeError("Dynamic import source escaped its finite target set.");
          })();
        } catch (__hesperiaImportError_2) {
          return (async () => {
            throw __hesperiaImportError_2;
          })();
        }
      })())
    }
  },
  children: [node1],
  viewStyles: { page: {
    destination: '["route","/","page","destination",null]',
    loading: '["route","/","page","loading",null]',
    errors: []
  } }
};
var routeTable = {
  version: 1,
  root: node0,
  routes: [node1, node0]
};
var route_table_default = routeTable;
export {
  route_table_default as default,
  routeTable
};

//# debugId=89D095A2540D742064756E2164756E21
//# sourceMappingURL=route-table-r6sb8z06.js.map
