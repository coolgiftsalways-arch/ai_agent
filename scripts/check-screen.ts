/**
 * Try the screen reader without the model:
 *   npm run check:screen                 lists open windows
 *   npm run check:screen -- "Notepad"    also reads that window
 */
import { getPythonHelper } from "../src/helper/PythonHelper.js";
import { ScreenTool } from "../src/tools/ScreenTool.js";

const tool = new ScreenTool();
const list = await tool.execute("listWindows", {});
console.log(list.message);
for (const w of (list.data as { windows?: Array<{ title: string; app: string }> } | undefined)?.windows ?? []) {
  console.log(`  • ${w.title} (${w.app})`);
}

const title = process.argv[2];
if (title) {
  const started = Date.now();
  const read = await tool.execute("readWindow", { title, maxElements: 60 });
  console.log(`\n${read.message} [${((Date.now() - started) / 1000).toFixed(1)}s]`);
  const data = read.data as { elements?: Array<{ type: string; name: string; depth: number; value?: string }> } | undefined;
  for (const e of data?.elements ?? []) {
    console.log(`${"  ".repeat(Math.min(e.depth, 8))}${e.type}: ${e.name}${e.value ? ` = "${e.value}"` : ""}`);
  }
}

getPythonHelper().stop();
