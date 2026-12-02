// The rig of this plugin's cases: the plugin loaded on the cli_host library (loadProduct), the processes and short commands it
// spawns, the installer's runs and the login console played by hand, and the helpers every case file shares.
// SPDX-License-Identifier: Apache-2.0
//
// A short command is a child the engine spawns in the mode `run`; a process of a call is one it spawns in the mode `start`. The clock
// moves only by `engine.advance`. Nothing waits on real time: every wait is an event the case names.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { facts as pluginFacts, loadProduct, pluginDir, server, turn } from "./cli_server.mjs";
import { AcpReplay, readCapture } from "./acp_replay.mjs";

/** The model of the recorded turns, and one the facts' table holds today. */
export const FREE_MODEL = "opencode/glm-5.3-flash-free";
export const TABLE_MODEL = "opencode/deepseek-v4.1-flash-free";

export const message = (role, content) => ({ role, content, text: content, segments: [] });

/** The committed text of a file of the plugin. */
export const pluginText = (relative) => readFileSync(join(pluginDir, relative), "utf8");
export const pluginJson = (relative) => JSON.parse(pluginText(relative));

/** The ids of the facts' model table, in its order, and those it starts on. */
export const tableIds = (facts = pluginFacts()) => (facts.models ?? []).filter((one) => typeof one?.id === "string").map((one) => one.id);
export const tableIdsOn = (facts = pluginFacts()) => (facts.models ?? []).filter((one) => typeof one?.id === "string" && one.on === true).map((one) => one.id);

/** No model-list command in the facts: the case that is about something else starts no listing. */
export const noListing = (facts) => { facts.list_models_args = []; };

/**
 * An engine with the plugin loaded on facts edited by @p options.edit (the model-list command is taken out unless @p options.lists);
 * @p body gets the rig: `post(text, extra)` a call (the post's promise), `server(i)` the made-up server of the i-th process of a call,
 * `finishRun(printed, code)` ends the oldest short command still running, `runs`/`servers`/`started`, `installs`, `consoles`,
 * `settle()` a barrier on the plugin's lane, `stateFile(name)` the path the plugin keeps a state in.
 */
