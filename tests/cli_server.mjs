// The made-up server behind one scripted child, and the loading of this plugin on the cli_host library: the Node side of what the
// C++ cases of the plugin had in tests/support/cli_host_rig.h. (The helpers are cli_host's own, copied: a plugin's tests never import
// across plugin folders.)
// SPDX-License-Identifier: Apache-2.0
//
// The fixtures' server speaks one JSON object per stdin line ({"open": <call>, "text": <opening>, ...} to open a call,
// {"stop": <call>} to interrupt it) and prints {"events": [...]} lines whose events name their call.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { caseEngine } from "./beethoven.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** The folder of the vendor fixture @p name (the plugin's own, under tests/fixtures). */
export const fixture = (name) => join(here, "fixtures", name).replaceAll("\\", "/");

/** The role every call a case sends is made for unless it names another: the library refuses a call that names none. */
export const ROLE = "file_worker";

/** A vendor's cli.json text with every mode marked proven, as a case that needs fewer modes edits it and loads it again. */
export function provenFacts(name, edit = () => {}) {
  const facts = JSON.parse(readFileSync(join(fixture(name), "cli.json"), "utf8"));
  for (const mode of Object.values(facts.modes ?? {})) mode.served = "proven";
  edit(facts);
  return JSON.stringify(facts);
}

/**
 * An engine with the library and the vendor fixture @p name loaded, as the rig loaded them: every mode of the vendor's
 * facts proven, its program found at /ram/bin/<program>. @p options.settings is the user's overlay, @p options.edit
 * changes the facts before they are loaded. Answers the engine and what the load answered.
 */
export async function loadVendor(name = "hosted_echo_shared", options = {}) {
  const engine = await caseEngine();
  try {
    // The serve exits the library reaches: a key it opens for its process is opened with a stage folder of its own.
    engine.onExit("serve", (frame) => {
      if (frame.op === "open_key") {
        return { ok: true, stage_root: `/ram/served/${frame.key}/project`, working_dir: "", server_name: "bvn", served: [] };
      }
      return {};
    });
    const manifest = JSON.parse(readFileSync(join(fixture(name), "plugin.json"), "utf8"));
    // The programs the run pins: the manifest's own at /ram/bin, unless the case names its own (none: the program is nowhere).
    const programs = {};
    if (options.programs === undefined) for (const program of manifest.capabilities?.process?.programs ?? []) programs[program] = `/ram/bin/${program}`;
    else Object.assign(programs, options.programs);
    const started = await engine.load({
      folder: fixture(name),
      libraries: { cli_host: engine.library("cli_host") },
      // A case that edits the vendor's facts loads the edited text in place of the file (the judgement hashes it too).
      files: options.edit ? { "cli.json": provenFacts(name, options.edit) } : {},
      programs,
      // False: no program is pinned to its path, so a program is found at the hint a plugin gives (a route's own program).
      pin_programs: options.pinPrograms,
      // A pin that names another file than the located one, a prompt section's own text, and the relay's path (see the run mode's load frame).
      pinned_programs: options.pinnedPrograms,
      prompts: options.prompts,
      relay_image: options.relayImage,
      settings: options.settings,
      // The library's own settings (auto_update, ...) stand before the plugin starts, so the library's first read sees them.
      library_settings: options.librarySettings,
    });
    return { engine, started, id: manifest.id, route: `${manifest.id}` };
  } catch (failure) {
    engine.stop(); // a load that failed leaves no engine behind
    throw failure;
  }
}

/** The ask params of one turn on the vendor's route, as the host's client posts them: the text, the route and the call's role. */
export function turn(vendor, text, extra = {}) {
  return {
    provider: vendor.id,
    route: "slice_route",
    model: "large",
    base_url: "",
    api_key_env: "",
    has_key: false,
    key_stamp: "",
    route_key: "slice_route.ini",
    job_id: "",
    role: ROLE,
    effort: "",
    json_mode: false,
    served_tools: [],
    use: "call",
    watched: false,
    heartbeat_note_ms: 0,
    conversation: "",
    messages: [{ role: "user", content: text, text, segments: [] }],
    ...extra,
  };
}

/** The server behind @p child (a played child of the helper). */
export function server(child) {
  const open = (lines, text) => {
    for (const line of lines) {
      if (line && typeof line === "object" && "open" in line) {
        const opening = String(line.text ?? "");
        if (opening.endsWith(text)) return line.open;
      }
    }
    return "";
  };
  const self = {
    child,
    /** Answers once the child's stdin holds @p count whole lines. */
    awaitLines: (count) => child.awaitLines(count),
    /** Every whole line written to the child's stdin so far, parsed; a line that is not JSON stays text. */
    lines: () => child.lines(),
    /** The id of the call whose open line carries an opening that ends with @p text; empty when none was written. */
    callOf: (text) => open(child.lines(), text),
    /** Answers with the id of the call whose open line ends with @p text, once it was written. */
    awaitCall: async (text) => {
      await child.awaitStdin(() => open(child.lines(), text) !== "");
      return open(child.lines(), text);
    },
    /** How many lines naming @p field (open, send or stop) with the value @p call were written. */
    linesWith: (field, call) => child.lines().filter((line) => line && typeof line === "object" && line[field] === call).length,
    /** Prints one stdout line holding @p events (an array of events). */
    say: (events) => child.line(JSON.stringify({ events })),
    /** Prints a call's whole answer: a reply of @p text, a usage of 7 input tokens (2 of them cached) and 3 output tokens, and the turn's end. */
    answer: (call, text) =>
      self.say([
        { name: "reply", call, text },
        { name: "usage", call, input: 7, cached: 2, output: 3 },
        { name: "turn_end", call },
      ]),
    /** Prints @p bytes on the child's stdout exactly as given (a line of the CLI's own protocol is printed whole with its line end). */
    printRaw: (bytes) => child.raw(bytes),
    /** The process writes @p text to its stderr. */
    printStderr: (text) => child.err(text),
    /** The process exits with @p code. */
    exit: (code, options) => child.exit(code, options),
    killed: () => child.killed,
  };
  return self;
}

