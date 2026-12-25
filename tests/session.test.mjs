// The gate's context, the usage's key, the kept folder, the session's model, several agents and the turn's end (split from cli.test.mjs along its section comments; the suite notes follow).
// The OpenCode plugin as it comes with Beethoven in files/plugins/opencode_cli, run on the cli_host library: its start, its routes, its
// model table and list, its account, its gate and the hooks the gate sends, its permission requests, its turns replayed from the recorded
// captures, several agents carried in its one process, its install step, its facts.
// SPDX-License-Identifier: Apache-2.0
//
// Each case loads the plugin and the library into the engine's run mode (tests/rig.mjs) and plays the made-up OpenCode behind the
// process spawner: the recorded captures under tests/fixtures/ are replayed by tests/acp_replay.mjs, which answers each request the library
// wrote with the recorded response for its method under the library's own id.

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
import { NOTICE_KEY, packWords, gateAllows, started, configOf, startedAs } from "./cli_support.mjs";

// ---- the gate's context, the usage's key, the user's folders, the ship files -------------------------------------------------------------

/** The gate's hook on a model request, for a turn that carries the context segment @p note (none when empty): the answer adds the turn's
 *  context to the request's system text, a request of a subagent reaches the context of the call that started it, with no context to give
 *  the answer changes nothing, and the hook is never served as a call. */
async function systemHookAnswers(note) {
  const inputs = gateInputs();
  const coordinator = gateInput(inputs, "system", "", 1);
  const sub = gateInput(inputs, "system", "", 2);
  assert.ok(coordinator && sub);
  assert.equal(sub.sessionID, "SESSION-2");
  await withPlugin({}, async (rig) => {
    const segments = note === "" ? [] : [{ id: "memory:note:courier:1", type: "Memory", text: note }];
    const { process } = await startedAs(rig, "context-agent", "reply with the word ready", { messages: [{ ...message("user", "reply with the word ready"), segments }] });
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    for (const input of [coordinator, sub]) {
      const answer = await rig.hookOf(input);
      if (note !== "") {
        assert.ok(answer !== null && typeof answer === "object" && "add" in answer, JSON.stringify(answer));
        assert.ok(answer.add.includes(note), JSON.stringify(answer));
      } else {
        assert.deepEqual(answer, {});
      }
    }
    assert.equal(rig.state.serves.length, 0, "a context hook was served as a call");
  });
}

// The gate's hook on a model request asks for the turn's context, and the answer adds it to the request's system text, for the session's own
// requests and its subagent's. The ship gate hands the hook the request's system text size, so a request of any length is one hook call; every
// start copies that one module.
test("OpencodeCli.SystemHookCarriesTheContext", async () => {
  assert.ok(pluginText("ship/gate.mjs").includes("system_chars"));
  await systemHookAnswers("Context note from Beethoven: the courier's name is Marisol Quent.");
});

// With no context to give, the gate's hook on a model request is answered with nothing, so the request is unchanged.
test("OpencodeCli.SystemHookWithNoContextChangesNothing", () => systemHookAnswers(""));

// A prompt response's usage is the turn's own figures: the tokens read from the provider's cache are part of the input charged and also
// reported as cached, the thinking tokens count as output, and a figure the response does not carry is left out, never zero.
test("OpencodeCli.UsageIsTheTurnsOwn", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "usage-agent");
    // The recorded turn: 318 input, 107 output, 5 thinking and 7,424 read from the cache.
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    await rig.hookOf(gateInput(gateInputs(), "before", "read"));
    assert.ok(await replay.play(process), replay.why);
    const first = (await call).body;
    assert.ok(!first.error, first.error);
    assert.equal(first.prompt_tokens, 318 + 7424);
    assert.equal(first.cached_tokens, 7424);
    assert.equal(first.completion_tokens, 107 + 5);
    assert.ok(first.cost_usd === undefined || first.cost_usd === null, "a cost was reported for a turn the CLI priced at nothing");

    // A response with no cache figure reports none: a second call on the same process, its session and its turn's answer printed under the
    // library's own ids.
    const { token } = await rig.engine.agent("usage-agent-2");
    const secondCall = rig.post("reply with the word ready", { agentToken: token });
    await awaitWritten(rig, process, "session/new", 2);
    const opened = withMethod(process.lines(), "session/new")[1];
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: opened.id, result: { sessionId: "SESSION-2", configOptions: [{ id: "model", currentValue: FREE_MODEL }] } })}\n`);
    await awaitWritten(rig, process, "session/prompt", 2);
    const prompted = withMethod(process.lines(), "session/prompt")[1];
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: prompted.id, result: { stopReason: "end_turn", usage: { inputTokens: 7802, outputTokens: 8, totalTokens: 7907, thoughtTokens: 97 } } })}\n`);
    const second = (await secondCall).body;
    assert.equal(second.prompt_tokens, 7802);
    assert.equal(second.completion_tokens, 8 + 97);
    assert.ok(second.cached_tokens === undefined || second.cached_tokens === null || second.cached_tokens < 0, `a figure the response does not carry was reported: ${second.cached_tokens}`);
  }));

