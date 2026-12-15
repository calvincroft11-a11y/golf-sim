import { networkInterfaces } from "node:os";
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import basicSsl from "@vitejs/plugin-basic-ssl";

// `npm run dev:https` serves over a self-signed certificate so an iPhone on the
// same Wi-Fi can open the camera page (iOS only grants camera access on HTTPS).
const https = process.env.HTTPS === "1";

/** The laptop's Wi-Fi address, so the pairing QR code works during local dev. */
function lanHost(): string {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254")) return a.address;
  }
  return "";
}

export default defineConfig(({ command }) => ({
  plugins: [cloudflare(), ...(https ? [basicSsl()] : [])],
  define: { __LAN_HOST__: JSON.stringify(command === "serve" ? lanHost() : "") },
  environments: {
    // two pages: the laptop dashboard and the phone camera
    client: { build: { chunkSizeWarningLimit: 600, rollupOptions: { input: { index: "index.html", phone: "phone.html" } } } },
  },
}));
