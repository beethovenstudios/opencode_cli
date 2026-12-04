// The net under every change of the plugin's reader: each recorded stream is read, line after line, by the plugin's own cliLine, and the whole
// ordered list of events (with the final state) is compared with the expectation stored beside the recording (tests/replay.mjs --write writes it).
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import { RECORDINGS, expectedPath, loadEngine, replay } from "./replay.mjs";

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