/** A user's own OpenCode config and plugins stay out of a plain call's start: the global config, the state and the CLI's home are each a
 *  folder of the session, and they are names the facts list, the data folder's too (the install step sets it). The data folder itself is
 *  the user's (it holds their logins), so the start sets none. The cache is not set (an empty one makes the free model fail on its first
 *  call), and neither are the user's home variables, which the commands the model's shell starts would follow. */
test("OpencodeCli.StartMovesTheUsersFoldersIntoTheSessionOnAPlainCallsStart", () =>
  withPlugin({}, async (rig) => {
    const names = pluginFacts().env.set_names;
    for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "OPENCODE_TEST_HOME"]) assert.ok(names.includes(name), `${name} is not in env.set_names`);
    const { process } = await started(rig);
    const dir = await rig.sessionDir();
    const env = process.child.env;
    const folders = new Set();
    for (const name of ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "OPENCODE_TEST_HOME"]) {
      assert.ok(name in env, `the start does not set ${name}`);
      assert.ok(env[name].startsWith(`${dir}/`), env[name]);
      folders.add(env[name]);
    }
    assert.equal(folders.size, 3, "two of the folders are the same one");
    for (const left of ["XDG_DATA_HOME", "XDG_CACHE_HOME", "USERPROFILE", "HOME", "OPENCODE_CONFIG_DIR"]) assert.ok(!(left in env), `the start sets ${left}`);
  }));

/** The key of the notice the plugin's section shows: the section is pushed with a status answer, and the notice is its Note `notice`. */
async function noticeKey(engine) {
  await engine.ask("account", "status", {});
  const found = await sectionNode(engine, "notice");
  return found?.words?.key;
}

/** The node @p id of the section the plugin last pushed; undefined when it draws none. */
async function sectionNode(engine, id) {
  const frame = await engine.section();
  const walk = (node) => {
    if (!node || typeof node !== "object") return undefined;
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const found = walk(child);
      if (found) return found;
    }
    return undefined;
  };
  return walk(frame?.tree ?? frame);
}

// The CLI keeps its model list and downloaded tools in the user's cache folder, and its sessions, logs and logins in the session folder; the
// facts carry the sentence the Endpoints panel shows about it, and the account hands it to the panel.
test("OpencodeCli.ItsFactsDeclareTheirNotice", () =>
  withPlugin({}, async (rig) => {
    assert.equal(pluginFacts().notice, true);
    for (const [lang, text] of packWords(NOTICE_KEY)) assert.equal(typeof text, "string", `${lang} pack holds no notice`);
    const notice = packWords(NOTICE_KEY).find(([lang]) => lang === "en")[1];
    assert.ok(notice.includes("~/.cache/opencode"), notice);
    assert.ok(notice.includes("session folder"), notice);
    assert.ok(notice.includes("log"), notice);
    assert.equal(await noticeKey(rig.engine), NOTICE_KEY, "the panel is not given the plugin's notice key");
  }));

// A plain call on the server mode sends its whole prompt with its call and never sets a turn context, so its gate asks for context only for a
// marked session, by the mark its settings file names.
test("OpencodeCli.TheServerModeAsksForContextOnlyForMarkedSessionsOnAPlainCallsStart", () =>
  withPlugin({}, async (rig) => {
    await started(rig);
    const text = await rig.written("/.bvn/gate.mjs");
    assert.ok(text, "the start copied no gate");
    assert.equal(text, pluginText("ship/gate.mjs"), "the start's gate is not the one ship/gate.mjs module");
    for (const part of ["experimental.chat.system.transform", "existsSync(", "info.directory", "asksFor(", "import.meta.url", "gate.json"]) {
      assert.ok(text.includes(part), `the gate does not ask for a marked session's context by its mark: it lacks ${part}`);
    }
    assert.ok(text.includes("tool.execute.before"));
    assert.equal(text.split("spawn(").length - 1, 1, "the gate starts the hook from more than one place");
    const settings = JSON.parse(await rig.written("/.bvn/gate.json"));
    assert.equal(settings.mode, "server");
    assert.equal(settings.mark, ".bvn/context_hook");
  }));

// The gate is a file of the plugin's ship/ folder, ship/gate.mjs, copied into the session of a plain call's start as it stands, with its
// settings beside it and the config naming the copy.
test("OpencodeCli.TheStartCopiesTheShipGateAndWritesItsSettingsOnAPlainCallsStart", () =>
  withPlugin({}, async (rig) => {
    const shipGate = pluginText("ship/gate.mjs");
    assert.ok(shipGate.length > 0, "opencode_cli has no ship/gate.mjs");
    await started(rig);
    const dir = await rig.sessionDir();
    assert.equal(await rig.written("/.bvn/gate.mjs"), shipGate, "the copied gate is not the ship file as it stands");
    assert.equal(await rig.written("/.bvn/gate.js"), undefined, "the start still writes a gate built as text");
    const settings = JSON.parse(await rig.written("/.bvn/gate.json"));
    assert.deepEqual(settings.hook, relayWords(dir, "hook"));
    assert.equal(settings.mode, "server");
    assert.equal(settings.mark, ".bvn/context_hook");
    assert.deepEqual((await configOf(rig)).plugin, [`file://${dir.startsWith("/") ? "" : "/"}${dir}/.bvn/gate.mjs`]);
    // This CLI's gate waits for a verdict with no timer of its own, so its facts name no longest hook timeout, and the key is given the whole setting.
    assert.ok(!("hook_timeout_max_s" in pluginFacts().mcp), "the gate has no timer, so no longest hook timeout limits it");
  }));

