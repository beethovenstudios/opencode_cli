// The net under every change of the plugin's reader: each recorded stream is read, line after line, by the plugin's own cliLine, and the whole
// ordered list of events (with the final state) is compared with the expectation stored beside the recording (tests/replay.mjs --write writes it).
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { RECORDINGS, expectedPath, loadEngine, replay } from "./replay.mjs";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** The recording is read by the plugin's reader line after line and gives exactly the events (and final state) stored beside it. A change of a
 *  reader that moves an event, drops one or adds one shows here, whatever the per-case tests pin. */
function replaysToItsStoredExpectation(file) {
  return async () => {
    const recording = RECORDINGS.find((one) => one.file === file);
    assert.ok(recording, `${file} is not in the list of recordings replayed`);
    const engine = await loadEngine();
    try {
      const now = await replay(engine, recording);
      assert.equal(now.failure, "", `the reader threw while replaying ${file}`);
      assert.ok(existsSync(expectedPath(file)), `there is no stored expectation ${expectedPath(file)}; tests/replay.mjs --write writes it from today's reader`);
      const stored = JSON.parse(readFileSync(expectedPath(file), "utf8"));
      assert.deepEqual(now, stored, `${file} no longer replays to its stored expectation`);
    } finally { engine.stop(); }
  };
}

test("Recordings/CliPluginReplay.ReplaysToItsStoredExpectation/opencode_cli_server_ndjson", replaysToItsStoredExpectation("server.ndjson"));
test("Recordings/CliPluginReplay.ReplaysToItsStoredExpectation/opencode_cli_mcp_ndjson", replaysToItsStoredExpectation("mcp.ndjson"));
test("Recordings/CliPluginReplay.ReplaysToItsStoredExpectation/opencode_cli_multi_step_usage_ndjson", replaysToItsStoredExpectation("multi_step_usage.ndjson"));
test("Recordings/CliPluginReplay.ReplaysToItsStoredExpectation/opencode_cli_server_hooks_ndjson", replaysToItsStoredExpectation("server_hooks.ndjson"));
test("Recordings/CliPluginReplay.ReplaysToItsStoredExpectation/opencode_cli_mcp_hooks_ndjson", replaysToItsStoredExpectation("mcp_hooks.ndjson"));
test("Recordings/CliPluginReplay.ReplaysToItsStoredExpectation/opencode_cli_multi_step_usage_hooks_ndjson", replaysToItsStoredExpectation("multi_step_usage_hooks.ndjson"));

// Every recording this suite replays has its stored expectation: a recording added to the list with no expectation fails here, not only in its own case.
test("CliPluginReplayInventory.EveryRecordingHasAnExpectation", () => {
  assert.equal(RECORDINGS.length, 6);
  for (const recording of RECORDINGS) {
    assert.ok(existsSync(expectedPath(recording.file)) && statSync(expectedPath(recording.file)).size > 0,
      `${recording.file} has no stored expectation ${expectedPath(recording.file)}`);
  }
});

/** Why a fixture that is not replayed here is not; empty when no reason is known (a fixture the suite does not account for). */
function reasonNotReplayed(file) {
  if (file.startsWith("process_") && file.endsWith(".json")) return "a recorded process run: replayed by the plugin's cases through the rig";
  if (file === "expired_key.ndjson") return "a hand-written stream, not a recording: an expectation over it would pin our own guess as the vendor's behaviour";
  if (file.endsWith(".json")) return "a recorded answer of one command or ask (a status, a listing, a route request, a session): read by the plugin's case";
  if (file.endsWith(".txt")) return "the one-line output of a command (a version, an update check, a log) or a list of forbidden words: read by the plugin's case";
  return "";
}

// Every fixture of the plugin is either replayed here or has a reason it is not (reasonNotReplayed): a new fixture file must be accounted for,
// and an entry of the list must name a file that exists.
test("CliPluginReplayInventory.EveryFixtureIsReplayedOrHasAReasonItIsNot", () => {
  for (const entry of readdirSync(fixtures, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const replayed = RECORDINGS.some((one) => one.file === entry.name);
    assert.ok(replayed || reasonNotReplayed(entry.name) !== "", `opencode_cli/${entry.name} is neither replayed by replay.test.mjs nor given a reason it is not`);
  }
  for (const recording of RECORDINGS) assert.ok(existsSync(join(fixtures, recording.file)), `${recording.file} is listed as replayed and does not exist`);
});
