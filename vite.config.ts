import { defineConfig } from "vite";

export default defineConfig(({ isSsrBuild }) => ({
  // The scripts in package.json that build for Node name their own file.
  build: isSsrBuild ? {} : { rolldownOptions: { input: ["index.html", "how-we-count.html"] } },
}));