// The translator builds no module text of its own: the only process the plugin's code starts is in the ship gate.
test("OpencodeCli.TheTranslatorBuildsNoGateText", () => {
  for (const file of ["main.js", "lib/vendor.js"]) {
    const code = pluginText(file);
    assert.ok(code.length > 0, `opencode_cli has no ${file}`);
    for (const spliced of ["spawn(", "gateText", "contextHook", "SERVER_GATE_HEAD"]) assert.ok(!code.includes(spliced), `${file} builds module text: it holds ${spliced}`);
  }
});

// The install step's probe is a file of the plugin's ship/ folder, ship/install_probe.mjs, copied into the kept folder as it stands; the install
// config names the copy. It runs after the installer, here by the section's Update button.
test("OpencodeCli.TheInstallStepCopiesTheShipProbe", () =>
  withPlugin({}, async (rig) => {
    const probe = pluginText("ship/install_probe.mjs");
    assert.ok(probe.length > 0, "opencode_cli has no ship/install_probe.mjs");
    const install = await updateByPress(rig);
    assert.ok(install.step.folder, "the install step ran in no folder");
    assert.deepEqual(install.step.argv, ["models"]);
    const kept = install.step.folder;
    assert.equal((await rig.engine.folderRead(`${kept}/install/probe.mjs`)).text, probe, "the install step does not copy the ship probe");
    const writes = (await rig.engine.folderLog()).writes;
    assert.ok(!writes.includes(`${kept}/install/probe.js`), "the install step writes a probe built as text");
    const config = JSON.parse((await rig.engine.folderRead(`${kept}/install/opencode.json`)).text);
    assert.deepEqual(config.plugin, [`file://${kept.startsWith("/") ? "" : "/"}${kept}/install/probe.mjs`]);
  }));

/** Updates the plugin's CLI as the person does, by the section's Update button: the installer runs the registered command, then
 *  the plugin's install step fills its kept folder. An install and an update end the same way, and only the update's command is
 *  one every platform of the run can play. Answers { step }. */
async function updateByPress(rig) {
  await rig.engine.ask("account", "status", {});
  await rig.engine.press("update", "update");
  const [asked] = await rig.engine.awaitConsents(1);
  rig.engine.answerConsent(asked.id, "yes");
  await rig.awaitInstalls(1);
  rig.installs[0].finish(0);
  await rig.engine.changed(() => rig.runs.some((run) => run.argv.join(" ") === "models"), "the install step");
  const step = rig.runs.find((run) => run.argv.join(" ") === "models");
  await rig.finishRun("", 0);
  return { step };
}

// ---- a stop, the kept folder, the session's model --------------------------------------------------------------------------------------

/** A replay of the opening of a call: the initialize and the session/new, each with its answer, the session named SESSION-A on the free model. */
const openingReplay = (extra = []) => new AcpReplay([
  { dir: "out", line: { jsonrpc: "2.0", id: 1, method: "initialize" } },
  { dir: "in", line: { jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } } },
  { dir: "out", line: { jsonrpc: "2.0", id: 2, method: "session/new" } },
  { dir: "in", line: { jsonrpc: "2.0", id: 2, result: { sessionId: "SESSION-A", configOptions: [{ id: "model", currentValue: FREE_MODEL }] } } },
  ...extra,
]);

// A stop of a call whose session the CLI has not named yet (its session/new still in flight) kills nothing and writes nothing: the one process
// carries every other agent on the CLI. When the CLI then names the session, it is never prompted.
test("OpencodeCli.AStopWithNoSessionYetKillsNothing", () =>
  withPlugin({}, async (rig) => {
    const call = rig.post("count to ten");
    const process = await rig.server(0);
    const replay = openingReplay();
    assert.ok(await replay.playUntil(process, 3), replay.why);
    const before = process.lines().length;
    rig.engine.stop_turn(await call.asked).catch(() => {});
    await rig.settle();
    assert.equal(process.killed(), false, "a stop with no session to cancel killed the process every agent rides");
    assert.equal(process.lines().length, before, "a stop with no session to cancel wrote a line");
    assert.equal(withMethod(process.lines(), "session/cancel").length, 0);
    assert.ok(await replay.play(process), replay.why);
    await rig.settle();
    assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "the stopped call's session was prompted");
    assert.equal(process.killed(), false);
  }));

// The folder Beethoven keeps for the plugin holds the CLI's plugin package only once the install step has filled it. A start that is not told
// the folder was filled keeps the config folder in the session's own folder, and the CLI installs its package there on its own.
test("OpencodeCli.AStartUsesTheKeptFolderOnlyOnceItIsFilled", () =>
  withPlugin({}, async (rig) => {
    const { process } = await started(rig);
    const dir = await rig.sessionDir();
    assert.equal(process.child.env.XDG_CONFIG_HOME, `${dir}/.bvn/xdg/config`, "a start pointed the CLI's config at a kept folder no install step was said to have filled");
  }));