export async function withPlugin(options, body) {
  const { lists = false, edit, ...rest } = options;
  const vendor = await loadProduct({
    ...rest,
    edit: (facts) => {
      if (!lists) noListing(facts);
      if (edit) edit(facts);
    },
  });
  const { engine } = vendor;
  const started = [];
  const runs = [];
  const servers = [];
  engine.onExit("spawn", (child, frame) => {
    started.push(child);
    (frame.mode === "run" ? runs : servers).push(child);
    // A child the library kills ends with its kill, unless the case says it outlives it (child.ignoreKill).
    child.awaitStdin((one) => one.killed).then(() => { if (!child.ignoreKill && !child.exited) child.exit(0); }, () => {});
    engine.poke();
  });
  // The serve exit: every key opened, serve and permission put to the caller is kept, and the verdicts are the case's.
  const state = { verdict: { allow: true }, permitVerdict: { allow: true }, serves: [], permits: [], opens: [] };
  engine.onExit("serve", (frame) => {
    if (frame.op === "open_key") {
      state.opens.push(frame);
      return { ok: true, stage_root: `/ram/served/${frame.key}/project`, working_dir: "", server_name: "bvn", served: [] };
    }
    if (frame.op === "serve") {
      state.serves.push(frame);
      engine.poke();
      return state.verdict;
    }
    if (frame.op === "permit") {
      state.permits.push(frame);
      engine.poke();
      return state.permitVerdict;
    }
    return {};
  });
  const installs = [];
  engine.onExit("install", (frame) => new Promise((resolve) => {
    installs.push({ plugin: frame.plugin, argv: frame.argv, finish: (code) => resolve({ code }) });
    engine.poke();
  }));
  const consoles = { opened: [], windows: [], closed: 0, early: 0 };
  engine.onExit("console", (frame) => {
    if (frame.op === "start") {
      consoles.opened.push({ program: frame.program, args: frame.args });
      engine.poke();
      return { ok: true };
    }
    if (consoles.early > 0) { consoles.early -= 1; return {}; }
    return new Promise((resolve) => { consoles.windows.push(resolve); });
  });
  const rig = {
    engine, vendor, runs, servers, started, installs, consoles, state,
    id: vendor.id,
    /** The session folder of the process the plugin started (the folder its start wrote .bvn/ into); undefined before. */
    async sessionDir(index = 0) {
      const writes = (await engine.folderLog()).writes.filter((path) => path.endsWith("/.bvn/opencode.json"));
      return writes[index] === undefined ? undefined : writes[index].slice(0, -"/.bvn/opencode.json".length);
    },
    /** The gate input @p input sent on relay key number @p key as the CLI's hook command sends it; answers the printed text parsed
     *  (the text itself when it is not JSON). */
    async hookOf(input, key = 0) {
      const answer = await engine.hook(`run-key-${key + 1}`, typeof input === "string" ? input : JSON.stringify(input));
      try { return JSON.parse(answer.out); } catch { return answer.out; }
    },
    /** Sends @p input as hookOf does and answers { served, answer }: the call the serve exit was handed for it (none when it was answered
     *  without one) and the printed answer. */
    async throughTheHandler(input, key = 0) {
      const before = state.serves.length;
      const answer = await rig.hookOf(input, key);
      return { served: state.serves.length > before ? state.serves[before] : undefined, answer };
    },
    post(text, extra = {}) {
      const call = engine.post(turn(vendor, text, { model: FREE_MODEL, messages: [message("user", text)], ...extra }), extra.agentToken);
      call.catch(() => {});
      return call;
    },
    /** The process of a call number @p index (waits for it); a made-up server. */
    async server(index) {
      await engine.changed(() => servers.length > index, `process ${index} of a call`);
      return server(servers[index]);
    },
    awaitRuns: (count) => engine.changed(() => runs.length >= count, `${count} short command(s)`),
    /** Ends the oldest short command still running with @p printed on its output and @p code, and answers once the end was told. */
    async finishRun(printed = "", code = 0) {
      await engine.changed(() => runs.some((one) => !one.exited), "a short command to end");
      const child = runs.find((one) => !one.exited);
      if (printed !== "") child.raw(printed);
      const told = engine.told.length + 1;
      child.exit(code);
      await engine.awaitTold(told);
    },
    awaitInstalls: (count) => engine.changed(() => installs.length >= count, `${count} installer run(s)`),
    awaitOpened: (count) => engine.changed(() => consoles.opened.length >= count, `${count} console(s) opened`),
    closeWindow() {
      consoles.closed += 1;
      const waiting = consoles.windows.splice(0);
      if (waiting.length === 0) consoles.early += 1;
      for (const one of waiting) one({});
    },
    settle: () => engine.ask("account", "status", {}),
    /** The routes the plugin brings now. */
    routes: async () => (await engine.routes(5000)).body.routes,
    /** The path the plugin keeps its state @p name in, once it wrote it (undefined before). */
    async stateFile(name) {
      return (await engine.folderLog()).writes.find((path) => path.endsWith(`/state/${name}.json`));
    },
    /** The text of the file the plugin wrote at a path ending @p suffix (the newest), undefined when none. */
    async written(suffix) {
      const writes = (await engine.folderLog()).writes.filter((path) => path.endsWith(suffix));
      return writes.length === 0 ? undefined : (await engine.folderRead(writes[writes.length - 1])).text;
    },
  };
  try {
    await body(rig);
  } finally {
    engine.stop();
  }
}

// ---- the recorded captures and the made-up CLI's lines -------------------------------------------------------------------------------

/** The recorded lines of the capture @p file (one JSON object a line), parsed. */
export function recordedLines(file) {
  const lines = readCapture("opencode_cli", file).split(/\r?\n/).filter((line) => line !== "").map((line) => JSON.parse(line));
  assert.ok(lines.length > 0, `no recorded lines in ${file}`);
  return lines;
}

