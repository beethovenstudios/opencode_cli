// The OpenCode plugin as it comes with Beethoven in files/plugins/opencode_cli, run on the cli_host library: its start, its routes, its
// model table and list, its account, its gate and the hooks the gate sends, its permission requests, its turns replayed from the recorded
// captures, several agents carried in its one process, its install step, its facts.
// SPDX-License-Identifier: Apache-2.0
//
// Each case loads the plugin and the library into the engine's run mode (tests/rig.mjs) and plays the made-up OpenCode behind the
// process spawner: the recorded captures under tests/fixtures/ are replayed by tests/acp_replay.mjs, which answers each request the library
// wrote with the recorded response for its method under the library's own id.
// The helpers more than one file of the plugin's cli cases use.

import { test } from "node:test";
import assert from "node:assert/strict";
import { facts as pluginFacts, manifest } from "./cli_server.mjs";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pluginDir } from "./cli_server.mjs";
import {
  FREE_MODEL, TABLE_MODEL, answerInitialize, answerNewSession, answerPrompt, answerTo, awaitWritten, gateInput, gateInputs, message, paramOf,
  GLM, LOCAL, answerNewSessionOffering, capture, firstReplyOf, playOpen, pluginJson, pluginText, promptTextOf, recordedLines, recordedPromptOf, recordedReplay,
  relayWords, runOf, tableIds, tableIdsOn, warned, withMethod, withPlugin,
} from "./rig.mjs";
import { AcpReplay } from "./acp_replay.mjs";
import { readCapture } from "./acp_replay.mjs";
import { runVendor } from "./rig.mjs";

export const NOTICE_KEY = "web_opencode_cli__notice";
/** Every language folder of the plugin's packs, each with what its web.json holds under the key (undefined: the key is missing). */
export const packWords = (key) => readdirSync(join(pluginDir, "localization")).map((lang) => [lang, JSON.parse(readFileSync(join(pluginDir, "localization", lang, "web.json"), "utf8")).web?.[key]]);

/** The gate's answer lets the tool run: it carries arguments to run on, or nothing, and no refusal. */
export const gateAllows = (printed) => printed !== null && typeof printed === "object" && !("deny" in printed);

/** Starts OpenCode's process for a plain call with @p extra on the turn; answers the process (a made-up server). */
export async function started(rig, text = "reply with the word ready", extra = {}) {
  const call = rig.post(text, extra);
  const process = await rig.server(0);
  return { call, process };
}

/** The config file the start of process @p index wrote into its session folder, parsed. */
export async function configOf(rig, index = 0) {
  const text = await rig.written("/.bvn/opencode.json");
  assert.ok(text, "the start wrote no config");
  return JSON.parse(text);
}

/** Starts a plain call whose tool calls are offered to the agent named @p agent. */
export async function startedAs(rig, agent, text = "reply with the word ready", extra = {}) {
  const { token } = await rig.engine.agent(agent);
  const call = rig.post(text, { ...extra, agentToken: token });
  const process = await rig.server(0);
  return { call, process };
}

