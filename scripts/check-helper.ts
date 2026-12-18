/**
 * Check the Python helper without the model:
 *   npm run check:helper
 * Starts it, shows which parts are installed, then lists open windows.
 */
import { getConfig } from "../src/config.js";
import { getPythonHelper } from "../src/helper/PythonHelper.js";

const config = getConfig();
const helper = getPythonHelper();
console.log(`Python: ${config.helper.python}`);
console.log(`Allowed apps: ${config.screen.allowedApps.length ? config.screen.allowedApps.join(", ") : "none (screen control is off)"}`);
try {
  const features = await helper.start();
  for (const [name, ok] of Object.entries(features)) console.log(`  ${ok ? "✔" : "✘"} ${name}`);
  const { windows } = await helper.call<{ windows: Array<{ title: string; app: string }> }>("list_windows");
  console.log(`\n${windows.length} open windows:`);
  for (const w of windows) console.log(`  • ${w.title} (${w.app})`);
} catch (error) {
  console.error(`\n✘ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  helper.stop();
}