// The install step runs wholly inside the kept folder: its config, data, state, home and cache are each a folder of it, so the model list the
// install command fetches is written there and never to the user's own cache folder.
test("OpencodeCli.TheInstallStepKeepsTheCacheInsideTheKeptFolder", () =>
  withPlugin({}, async (rig) => {
    const install = await updateByPress(rig);
    const env = install.step.env;
    assert.ok("XDG_CACHE_HOME" in env, "the install step leaves the CLI on the user's own cache folder");
    for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "OPENCODE_TEST_HOME"]) {
      assert.ok(name in env, name);
      assert.ok(env[name].startsWith(`${install.step.folder}/`), `${name}: ${env[name]}`);
    }
  }));

// A stop that comes while a session is being moved to its own model marks the session stopped: the switch's answer then ends the call's turn
// instead of sending the prompt the user has just stopped. The stop asks the session to end its turn and kills nothing.
test("OpencodeCli.AStopWhileTheSessionsModelIsSetEndsTheTurnUnprompted", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "model-agent", "count to ten", { model: "opencode/other-model" });
    const replay = openingReplay([
      { dir: "out", line: { jsonrpc: "2.0", id: 3, method: "session/set_config_option" } },
      { dir: "in", line: { jsonrpc: "2.0", id: 3, result: {} } },
    ]);
    assert.ok(await replay.playUntil(process, 5), replay.why);
    const switches = withMethod(process.lines(), "session/set_config_option");
    assert.equal(switches.length, 1);
    assert.deepEqual(switches[0].params, { sessionId: "SESSION-A", configId: "model", value: "opencode/other-model" });
    assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "the session was prompted before its model was set");

    rig.engine.stop_turn(await call.asked).catch(() => {});
    await awaitWritten(rig, process, "session/cancel", 1);
    assert.equal(paramOf(withMethod(process.lines(), "session/cancel")[0], "sessionId"), "SESSION-A", "the stop did not ask the session to end its turn");
    assert.equal(process.killed(), false, "the stop killed the process every agent rides");

    assert.ok(await replay.play(process), replay.why);
    await rig.settle();
    assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "the stopped session was prompted once its model was set");
  }));

// A session runs only on the model it was asked for. The CLI offers the models in its session's model option; a model it does not offer is an
// error naming it, the turn ends and no prompt is sent. Here the process is on a model it offers and the call asks for another it does not: the
// session is neither moved nor prompted.
test("OpencodeCli.ASessionAskedForAModelTheCliDoesNotOfferEndsInAnErrorUnprompted", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "model-agent", "reply with the word ready", { model: "opencode/gone-free" });
    await awaitWritten(rig, process, "session/new", 1);
    answerNewSessionOffering(process, "opencode/big-pickle", ["opencode/big-pickle", "opencode/beam-free"]);
    const reply = (await call).body;
    assert.ok(reply.error, "the turn did not fail");
    assert.ok(reply.error.includes("model not offered by the CLI"), reply.error);
    assert.ok(reply.error.includes("opencode/gone-free"), "the error does not name the model");
    assert.equal(withMethod(process.lines(), "session/set_config_option").length, 0, "the session was moved to a model not offered");
    assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "a session on a model not offered was prompted");
  }));

// The process reports as current a model its own list does not hold (a run on glm-5.3-flash-free was answered by big-pickle): the wanted model
// equals the reported current value, and it is still not offered, so the turn ends with the error and nothing is prompted.
test("OpencodeCli.AModelTheProcessReportsAsCurrentButDoesNotOfferIsNotRunOn", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "model-agent", "reply with the word ready", { model: FREE_MODEL });
    await awaitWritten(rig, process, "session/new", 1);
    answerNewSessionOffering(process, FREE_MODEL, ["opencode/big-pickle", "opencode/beam-free"]);
    const reply = (await call).body;
    assert.ok(reply.error, "the turn did not fail");
    assert.ok(reply.error.includes("model not offered by the CLI"), reply.error);
    assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "a session on a model not offered was prompted");
  }));

// A model the CLI offers that differs from the current one is switched to, and the prompt waits for the switch's answer.
test("OpencodeCli.ASessionAskedForAnOfferedModelIsMovedToItThenPrompted", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "model-agent", "reply with the word ready", { model: "opencode/beam-free" });
    await awaitWritten(rig, process, "session/new", 1);
    answerNewSessionOffering(process, "opencode/big-pickle", ["opencode/big-pickle", "opencode/beam-free"]);
    await awaitWritten(rig, process, "session/set_config_option", 1);
    const moved = withMethod(process.lines(), "session/set_config_option")[0];
    assert.deepEqual(moved.params, { sessionId: "SESSION-A", configId: "model", value: "opencode/beam-free" }, "the session was not moved to the model");
    assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "the session was prompted before its model was set");
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: moved.id, result: {} })}\n`);
    await awaitWritten(rig, process, "session/prompt", 1);
    const prompted = withMethod(process.lines(), "session/prompt")[0];
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: prompted.id, result: { stopReason: "end_turn" } })}\n`);
    await call;  // the turn ends with the prompt answer (it said nothing, so the reply is empty: the case is about the order of the lines)
  }));

