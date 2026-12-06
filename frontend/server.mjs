import http from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
const root = resolve("dist");
const services = new Set(["registry", "seating", "marking", "results", "sim"]);
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://portal");
      const [, api, name] = url.pathname.split("/");
      if (api === "api") {
        if (!services.has(name)) {
          res.writeHead(404).end();
          return;
        }
        const path = url.pathname.slice(5 + name.length) + url.search;
        const upstream = http.request(
          {
            hostname: name,
            port: 4100,
            path,
            method: req.method,
            headers: { ...req.headers, host: name + ":4100" },
          },
          (response) => {
            res.writeHead(response.statusCode, response.headers);
            response.on("error", () => res.destroy());
            response.pipe(res);
          },
        );
        upstream.on("error", () => {
          if (!res.headersSent) res.writeHead(502);
          res.end("Service temporarily unavailable");
        });
        res.on("close", () => upstream.destroy());
        req.pipe(upstream);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      const file = resolve(
        root,
        "." +
          decodeURIComponent(
            url.pathname === "/" ? "/index.html" : url.pathname,
          ),
      );
      if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
      });
      if (req.method === "HEAD") res.end();
      else
        createReadStream(file)
          .on("error", () => res.destroy())
          .pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  })
  .listen(8080, "0.0.0.0");
