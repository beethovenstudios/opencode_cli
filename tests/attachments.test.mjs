// OpenCode's files on its route: the form of its prompt against the recorded exchange (tests/fixtures/attachments_image.json: the agent's initialize answer, the session/prompt carrying one image block and its end), the answers the turn end gives for each file, a refused prompt answered drawn, and the route's declaration. Every case is a function of the library's ACP reader run in the plugin's own world; no case starts the CLI.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { withPlugin } from "./rig.mjs";
import { facts as pluginFacts } from "./cli_server.mjs";

const inRig = (body) => () => withPlugin({}, (rig) => body(rig.engine, rig));

const FALLBACK = "look\n\n[drawn text of shot.png]";
const HERE = dirname(fileURLToPath(import.meta.url));
const RECORDED = JSON.parse(readFileSync(join(HERE, "fixtures", "attachments_image.json"), "utf8")).acp;
const lineOf = (dir, test) => RECORDED.find((step) => step.dir === dir && test(step.line)).line;
const INITIALIZED = lineOf("in", (line) => line.id === 1).result;
const PROMPT = lineOf("out", (line) => line.method === "session/prompt");
const ENDED = lineOf("in", (line) => line.id === 3).result;

/** Runs @p body as a module of an engine that has the library loaded (imports `acp`; `block` is the plugin's acp block, `declared` its
 *  route-level classes, `INIT`, `END` the recorded answers); answers what it leaves in globalThis.bvnCase, parsed. */
async function inWorld(engine, body) {
  const facts = pluginFacts();
  const answer = await engine.script(`import * as acp from "plugin:cli_host/lib/acp.js";
const block = ${JSON.stringify(facts.acp)};
const declared = ${JSON.stringify(Array.isArray(facts.attachments) ? facts.attachments : [])};
const INIT = ${JSON.stringify(INITIALIZED)};
const END = ${JSON.stringify(ENDED)};
const files = [
  { id: "17-1", name: "shot.png", class: "image", mime: "image/png", size: 412, digest: "3f2a91c0aaaa1111", path: "/ram/sessions/attachments/17/attachment-1.png", drawn_segment: "attachment:3f2a91c0aaaa:0" },
  { id: "17-2", name: "other.png", class: "image", mime: "image/png", size: 99, digest: "77e1b0c2bbbb2222", path: "/ram/sessions/attachments/17/attachment-2.png", drawn_segment: "" },
];
const start = () => acp.readMessage({ sessions: { S1: { call: "c1", model: "m1" } }, pending: {} }, { tag: "initialize", result: INIT }, {}, block, {}).state;
const given = { head: "", files, declared, fallback_words: ${JSON.stringify(FALLBACK)} };
${body}`);
  assert.equal(answer.error, undefined, answer.error);
  return answer.value;
}


// The recorded initialize answer says what the agent takes: the library keeps image, audio and embedded context apart.
test("OpenCodeAttachments.TheRecordedInitializeAnswerSaysWhatTheAgentTakes", inRig(async (engine) => {
  const said = await inWorld(engine, `const state = start();
globalThis.bvnCase = JSON.stringify({ image: state.image === true, audio: state.audio === true, embedded: state.embedded_context === true });`);
  const recorded = INITIALIZED.agentCapabilities.promptCapabilities;
  assert.deepEqual(said, { image: recorded.image === true, audio: recorded.audio === true, embedded: recorded.embeddedContext === true });
  assert.equal(said.image, true, "the recording is of an agent that takes images");
}));

// An image rides as the block the recorded prompt shows (the same members and media type), its data the host's token for the staged file;
// the text block comes first, as it does in the recording.
test("OpenCodeAttachments.AnImageRidesAsTheRecordedImageBlockCarryingTheHostsToken", inRig(async (engine) => {
  const said = await inWorld(engine, `const sent = acp.sendMessage(start(), "c1", "look", "", block, given);
globalThis.bvnCase = JSON.stringify(sent.rpc[0].params.prompt);`);
  const recordedBlock = PROMPT.params.prompt.find((one) => one.type === "image");
  assert.equal(said[0].type, "text");
  assert.equal(said[0].text, "look");
  assert.deepEqual(said[1], { ...recordedBlock, data: { $bvn_attachment_b64: "17-1" } });
  assert.deepEqual(Object.keys(said[1]).sort(), Object.keys(recordedBlock).sort());
  // The second file has no use for the same block when it is taken natively too: it is its own block, by its own id.
  assert.deepEqual(said[2], { ...recordedBlock, data: { $bvn_attachment_b64: "17-2" } });
  assert.equal(said.length, 3);
}));