// A later message of a conversation that names the model the session is on is prompted at once; one that names another model is given a session
// of its own on the same process.
test("OpencodeCli.ALaterMessageThatNamesAnotherModelMovesTheSessionFirst", () =>
  withPlugin({}, async (rig) => {
    const turnOf = (text, history, model) => rig.post(text, { conversation: "plan-run-1", model, messages: [...history, message("user", text)] });
    const first = turnOf("First.", [], "opencode/beam-free");
    const process = await rig.server(0);
    await awaitWritten(rig, process, "session/new", 1);
    answerNewSessionOffering(process, "opencode/big-pickle", ["opencode/big-pickle", "opencode/beam-free"]);
    await awaitWritten(rig, process, "session/set_config_option", 1);
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: withMethod(process.lines(), "session/set_config_option")[0].id, result: {} })}\n`);
    await answerPrompt(rig, process, 1, "SESSION-A", "Done.");
    assert.ok(!(await first).body.error);
    const history = [message("user", "First."), message("assistant", "Done.")];

    const same = turnOf("Same.", history, "opencode/beam-free");
    await answerPrompt(rig, process, 2, "SESSION-A", "Done.");
    assert.ok(!(await same).body.error);
    assert.equal(withMethod(process.lines(), "session/set_config_option").length, 1, "a message that names the session's own model moved it");

    // A later message that names another model is not a move of the open session: the plugin joins the one process with a session of its own
    // for that model (a second session/new on the same process), and prompts that.
    const other = turnOf("Again.", [...history, message("user", "Same."), message("assistant", "Done.")], "opencode/big-pickle");
    await awaitWritten(rig, process, "session/new", 2);
    assert.equal(rig.servers.length, 1, "a message that names another model started a process of its own");
    assert.equal(withMethod(process.lines(), "session/set_config_option").length, 1, "the session was moved instead of a session opened for the model");
    assert.equal(withMethod(process.lines(), "session/prompt").length, 2, "the message did not wait for its session");
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: withMethod(process.lines(), "session/new")[1].id, result: { sessionId: "SESSION-B", configOptions: [
      { id: "model", type: "select", currentValue: "opencode/big-pickle", options: ["opencode/big-pickle", "opencode/beam-free"].map((value) => ({ value, name: value })) }] } })}
`);
    await answerPrompt(rig, process, 3, "SESSION-B", "Done.");
    assert.ok(!(await other).body.error);
  }));

