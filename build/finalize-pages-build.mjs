import { access, rename, rm } from "node:fs/promises";

await rename("dist-pages/pages-entry/index.html", "dist-pages/index.html");
await rm("dist-pages/pages-entry", { recursive: true, force: true });

// Vite copies public assets. Fail the build if the Pages headers are missing.
await access("dist-pages/_headers");
