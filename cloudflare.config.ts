import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "golf-sim",
    compatibilityDate: "2026-12-01",
    entrypoint,
    assets: {
      notFoundHandling: "none",
      // API and pairing WebSocket go to the Worker; everything else is static.
      runWorkerFirst: ["/api/*", "/ws/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      DB: bindings.d1({ name: "golf-sim" }), // provisioned automatically on first deploy
    },
    exports: {
      // Pairing room: WebRTC signaling between the laptop and the phone, plus shot relay.
      Session: exports.durableObject({ storage: "sqlite" }),
    },
  },
});