/** The replay of the older tagged recording @p file (server.ndjson, mcp.ndjson). */
export const recordedReplay = (file) => AcpReplay.ofNdjson(readCapture("opencode_cli", file));

/** The recorded gate inputs of the server mode (server_hooks.ndjson). */
export const gateInputs = () => recordedLines("server_hooks.ndjson");

/** The @p nth recorded gate input of event @p event for tool @p tool (any tool when empty); undefined when there is none. */
export function gateInput(inputs, event, tool, nth = 0) {
  let left = nth;
  for (const input of inputs) {
    if (input.event !== event || (tool !== "" && input.tool !== tool)) continue;
    if (left === 0) return input;
    left -= 1;
  }
  return undefined;
}

/** The lines of @p lines whose method is @p method, in order. */
export const withMethod = (lines, method) => lines.filter((line) => line && typeof line === "object" && line.method === method);

/** Waits until the library has written @p count messages of @p method to @p process. */
export const awaitWritten = (rig, process, method, count) =>
  rig.engine.changed(() => withMethod(process.lines(), method).length >= count, `${count} ${method} message(s)`);

/** The text member @p key of a message's params, empty when it has none. */
export const paramOf = (message, key) => (typeof message?.params?.[key] === "string" ? message.params[key] : "");

/** The text of a prompt request's first block, empty when it has none. */
export const promptTextOf = (message) => (Array.isArray(message?.params?.prompt) && message.params.prompt.length > 0 ? String(message.params.prompt[0].text ?? "") : "");

/** The library's answer to the CLI's own request @p id (a line with that id and no method). */
export async function answerTo(rig, process, id) {
  const find = () => process.lines().find((line) => line && typeof line === "object" && line.method === undefined && line.id === id);
  await rig.engine.changed(() => find() !== undefined, `the library's answer to the CLI's request ${id}`);
  return find();
}

/** The relay's words for a hook of the process whose folder is @p dir, as the relay service writes them. */
export const relayWords = (dir, mode) => ["/opt/bvn/bvn_relay", mode, "--conf", `${dir}/bvn_relay.json`];

/** Plays the opening of a recorded call (the initialize and the session/new, each with its answer) and waits until the library has read the
 *  session's answer: the line it writes for the session (its prompt, or its model switch) is there. From then on the plugin knows the
 *  session, so a gate input that names it finds its call. */
export async function playOpen(replay, process) {
  assert.ok(await replay.playUntil(process, replay.stepOf("session/new") + 2), replay.why);
  await process.awaitLines(3);
}

/** Prints the CLI's answer to the request the library wrote as line @p index of @p process's stdin: @p result under the request's own id. */
export function answerLine(process, index, result) {
  const request = process.lines()[index];
  process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
}

/** Answers the initialize request the library opens the process with (line 0), once it is written. */
export async function answerInitialize(process) {
  await process.awaitLines(1);
  answerLine(process, 0, { protocolVersion: 1 });
}