// The CLI's own error to a session request is the call's error, in the plugin's words when the CLI said none, and ends the turn; it is an auth
// error only by the words the plugin names for a login, so an error with another code, or with none, never is.
test("OpencodeCli.ARefusedSessionIsAnErrorAndEndsTheTurn", async () => {
  for (const error of [{ code: -1 }, { code: -1, message: "no" }, { message: "no" }]) {
    await withPlugin({}, async (rig) => {
      const { call, process } = await startedAs(rig, "refused-agent");
      await awaitWritten(rig, process, "session/new", 1);
      process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: withMethod(process.lines(), "session/new")[0].id, error })}\n`);
      const reply = (await call).body;
      assert.ok(reply.error, "a refused session did not end the call with an error");
      if (error.message === undefined) assert.equal(reply.error, pluginFacts().acp.words.session_refused);
      assert.ok(!reply.auth_required, "an error with no login words was marked as the account's fault");
      assert.equal(withMethod(process.lines(), "session/prompt").length, 0, "a refused session was prompted");
    });
  }
});

// ---- several agents carried in one OpenCode process, one recorded capture per case ------------------------------------------------------

/** The request fields two agents of the plugin's one process can differ in, read off its facts: the model, the effort where a mode the process
 *  runs takes one and the facts name its levels, each role's own prompt; where the process carries sessions, also each session's own folder and
 *  what a coordinator sets that a plain call does not (Beethoven's server, its tools, its turns). */
function fieldsAgentsDifferIn(facts) {
  const block = facts.process ?? {};
  const modes = [facts.modes?.[block.mode] ?? {}, facts.mcp ?? {}];
  let sessions = false;
  for (const name of block.carries ?? []) {
    modes.push(name === "mcp" ? facts.mcp ?? {} : facts.modes?.[name] ?? {});
    sessions = true;
  }
  const fields = ["model"];
  if (modes.some((mode) => mode.takes_effort === true) && (facts.effort?.values ?? []).length > 0) fields.push("effort");
  fields.push("system_prompt");
  if (sessions) fields.push("cwd", "mcp", "served", "max_turns");
  return fields;
}

// The process block says what the captures showed, and nothing they did not run; it carries each field two agents of the plugin can differ in,
// set by a session for itself.
test("OpencodeCli.SharedProcessReplayTheBlockSaysWhatTheCapturesShowed", () => {
  const facts = pluginFacts();
  assert.ok(facts.process && typeof facts.process === "object", "opencode_cli has no process block, though its captures held");
  const block = facts.process;
  assert.equal(block.mode, "server");
  assert.deepEqual([...block.carries].sort(), ["conversation", "mcp", "server"]);
  for (const field of ["model", "system_prompt", "cwd", "served", "mcp"]) assert.ok(block.per_session.includes(field), `${field} is not a field a session sets for itself`);
  assert.ok(!("host" in block), "no session of this process starts subagents");
  for (const field of fieldsAgentsDifferIn(facts)) assert.ok(block.per_session.includes(field), `two agents can differ in ${field}, which no session sets for itself`);
});

// A plain call whose caller serves tools (a reviewer: reads, the outline, the history and done) is opened with Beethoven's server under the
// relay's MCP command, so a tool the CLI has no tool of its own for (the history) is reachable as a tool of the server; the call is not marked as
// a coordinator's, whose session asks for a turn context.
test("OpencodeCli.APlainCallThatServesToolsIsOpenedWithBeethovensServer", () =>
  withPlugin({}, async (rig) => {
    const tools = ["read_file", "outline", "symbol_span", "search", "list_files", "history", "done"];
    const { process } = await startedAs(rig, "reviewer-agent", "reply with the word ready", { served_tools: tools });
    await awaitWritten(rig, process, "session/new", 1);
    const session = withMethod(process.lines(), "session/new")[0];
    const dir = await rig.sessionDir();
    const words = relayWords(dir, "mcp");
    assert.deepEqual(session.params.mcpServers, [{ name: "bvn", command: words[0], args: [words[1], words[2], words[3], "--tools", tools.join(",")], env: [] }],
      "a call that serves tools was given no server of Beethoven's, so its tools without a tool of the CLI's are out of reach");
    const writes = (await rig.engine.folderLog()).writes;
    assert.ok(!writes.some((path) => path.endsWith("/.bvn/context_hook")), "a plain call's session was marked as a coordinator's");
  }));

// A plain call whose caller serves no tools opens no server of Beethoven's, whatever the process was started with.
test("OpencodeCli.APlainCallThatServesNoToolsIsOpenedWithNoServer", () =>
  withPlugin({}, async (rig) => {
    const { process } = await startedAs(rig, "plain-agent");
    await awaitWritten(rig, process, "session/new", 1);
    assert.deepEqual(withMethod(process.lines(), "session/new")[0].params.mcpServers, []);
  }));

// A call whose caller is offered tools keeps the agent the session opened on: it is prompted at once, never moved.
test("OpencodeCli.ACallThatIsOfferedToolsIsNotMovedToAnotherAgent", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "worker-agent", "work on the files");
    const replay = openingReplay([{ dir: "out", line: { jsonrpc: "2.0", id: 3, method: "session/prompt" } }]);
    assert.ok(await replay.playUntil(process, 5), replay.why);
    assert.equal(withMethod(process.lines(), "session/set_mode").length, 0, "a call offered tools was moved to another agent");
    rig.engine.stop_turn(await call.asked).catch(() => {});
    await rig.settle();
  }));

/** One session's stop while the other runs, as the capture's run @p tag ran it: the stop asks the stopped call's session alone to end its turn
 *  and kills nothing; the other session's turn runs on past the stop and ends with all its text. */
async function oneSessionsStopLeavesTheOther(tag) {
  const parsed = capture("process_stop_one.json");
  const run = runOf(parsed, tag);
  const protocol = run.protocol;
  await withPlugin({}, async (rig) => {
    const replay = AcpReplay.ofRun(parsed, tag);
    const { token } = await rig.engine.agent("session-agent");
    const a = rig.post(recordedPromptOf(protocol, "A"), { model: LOCAL, agentToken: token });
    const process = await rig.server(0);
    assert.ok(await replay.playUntil(process, replay.stepOf("session/new", 1)), replay.why);
    const b = rig.post(recordedPromptOf(protocol, "B"), { model: GLM, agentToken: token });
    assert.ok(await replay.playUntil(process, replay.stepOf("session/cancel")), replay.why);
    let bDone = false;
    b.then(() => { bDone = true; }, () => { bDone = true; });

    rig.engine.stop_turn(await a.asked).catch(() => {});
    // The cancel's step waits for the library's own session/cancel; then the run plays on to the end of B's turn (the capture's later prompt of A is
    // no plain call's: a call opens a session of its own).
    assert.ok(await replay.playUntil(process, replay.stepOf("session/cancel") + 1), replay.why);
    assert.equal(bDone, false, "the other session's turn ended with the stop");
    assert.ok(await replay.playUntil(process, replay.stepOf("session/prompt", 2)), replay.why);
    const reply = (await b).body;
    assert.equal(process.killed(), false, "the stop of one agent killed the process every agent rides");
    const cancels = withMethod(process.lines(), "session/cancel");
    assert.equal(cancels.length, 1);
    assert.equal(paramOf(cancels[0], "sessionId"), "A");
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.content, firstReplyOf(protocol, "B"), "the other session's turn lost its text");
  });
}

// The capture's first try (oc0_opencode_c5_try1): A is stopped while B writes the numbers to 60.
test("OpencodeCli.SharedProcessReplayOneSessionsStopLeavesTheOtherCountingTo60", () => oneSessionsStopLeavesTheOther("oc0_opencode_c5_try1"));

// The capture's second run (oc0_opencode_c5): A is stopped while B streams the numbers to 300.
test("OpencodeCli.SharedProcessReplayOneSessionsStopLeavesTheOtherCountingTo300", () => oneSessionsStopLeavesTheOther("oc0_opencode_c5"));

// The program is found in the folders its grant names: the native build's own .opencode folder is one of them on each platform the plugin
// names folders for, and the program the grant lists is the one the plugin starts, from the first of them (the load asks the run mode to search
// the grant's folders).
test("OpencodeCli.TheProgramIsFoundInItsSearchFolders", () =>
  withPlugin({ searchFolders: true }, async (rig) => {
    const process = manifest().capabilities.process;
    assert.deepEqual(process.programs, ["opencode"]);
    for (const platform of ["windows", "posix"]) {
      const folders = process.search_dirs?.[platform];
      assert.ok(Array.isArray(folders) && folders.length > 0, `the grant names no search folder for ${platform}`);
      assert.ok(folders.some((folder) => folder.includes(".opencode")), `no search folder names the native build's .opencode folder on ${platform}`);
    }
    // The program is found in the grant's first search folder for this platform, and a call starts it from there.
    rig.post("reply with the word ready");
    const started = await rig.server(0);
    assert.ok(started.child.program.includes(".opencode"), `the process did not start from a search folder: ${started.child.program}`);
  }));

