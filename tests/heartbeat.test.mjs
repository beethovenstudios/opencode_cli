// A thought of the model in the CLI's session stream is a sign of life, never reply text.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";

import { FREE_MODEL, answerInitialize, awaitWritten, withMethod, withPlugin } from "./rig.mjs";

// Thought chunks in OpenCode's ACP stream stamp a heartbeat without entering the reply text.
test("CliHeartbeat.OpenCodeThoughtIsAHeartbeat", () =>
  withPlugin({}, async (rig) => {
    const call = rig.post("reply with the word ready", { heartbeat_note_ms: 5000 });
    const process = await rig.server(0);
    await answerInitialize(process);
    await awaitWritten(rig, process, "session/new", 1);
    const opened = withMethod(process.lines(), "session/new")[0];
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: opened.id, result: { sessionId: "SESSION-HB", configOptions: [{ id: "model", currentValue: FREE_MODEL }] } })}\n`);
    await awaitWritten(rig, process, "session/prompt", 1);
    const prompted = withMethod(process.lines(), "session/prompt")[0];

    const update = (sessionUpdate, text) => process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "SESSION-HB",
      update: { sessionUpdate, content: { type: "text", text } } } })}\n`);
    const notes = () => call.deltas.filter((delta) => delta.heartbeat !== undefined).map((delta) => delta.heartbeat);
    update("agent_thought_chunk", "quiet thought");
    await rig.engine.changed(() => notes().some((note) => note.what === "thinking"), "a thinking heartbeat");

    update("agent_message_chunk", "ok");
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: prompted.id, result: { stopReason: "end_turn" } })}\n`);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.content, "ok");
    assert.ok(!reply.content.includes("quiet thought"));
  }));