/** The folder of the cli_host library a case judges: the checkout BVN_PLUGIN_CHECKOUTS names, else this repository. */
export function libraryDir() {
  const checkouts = process.env.BVN_PLUGIN_CHECKOUTS;
  return checkouts ? join(checkouts, "cli_host") : join(here, "..", "..", "cli_host");
}

/** The text of the file @p relative of the library a case judges. */
export const libraryFile = (relative) => readFileSync(join(libraryDir(), relative), "utf8");

/** The facts (cli.json) of the product's vendor plugin @p id, parsed, from the checkouts the case judges. */
export function vendorFacts(id) {
  const checkouts = process.env.BVN_PLUGIN_CHECKOUTS;
  const folder = checkouts ? join(checkouts, id) : join(here, "..", "..", id);
  return JSON.parse(readFileSync(join(folder, "cli.json"), "utf8"));
}

/**
 * Answers the host calls a script makes in the plugin's module world (the run's `module_op` exit) as a double of the host: the
 * facts file, the clock, a folder, timers and a process start, with `case.started` and `case.timer` telling what it has seen.
 * Answers what it has seen: { started, timer } (the processes started, the last timer's name).
 */
export function hostDouble(engine) {
  const seen = { started: 0, timer: "" };
  const ok = (result = {}) => ({ ok: true, result, error_token: "" });
  engine.onExit("module_op", (frame) => {
    const args = frame.args ?? {};
    switch (frame.op) {
      case "asset.read": return ok({ text: JSON.stringify({ binary: "fake", modes: { server: {} } }) });
      case "clock.now": return ok({ ms: 0 });
      case "folder.make": return ok({ folder: "folder-1", path: "folder-1" });
      case "timer.set": seen.timer = args.id ?? ""; return ok();
      case "process.start": seen.started += 1; return ok({ process: `process-${seen.started}` });
      case "case.started": return ok({ count: seen.started });
      case "case.timer": return ok({ id: seen.timer });
      case "timer.cancel": case "event.publish": case "folder.remove": case "process.kill": case "process.write": case "turn.delta":
        return ok();
      default: return { ok: false, result: null, error_token: "unavailable" };
    }
  });
  return seen;
}

// ---- this plugin, loaded as a product plugin on the library ----------------------------------------------------------------------------

/** The folder of this plugin (the checkout BVN_PLUGIN_CHECKOUTS names, else the tests' parent), as the engine loads it. */
export const pluginDir = (process.env.BVN_PLUGIN_CHECKOUTS ? join(process.env.BVN_PLUGIN_CHECKOUTS, "opencode_cli") : join(here, "..")).replaceAll("\\", "/");

/** This plugin's facts, its committed cli.json parsed. */
export const facts = () => JSON.parse(readFileSync(join(pluginDir, "cli.json"), "utf8"));

/** The manifest of this plugin. */
export const manifest = () => JSON.parse(readFileSync(join(pluginDir, "plugin.json"), "utf8"));

/**
 * An engine with this plugin and the cli_host library loaded as a product plugin: its facts stand as its folder holds them (no mode is
 * proven for the case), its program is found at /ram/bin/<program>. @p options: edit (changes the facts before they are loaded), settings,
 * librarySettings, programs, files (more files in place of the folder's), host ("windows" or "posix": the platform the plugin is told it
 * runs on). Answers { engine, started, id }.
 */
export async function loadProduct(options = {}) {
  const engine = await caseEngine();
  try {
    engine.onExit("serve", (frame) => (frame.op === "open_key"
      ? { ok: true, stage_root: `/ram/served/${frame.key}/project`, working_dir: "", server_name: "bvn", served: [] } : {}));
    const info = manifest();
    const programs = {};
    if (options.programs === undefined) for (const program of info.capabilities?.process?.programs ?? []) programs[program] = `/ram/bin/${program}`;
    else Object.assign(programs, options.programs);
    const files = { ...(options.files ?? {}) };
    if (options.edit) {
      const edited = facts();
      options.edit(edited);
      files["cli.json"] = JSON.stringify(edited);
    }
    const started = await engine.load({
      folder: pluginDir,
      libraries: { cli_host: engine.library("cli_host") },
      files,
      programs,
      pin_programs: options.pinPrograms,
      pinned_programs: options.pinnedPrograms,
      prompts: options.prompts,
      relay_image: options.relayImage,
      settings: options.settings,
      library_settings: options.librarySettings,
      host: options.host,
      search_folders: options.searchFolders,
    });
    return { engine, started, id: info.id, route: info.id };
  } catch (failure) {
    engine.stop();
    throw failure;
  }
}
