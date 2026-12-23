import { readFileSync } from "node:fs";

/** The visualizer: one static page that polls /v1/ui/state. No build step. */
export const UI_PAGE = readFileSync(new URL("./page.html", import.meta.url), "utf8");
