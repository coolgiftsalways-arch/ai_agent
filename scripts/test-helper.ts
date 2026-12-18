/** Run the Python helper's tests with the same Python NEXA uses: npm run test:helper */
import { spawnSync } from "node:child_process";
import { getConfig } from "../src/config.js";

const { python, dir } = getConfig().helper;
const result = spawnSync(python, ["-m", "pytest", "-q", "tests"], { cwd: dir, stdio: "inherit" });
if (result.error) console.error(`Could not run ${python}: ${result.error.message}`);
process.exit(result.status ?? 1);
