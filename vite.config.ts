import { defineConfig } from "vite";
import { filesVersion } from "./worker/files.ts";

export default defineConfig(({ isSsrBuild }) => ({
  define: { FILES_VERSION: JSON.stringify(filesVersion()) },
  // The scripts in package.json that build for Node name their own file.
  build: isSsrBuild ? {} : { rolldownOptions: { input: ["index.html", "how-we-count.html"] } },
}));
