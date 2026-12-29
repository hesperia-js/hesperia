import { createDataApplication, type AppConfiguration } from "hesperia";

export default {
  dataBinding: {
    application: createDataApplication(),
    security: () => ({ kind: "none" }),
  },
} satisfies AppConfiguration;
