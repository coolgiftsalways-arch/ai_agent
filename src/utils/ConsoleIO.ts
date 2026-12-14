import readline from "readline/promises";

import { stdin as input, stdout as output } from "process";

// Created on first use: importing this module (e.g. from Electron) must not
// open stdin, or the process never exits.
let rl: readline.Interface | null = null;

export async function askConsole(message: string): Promise<string> {
  rl ??= readline.createInterface({ input, output });
  return await rl.question(message);
}

export function closeConsole(): void {
  rl?.close();
  rl = null;
}