// The turn end names each file the prompt carried as used natively, by the id the ask gave it.
test("OpenCodeAttachments.TheTurnEndSaysEachFileWasUsedNatively", inRig(async (engine) => {
  const said = await inWorld(engine, `const sent = acp.sendMessage(start(), "c1", "look", "", block, given);
const ended = acp.readMessage(sent.state, { tag: block.tags.prompt + "c1", result: END }, {}, block, {});
globalThis.bvnCase = JSON.stringify(ended.events.filter((event) => event.name === "attachment_used"));`);
  assert.deepEqual(said, [{ name: "attachment_used", call: "c1", id: "17-1", used: "native" }, { name: "attachment_used", call: "c1", id: "17-2", used: "native" }]);
}));

// A prompt the agent refuses while it carried files is answered drawn for a file that has its drawn text and none for one that has not,
// and is sent once more as the drawn words alone: the files are not sent again and the refusal is not the turn's failure.
test("OpenCodeAttachments.ARefusedPromptIsAnsweredDrawnOrNoneAndSentAgainAsDrawnWords", inRig(async (engine) => {
  const said = await inWorld(engine, `const sent = acp.sendMessage(start(), "c1", "look", "", block, given);
const refused = acp.readMessage(sent.state, { tag: block.tags.prompt + "c1", error: { code: -32602, message: "the image could not be read" } }, {}, block, {});
const again = acp.readMessage(refused.state, { tag: block.tags.prompt + "c1", result: END }, {}, block, {});
globalThis.bvnCase = JSON.stringify({ refused: refused.events, rpc: refused.rpc, again: again.events.map((event) => event.name + ":" + (event.used || "")) });`);
  assert.deepEqual(said.refused.filter((event) => event.name === "attachment_used"), [
    { name: "attachment_used", call: "c1", id: "17-1", used: "drawn" }, { name: "attachment_used", call: "c1", id: "17-2", used: "none" }]);
  assert.ok(!said.refused.some((event) => event.name === "error"), "a refused file failed the turn");
  assert.equal(said.rpc.length, 1);
  assert.equal(said.rpc[0].method, "session/prompt");
  assert.deepEqual(said.rpc[0].params.prompt, [{ type: "text", text: "look\n\n[drawn text of shot.png]" }]);
  assert.ok(!said.again.some((name) => name.startsWith("attachment_used:")), "the second answer told the files' use again");
}));

// A class the agent did not say it takes is not sent: a file with drawn text goes drawn, one with none is none, and the prompt is the words.
test("OpenCodeAttachments.AClassTheAgentDoesNotTakeIsNotSentAsABlock", inRig(async (engine) => {
  const said = await inWorld(engine, `const audio = [{ id: "18-1", name: "note.wav", class: "audio", mime: "audio/wav", size: 5, digest: "aa11bb22cc33dd44", path: "/ram/a.wav", drawn_segment: "attachment:aa11bb22cc33:0" },
  { id: "18-2", name: "other.wav", class: "audio", mime: "audio/wav", size: 5, digest: "dd44cc33bb22aa11", path: "/ram/b.wav", drawn_segment: "" }];
const made = acp.attachmentBlocks(start(), audio, ["image", "audio"]);
globalThis.bvnCase = JSON.stringify(made);`);
  assert.deepEqual(said.blocks, [], "audio went as a block to an agent that does not take it");
  assert.deepEqual(said.uses, [{ id: "18-1", used: "drawn" }, { id: "18-2", used: "none" }]);
}));

// The route declares the classes the plugin's facts name, and the size limit, and no audio format (the agent takes no audio).
test("OpenCodeAttachments.ItsRoutesDeclareImages", inRig(async (engine, rig) => {
  const routes = await rig.routes();
  assert.ok(routes.length > 0, "the plugin brings no route");
  for (const route of routes) {
    assert.deepEqual(route.attachments, ["image"], `${route.key} declares ${JSON.stringify(route.attachments)}`);
    assert.equal(route.attachment_max_mb, 10);
    assert.deepEqual(route.audio_formats, []);
  }
}));

