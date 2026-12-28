import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const authoringApiOrigin = process.env.AUTHORING_API_ORIGIN || "http://127.0.0.1:8000";
const isLinkedWorktree = projectRoot.includes(`${sep}.worktrees${sep}`);
const nestedWorktrees = `${resolve(projectRoot, ".worktrees")}${sep}`;

export default defineConfig(({ mode }) => ({
  base: "/",
  plugins: [
    {
      name: "draft-offline-shell",
      apply: "build",
      generateBundle: { order: "post", handler(_options, bundle) {
        const files = Object.values(bundle).filter((file) =>
          file.fileName === "index.html" || /\.(js|css)$/.test(file.fileName)
        );
        const version = createHash("sha256");
        for (const file of files) version.update(file.type === "chunk" ? file.code : file.source);
        const assets = files.map((file) => `/${file.fileName}`);
        this.emitFile({
          type: "asset",
          fileName: "draft-offline.js",
          source: `
const CACHE = ${JSON.stringify(`draft-shell-${version.digest("hex")}`)};
const ASSETS = ${JSON.stringify(assets)};
self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith("draft-shell-") && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) return;
  const key = event.request.mode === "navigate" && url.pathname === "/draft-editor"
    ? "/index.html" : ASSETS.includes(url.pathname) ? url.pathname : null;
  if (!key) return;
  event.respondWith((async () => {
    const cached = await (await caches.open(CACHE)).match(key);
    return cached || fetch(event.request);
  })());
});`,
        });
      } },
    },
    {
      name: "development-page-routes",
      apply: "serve",
      transformIndexHtml(html, context) {
        const path = (context.originalUrl || context.path).split("?")[0];
        if (path !== "/" && path !== "/index.html") return html;
        const guide = readFileSync(resolve(projectRoot, "lib/weblog_authoring/site_content/home.html"), "utf8");
        return html
          .replace('<a href="/">weblog.ason.as</a>', (name) => `<h1 class="header-nav__title">${name}</h1>`)
          .replace('<div id="authoring-root"></div>', (root) => `${root}\n<section class="home-guide">${guide}</section>`);
      },
      configureServer(server) {
        server.middlewares.use((request, response, next) => {
          if (!request.headers.accept?.includes("text/html") || !request.url) return next();

          let pathname: string;
          let rawPathname: string;
          try {
            rawPathname = new URL(request.url, "http://127.0.0.1").pathname;
            pathname = decodeURIComponent(rawPathname);
          } catch (_error) {
            response.statusCode = 400;
            response.end("Bad Request");
            return;
          }

          if (pathname === "/api" || pathname.startsWith("/api/") || pathname.startsWith("/assets/")) {
            return next();
          }

          const route = rawPathname.slice(1).replace(/\/$/, "");
          if (mode !== "production" && ["/authoring/articles", "/authoring/webmentions", "/authoring/devices", "/authoring/agents", "/design-system"].includes(rawPathname)) return next();
          const appRoutes = ["", "index.html", "search", "draft-editor"];
          if (route.includes("/") || /[<>\\]/.test(pathname) || (mode === "production" && !appRoutes.includes(route))) {
            response.statusCode = 404;
            response.end("Not Found");
            return;
          }
          if (appRoutes.includes(route)) return next();

          // Transform the backend's reading HTML so Vite can serve its source modules.
          const url = request.url;
          void (async () => {
            const upstream = await fetch(`${authoringApiOrigin}${url}`, {
              headers: { Accept: "text/html" },
              redirect: "manual",
              signal: AbortSignal.timeout(15000),
            });
            response.statusCode = upstream.status;
            for (const header of ["content-type", "cache-control", "location"]) {
              const value = upstream.headers.get(header);
              if (value) response.setHeader(header, value);
            }
            const html = await upstream.text();
            response.end(upstream.headers.get("content-type")?.includes("text/html")
              ? await server.transformIndexHtml(url, html)
              : html);
          })().catch(next);
        });
      }
    },
    react()
  ],
  define: {
    "process.env.NODE_ENV": JSON.stringify(mode === "production" ? "production" : "development"),
    __BUILD_SHA__: JSON.stringify(process.env.GITHUB_SHA || "development"),
    __DEPLOYMENT_ENVIRONMENT__: JSON.stringify(mode)
  },
  optimizeDeps: {
    exclude: ["@jsquash/webp", "@jsquash/webp/encode"]
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    watch: {
      ignored: (path) => path.startsWith(nestedWorktrees),
      usePolling: isLinkedWorktree,
      interval: 150
    },
    proxy: {
      "^/llms\\.txt(?:[?]|$)": { target: authoringApiOrigin },
      "/feed.xml": {
        target: authoringApiOrigin
      },
      "/sitemap.xml": {
        target: authoringApiOrigin
      },
      "/api": {
        target: authoringApiOrigin
      },
      "/assets": {
        target: authoringApiOrigin
      }
    }
  },
  build: {
    outDir: resolve(projectRoot, "dist/site"),
    assetsDir: "static/authoring/assets",
    chunkSizeWarningLimit: 800,
    emptyOutDir: true,
    rollupOptions: {
      input: { index: resolve(projectRoot, "index.html"), public: resolve(projectRoot, "public.html"), notFound: resolve(projectRoot, "404.html") },
      output: {
        entryFileNames: (chunk) => chunk.name === "index" ? "static/authoring/app.js" : "static/authoring/assets/[name]-[hash].js",
        chunkFileNames: "static/authoring/assets/[name]-[hash].js",
        assetFileNames: (assetInfo) =>
          assetInfo.names.some((name) => name === "index.css")
            ? "static/authoring/app.css"
            : "static/authoring/assets/[name]-[hash][extname]",
      },
    },
  }
}));
