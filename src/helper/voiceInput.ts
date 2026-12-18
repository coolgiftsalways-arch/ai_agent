import { getConfig } from "../config.js";
import { getPythonHelper, HelperError } from "./PythonHelper.js";
import type { HelperClient } from "../tools/ScreenTool.js";

/** True for "/voice" and "/v", the CLI commands that listen to the microphone. */
export function isVoiceCommand(input: string): boolean {
  return /^\/(voice|v)$/i.test(input.trim());
}

/**
 * Record from the microphone and turn speech into text with faster-whisper,
 * all on this computer. Returns the text, or throws HelperError with a
 * message to show (not installed, no speech heard).
 */
export async function listenOnce(
  helper: HelperClient = getPythonHelper(),
  seconds: number = getConfig().voice.seconds,
): Promise<string> {
  const result = await helper.call<{ text?: unknown }>("listen", { seconds });
  const text = String(result?.text ?? "").trim();
  if (!text) throw new HelperError("I didn't hear anything. Type /voice and speak when it says \"Listening\".", "no_speech");
  return text;
}