/** Answers the @p nth (from 1) session/new the library wrote with a session named @p session, on the model the turn asked for. */
export async function answerNewSession(rig, process, nth, session, model = FREE_MODEL) {
  await awaitWritten(rig, process, "session/new", nth);
  const opened = withMethod(process.lines(), "session/new")[nth - 1];
  process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: opened.id, result: { sessionId: session, configOptions: [{ id: "model", currentValue: model }] } })}\n`);
}

/** Prints the reply @p text of session @p session and answers the @p nth (from 1) session/prompt the library wrote. */
export async function answerPrompt(rig, process, nth, session, text) {
  await awaitWritten(rig, process, "session/prompt", nth);
  const prompted = withMethod(process.lines(), "session/prompt")[nth - 1];
  process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: session, update: {
    sessionUpdate: "agent_message_chunk", messageId: `MESSAGE-${nth}`, content: { type: "text", text } } } })}\n`);
  process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: prompted.id, result: { stopReason: "end_turn" } })}\n`);
}

/** The WARN lines of @p logged that hold @p text. */
export const warned = (logged, text) => logged.filter((line) => line.includes("[WARN ") && line.includes(text)).length;

// ---- reading a recorded run --------------------------------------------------------------------------------------------------------------

/** The models the captures of several agents in one process ran on. */
export const GLM = "bvnollama/glm-5.3-flash:cloud";
export const LOCAL = "bvnollama/minicpm5-custom:latest";

/** The JSON capture @p file, parsed. */
export const capture = (file) => JSON.parse(readCapture("opencode_cli", file));

/** The run tagged @p tag of a process capture. */
export function runOf(parsed, tag) {
  const run = parsed.runs.find((one) => one.tag === tag);
  assert.ok(run, `the capture holds no run tagged ${tag}`);
  return run;
}

/** The text of the first prompt the recording's driver sent to session @p session, empty when it sent none. */
export function recordedPromptOf(protocol, session) {
  for (const step of protocol) {
    const line = step.line;
    if (step.dir === "out" && line?.method === "session/prompt" && line.params?.sessionId === session) return promptTextOf(line);
  }
  return "";
}

/** What a recorded run says each session's turns gave: the text of each turn that had any, by the session's id. A turn's text is its last
 *  message: chunks that follow a tool call replace the ones before it. */
export function sessionTurns(protocol) {
  const turns = new Map();
  const prompted = new Map();
  const soFar = new Map();
  const afterTool = new Set();
  for (const step of protocol) {
    const line = step.line;
    if (line === null || typeof line !== "object") continue;
    const method = typeof line.method === "string" ? line.method : "";
    if (step.dir === "out" && method === "session/prompt") {
      prompted.set(line.id, line.params?.sessionId ?? "");
    } else if (step.dir === "in" && method === "session/update") {
      const update = line.params?.update ?? {};
      const session = line.params?.sessionId ?? "";
      if (update.sessionUpdate === "tool_call") {
        afterTool.add(session);
      } else if (update.sessionUpdate === "agent_message_chunk") {
        if (afterTool.delete(session)) soFar.set(session, "");
        soFar.set(session, (soFar.get(session) ?? "") + (update.content?.text ?? ""));
      }
    } else if (step.dir === "in" && method === "" && "result" in line && prompted.has(line.id)) {
      const session = prompted.get(line.id);
      const text = soFar.get(session) ?? "";
      if (!turns.has(session)) turns.set(session, []);
      if (text !== "") turns.get(session).push(text);
      soFar.set(session, "");
      afterTool.delete(session);
    }
  }
  return turns;
}

/** The first turn's reply of session @p session in @p protocol, empty when it had none. */
export const firstReplyOf = (protocol, session) => sessionTurns(protocol).get(session)?.[0] ?? "";

/** Prints the CLI's answer to the first session/new the library wrote with a session named SESSION-A, the model option reporting
 *  @p current as its current value and offering the models @p offered (each a value with a name, as the CLI lists them). */
export function answerNewSessionOffering(process, current, offered) {
  const opened = withMethod(process.lines(), "session/new")[0];
  process.printRaw(`${JSON.stringify({ jsonrpc: "2.0", id: opened.id, result: { sessionId: "SESSION-A", configOptions: [
    { id: "model", type: "select", currentValue: current, options: offered.map((value) => ({ value, name: value })) }] } })}\n`);
}

// ---- the plugin's own module -------------------------------------------------------------------------------------------------------------

/** Runs @p body in the plugin's module world after `import * as v from "./lib/vendor.js"` (the translator the plugin hands the library) and
 *  answers the JSON the body left in globalThis.bvnCase, parsed. The body of a case is the translator's own call, never a copy of it. */
export async function runVendor(engine, body) {
  const answer = await engine.script(`import * as v from "./lib/vendor.js";\n${body}`);
  assert.equal(answer.error, undefined, answer.error);
  return typeof answer.value === "string" ? JSON.parse(answer.value) : answer.value;
}
