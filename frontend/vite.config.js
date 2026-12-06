import { defineConfig } from "vite";
const proxy = Object.fromEntries(
  ["registry", "seating", "marking", "results", "sim"].map((service, i) => [
    "/api/" + service + "/",
    {
      target: "http://127.0.0.1:" + (4101 + i),
      rewrite: (path) => path.slice(5 + service.length),
    },
  ]),
);
export default defineConfig({
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
});