/** The recorded gate input before @p tool with its arguments replaced by @p args. */
function gateInputWith(tool, args) {
  const input = structuredClone(gateInput(gateInputs(), "before", tool, 0));
  assert.ok(input, `the recording holds no ${tool} input`);
  input.args = args;
  return input;
}

// A path the model puts under another name than the tool's own (path, file_path, file) means the same file: the call is served as the read of
// that file, as the call with the tool's own name is, and not refused for the spelling.
test("OpencodeCli.AReadWithItsPathUnderAnotherNameIsServedAsTheRead", () =>
  withPlugin({}, async (rig) => {
    const { process } = await startedAs(rig, "gate-agent");
    await playOpen(recordedReplay("server.ndjson"), process);
    for (const name of ["path", "file_path", "file"]) {
      const seen = await rig.throughTheHandler(gateInputWith("read", { [name]: "<session>/notes.txt" }));
      assert.ok(seen.served, `${name}: the read was answered without being served: ${JSON.stringify(seen.answer)}`);
      assert.equal(seen.served.served_tool, "read_file", name);
      assert.deepEqual(seen.served.args, { path: "<session>/notes.txt" }, name);
      assert.equal(seen.served.rewrite_key, "filePath", `${name}: the rewrite is of the tool's own argument`);
      assert.ok(gateAllows(seen.answer), `${name}: ${JSON.stringify(seen.answer)}`);
    }
  }));

// The same for the tools that write: edit and write take the file under the other names too.
test("OpencodeCli.AnEditAndAWriteWithTheirPathUnderAnotherNameAreServed", () =>
  withPlugin({}, async (rig) => {
    const { process } = await startedAs(rig, "gate-agent");
    await playOpen(recordedReplay("server.ndjson"), process);
    const edit = await rig.throughTheHandler(gateInputWith("edit", { path: "<session>/notes.txt", oldString: "line two", newString: "line TWO" }));
    assert.ok(edit.served, JSON.stringify(edit.answer));
    assert.equal(edit.served.served_tool, "replace_text");
    assert.equal(edit.served.args.path, "<session>/notes.txt");
    assert.equal(edit.served.rewrite_key, "filePath");
    const write = await rig.throughTheHandler(gateInputWith("write", { file_path: "<session>/new.txt", content: "fresh\n" }));
    assert.ok(write.served, JSON.stringify(write.answer));
    assert.equal(write.served.served_tool, "create_file");
    assert.equal(write.served.args.path, "<session>/new.txt");
    assert.equal(write.served.rewrite_key, "filePath");
  }));

