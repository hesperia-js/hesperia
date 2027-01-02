import { createDataApplication, type AppConfiguration } from "hesperia";

export default {
  dataBinding: {
    application: createDataApplication(),
    security: () => ({ kind: "none" }),
    attach(control) {
      if (typeof window === "undefined") return;

      const marker = document.documentElement.dataset;
      const revoke = () => {
        control.revoke(new DOMException("Fixture data scope ended", "AbortError"));
        marker.channelScope = "revoked";
      };
      const end = () => {
        marker.channelScope = "root-ended";
      };

      marker.channelScope = "attached";
      window.addEventListener("channel-revoke-scope", revoke, { once: true });
      control.signal.addEventListener("abort", end, { once: true });

      return () => {
        window.removeEventListener("channel-revoke-scope", revoke);
        control.signal.removeEventListener("abort", end);
      };
    },
  },
} satisfies AppConfiguration;