// A read that names its file as the tool does is served as before, and a read that names no file at all under any name is still refused.
test("OpencodeCli.AReadWithItsOwnNameIsServedAndOneWithNoFileIsRefused", () =>
  withPlugin({}, async (rig) => {
    const { process } = await startedAs(rig, "gate-agent");
    await playOpen(recordedReplay("server.ndjson"), process);
    const own = await rig.throughTheHandler(gateInputWith("read", { filePath: "<session>/notes.txt" }));
    assert.ok(own.served, JSON.stringify(own.answer));
    assert.deepEqual(own.served.args, { path: "<session>/notes.txt" });
    const none = await rig.throughTheHandler(gateInputWith("read", { limit: 5 }));
    assert.equal(none.served, undefined, "a read naming no file was served");

    // The tools whose inputs no recording holds are filled the way the table says (written from the functions): a read's window, an edit of
    // every match, a search with no query refused.
    const window = await rig.throughTheHandler(gateInputWith("read", { filePath: "notes.txt", offset: 3, limit: 5 }));
    assert.deepEqual(window.served.args, { path: "notes.txt", from: "3", to: "7" });
    const zero = await rig.throughTheHandler(gateInputWith("read", { filePath: "notes.txt", offset: 0 }));
    assert.deepEqual(zero.served.args, { path: "notes.txt", from: "1" });
    const every = await rig.throughTheHandler(gateInputWith("edit", { filePath: "notes.txt", oldString: "a", newString: "b", replaceAll: true }));
    assert.deepEqual(every.served.args, { path: "notes.txt", old: "a", new: "b", all: true });
    const unasked = await rig.throughTheHandler({ ...gateInputWith("webfetch", {}), tool: "websearch", args: {} });
    assert.equal(unasked.served?.refusal, "serve.denied", "a search with no query was not refused");

    // Which other names an argument goes by is the plugin's data, in the facts of the tool: the code lists none.
    const tools = pluginFacts().tools;
    for (const tool of ["read", "edit", "write"]) {
      const names = tools[tool]?.aliases?.filePath;
      assert.ok(Array.isArray(names) && names.length > 0, `${tool}: the facts list no other name for filePath`);
      for (const name of ["path", "file_path", "file"]) assert.ok(names.includes(name), `${tool}: ${name} is not listed for filePath`);
    }
    for (const tool of ["glob", "grep"]) {
      const names = tools[tool]?.aliases?.path;
      assert.ok(Array.isArray(names) && names.length > 0, `${tool}: the facts list no other name for path`);
    }
    const code = pluginText("lib/vendor.js");
    assert.notEqual(code, "");
    for (const word of ["file_path", "\"file\""]) assert.ok(!code.includes(word), `the plugin's code names the alias ${word}`);
  }));

// The words the model wrote before its tool call are narration: the call's reply is the message it wrote after the last tool call, so a
// one-word answer is read as that word and not as the narration joined to it.
test("OpencodeCli.TheReplyIsTheMessageAfterTheLastToolCall", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "narration-agent");
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    // A message of the model's before the recorded read: its narration.
    process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "SESSION-1",
      update: { sessionUpdate: "agent_message_chunk", messageId: "MESSAGE-0", content: { type: "text", text: "Simple Fix" } } } })}\n`);
    assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.content, "The first line is line one.", "the narration before the tool call joined the reply");
  }));

// OpenCode ends a prompt that ran into its output limit with the stop reason max_tokens. The turn that folds from it finishes as "length", the
// one word the plugins use for a reply that stopped at its limit, and not as a plain stop.
test("CliPluginOpencode.AStopReasonMaxTokensIsLength", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "limit-agent");
    const recorded = readCapture("opencode_cli", "server.ndjson");
    assert.ok(recorded.includes("\"stopReason\":\"end_turn\""), "the recorded turn holds no stop reason to read");
    const replay = AcpReplay.ofNdjson(recorded.replace("\"stopReason\":\"end_turn\"", "\"stopReason\":\"max_tokens\""));
    await playOpen(replay, process);
    assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.finish_reason, "length", "a prompt that stopped at max_tokens did not finish as length");
  }));

// OpenCode, Grok and Codex start every agent, a named conversation and a plain call alike, as a session of the one server the process runs.
// Their process block therefore carries no list of subagents to start and has no host seat: every field a session can differ in, the model
// first, is a field of the session itself.
test("CliPlugins.OpenCodeGrokAndCodexStartEveryAgentAsASessionOfTheOneServer", () =>
  withPlugin({}, async (rig) => {
    const block = pluginFacts().process ?? {};
    assert.ok((block.carries ?? []).includes("server"), "opencode_cli does not run one server");
    assert.ok(!(block.carries ?? []).includes("subagents"), "opencode_cli carries a list of subagents in its process start");
    assert.ok(!("host" in block), "opencode_cli keeps a host seat for subagents");
    assert.ok((block.per_session ?? []).includes("model"), "opencode_cli does not open each session on its own model");
    assert.ok(!(block.per_session ?? []).includes("subagent"), "opencode_cli lists a field only a started subagent set");

    // What those data decide, through the host: a plain call and a named conversation of one agent are two sessions of the one process, each
    // opened on a session/new of its own, and no second process is started for either.
    const { token } = await rig.engine.agent("session-agent");
    const plain = rig.post("count to ten", { agentToken: token });
    const process = await rig.server(0);
    await awaitWritten(rig, process, "session/new", 1);
    const named = rig.post("name the first harbour", { conversation: "plan-run-1", agentToken: token, messages: [message("user", "name the first harbour")] });
    await awaitWritten(rig, process, "session/new", 2);
    assert.equal(rig.servers.length, 1, "a named conversation started a process of its own");
    assert.equal(rig.started.length, 1, "more than one process was started for two agents");
    const opened = withMethod(process.lines(), "session/new");
    assert.equal(opened.length, 2, "the two agents were not two sessions of the one process");
    assert.notEqual(opened[0].id, opened[1].id);
    rig.engine.stop_turn(await plain.asked).catch(() => {});
    rig.engine.stop_turn(await named.asked).catch(() => {});
  }));
