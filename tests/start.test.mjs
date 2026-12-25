// The plugin on the library, its start, the user's logins, the free quota and the gate's text (split from cli.test.mjs along its section comments; the suite notes follow).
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

const NAME_KEY = "web_opencode_cli__display_name";

/** The shared names of the facts' model table: id to name, for each entry that names one. */
const tableNames = (facts = pluginFacts()) => Object.fromEntries((facts.models ?? []).filter((one) => typeof one?.id === "string" && typeof one.name === "string").map((one) => [one.id, one.name]));

/** One model as `opencode models --verbose` prints it: the id line (provider/id), then the model's JSON object, indented. */
function listingOf(provider, id, status, input, output, toolcall, limit) {
  const model = { id, providerID: provider, name: id, status, cost: { input, output, cache: { read: 0, write: 0 } }, limit,
    capabilities: { temperature: true, reasoning: true, toolcall } };
  return `${provider}/${id}\n${JSON.stringify(model, null, 2)}\n`;
}

/** What the CLI prints for a few models: two it offers free with tools (one with no context named), and one each of a paid model, one
 *  that is not active, a free one that cannot call tools, and a free one of another provider. */
const verboseListing = () =>
  listingOf("opencode", "beam-free", "active", 0, 0, true, { context: 1048576, output: 131072 }) +
  listingOf("opencode", "big-pickle", "active", 0, 0, true, { context: 200000, output: 32000 }) +
  listingOf("opencode", "claude-sonnet-5", "active", 2, 10, true, { context: 1000000 }) +
  listingOf("opencode", "retired-free", "deprecated", 0, 0, true, { context: 8000 }) +
  listingOf("opencode", "talker-free", "active", 0, 0, false, { context: 8000 }) +
  listingOf("opencode-go", "beam-free", "active", 0, 0, true, { context: 1048576 }) +
  listingOf("opencode", "nolimit-free", "active", 0, 0, true, {});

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

/** Presses Install in the plugin's section and says yes to the question; answers the question once the installer runs. */
async function pressInstall(rig) {
  await rig.engine.ask("account", "status", {});
  await rig.engine.press("install", "install");
  const [asked] = await rig.engine.awaitConsents(1);
  rig.engine.answerConsent(asked.id, "yes");
  await rig.awaitInstalls(1);
  return asked;
}

/** The command of the install target the manifest registers for @p platform ("windows" or "posix"). */
const installCommand = (platform) => {
  const target = manifest().targets.install[platform];
  return [target.program, ...target.args];
};

// ---- the plugin on the library ---------------------------------------------------------------------------------------------------------

// The product plugin's folder loads on the library: it requires cli_host, its manifest grants what the library calls (the installer among
// them, since an install from a minted id runs installer.run) and no loopback, and it starts and provides every slot a CLI on the library
// provides: the cli style, a route source and an account.
test("OpencodeCli.TheProductPluginStartsOnTheLibraryAndProvidesEverySlot", () =>
  withPlugin({}, async ({ engine, vendor }) => {
    const info = manifest();
    assert.deepEqual(info.requires, ["cli_host"]);
    assert.equal(info.memory_mb, 64);
    for (const slot of ["llm_style", "route_source", "account"]) assert.ok(slot in info.provides, `opencode_cli does not provide ${slot}`);
    assert.ok(!("outside_coordinator" in info.provides), "opencode_cli still provides the retired slot");
    assert.deepEqual(info.provides.llm_style.styles, ["cli"]);
    for (const grant of ["process", "folder", "relay", "serve", "clock", "usage", "config", "prompts", "console", "installer", "locale"]) {
      assert.ok(grant in info.capabilities, `opencode_cli is not granted ${grant}`);
    }
    assert.ok(!("loopback" in info.capabilities), "opencode_cli has no loopback mode, so it needs no loopback grant");
    assert.deepEqual(info.capabilities.process.programs, ["opencode"]);
    assert.equal(info.capabilities.locale.prefix, "web_opencode_cli__");
    assert.equal(vendor.started.id, "opencode_cli", "the library or opencode_cli did not load");
    assert.deepEqual(vendor.started.libraries, ["cli_host"]);
    // The route source and the account answer: the plugin provides both (and the cli style, which every route is served on).
    assert.ok(Array.isArray((await engine.routes(5000)).body.routes), "opencode_cli provides no route source");
    assert.equal((await engine.ask("account", "status", {})).body.display_name, NAME_KEY, "opencode_cli provides no account");
    assert.ok((await engine.routes(5000)).body.routes.every((route) => route.api_style === "cli"), "opencode_cli provides no llm_style cli");
  }));

// The routes the library brings are the ones the old engine generated for a CLI plugin: one for each model, registered under the model's
// shared name, keyed plugin:opencode_cli/<model>, served on the cli style, and each one carries every call (one process carries them all,
// so a route's calls are not cut).
test("OpencodeCli.ItsRoutesAreTheOnesTheOldEngineGenerated", () =>
  withPlugin({}, async (rig) => {
    const facts = pluginFacts();
    const models = tableIds(facts);
    const names = tableNames(facts);
    assert.equal(models.length, 12);
    const routes = await rig.routes();
    assert.equal(routes.length, models.length, "one route for each model of the facts");
    for (const model of models) {
      const route = routes.find((one) => one.model === model);
      assert.ok(route, `no route was brought for the model ${model}`);
      assert.equal(route.register, names[model]);
      assert.equal(route.shared_name, names[model]);
      assert.equal(route.key, `plugin:opencode_cli/${model}`);
      assert.equal(route.api_style, "cli");
      assert.equal(route.base_url, "");
      assert.equal(route.keeps_conversation, true, "OpenCode carries a conversation as one session of its process");
      assert.ok(route.concurrent_requests >= 1 << 20, "the one process carries every call, so none is cut");
      assert.ok(!("notice" in route), "a route carries no notice; the account holds it");
    }
  }));

// A route tells the names OpenCode calls the tools Beethoven serves by (its own read, glob, grep, edit, write and bash, which the plugin
// maps onto read_file, list_files, search, replace_text, create_file and run), so a model that is told its tools is told the ones its
// session holds.
test("OpencodeCli.ItsRoutesNameTheToolsItCallsTheServedTools", () =>
  withPlugin({}, async (rig) => {
    const routes = await rig.routes();
    assert.ok(routes.length > 0);
    const expected = { read_file: "read", list_files: "glob", search: "grep", replace_text: "edit", create_file: "write", run: "bash" };
    for (const route of routes) {
      for (const [tool, vendorName] of Object.entries(expected)) {
        assert.equal(route.tool_names[tool], vendorName, `${route.model}: a tool one of the CLI's own tools serves is named by that tool (${tool})`);
      }
    }
  }));

// A tool the CLI reaches only through Beethoven's server is named by the name the CLI gives the server's tool (bvn_history), so a refusal
// or a tool line never tells a model a name its CLI does not have. The CLI's own tools keep their names for the tools they serve, though
// the server offers those tools too.
test("OpencodeCli.ItsRoutesNameTheToolsOnlyTheServerServesByTheToolsItGivesThem", () =>
  withPlugin({}, async (rig) => {
    const routes = await rig.routes();
    assert.ok(routes.length > 0);
    const native = ["read_file", "list_files", "search", "replace_text", "create_file", "run"];
    for (const route of routes) {
      assert.deepEqual(Object.keys(route.tool_names).sort(), [...native].sort(), `${route.model}: only the CLI's own six tools are named by its own tools`);
      assert.deepEqual(route.served_tool, { name: "bvn_{tool}", server: "bvn" }, `${route.model}: the server's tools are named bvn_<tool>`);
    }
  }));

// Every model the facts' table holds is a free-tier one, so every one starts on; a paid model a later list brings is not in the table and
// starts off.
test("OpencodeCli.ItsTableMarksEveryFreeModelOn", () => {
  const facts = pluginFacts();
  const ids = tableIds(facts);
  assert.equal(ids.length, 12);
  assert.deepEqual(tableIdsOn(facts), ids, "a free model of the table does not start on");
  for (const id of ids) assert.ok(id.startsWith("opencode/"), id);
  assert.ok(!("model_names" in facts), "the table holds the names; a second list would hold each id twice");
});

// The refresh runs `opencode models --verbose`: the plugin saves every model it lists, and marks usable exactly the CLI's own
// (provider opencode), active, free for input and output, and able to call tools.
test("OpencodeCli.ItsModelListIsTheFreeActiveToolModelsOfItsListing", () =>
  withPlugin({ lists: true }, async (rig) => {
    const refresh = rig.engine.ask("account", "refresh", { program: "" });
    await rig.awaitRuns(1);
    assert.deepEqual(rig.runs[0].argv, ["models", "--verbose"], "the refresh ran no model-list command");
    await rig.finishRun(verboseListing(), 0);
    const outcome = (await refresh).body;
    assert.equal(outcome.listed, true, JSON.stringify(outcome));
    const saved = await rig.stateFile("models");
    assert.ok(saved, "nothing was saved as the plugin's model list");
    // Every model the CLI printed is saved, and marked usable only where it is the CLI's own, active, free and able to call tools; each
    // usable one has the id, shared name and context the listing says.
    const listed = JSON.parse((await rig.engine.folderRead(saved)).text).models;
    const kept = listed.filter((model) => model.usable);
    assert.ok(listed.length > kept.length, "the models the routes are not made of are not in the list");
    assert.deepEqual(kept.map(({ id, name, context }) => ({ id, name, ...(context === undefined ? {} : { context }) })), [
      { id: "opencode/beam-free", name: "beam", context: 1048576 },
      { id: "opencode/big-pickle", name: "big-pickle", context: 200000 },
      { id: "opencode/nolimit-free", name: "nolimit" }]);;
  }));

// A listing that is not the CLI's (a notice, an error) saves nothing.
test("OpencodeCli.AListingItCannotReadSavesNothing", () =>
  withPlugin({ lists: true }, async (rig) => {
    const refresh = rig.engine.ask("account", "refresh", { program: "" });
    await rig.awaitRuns(1);
    await rig.finishRun("a new version is available\n", 0);
    const outcome = (await refresh).body;
    assert.equal(outcome.listed, false, JSON.stringify(outcome));
    assert.equal(await rig.stateFile("models"), undefined, "a listing that held no model was saved");
  }));

// The plugin's routes follow its CLI's model list: the first routes ask of a load answers from the table and starts the listing; the
// routes of the next ask are made of what the listing saved, over the table. A model the listing no longer holds has no route, and a model
// it adds, ticked by the user, has one under the name the listing gives it.
test("OpencodeCli.ItsRoutesFollowTheModelListItsCliPrinted", () =>
  withPlugin({ lists: true, settings: { models_on: ["opencode/beam-free", "opencode/nolimit-free"] } }, async (rig) => {
    const first = await rig.routes();
    assert.equal(first.length, 1, "the first ask was not made from the facts' table");
    assert.equal(first[0].model, "opencode/beam-free");
    await rig.engine.changed(() => rig.runs.some((one) => one.argv.includes("models")), "the first routes ask of the load started no model-list command");
    const listing = rig.runs.find((one) => one.argv.includes("models"));
    assert.deepEqual(listing.argv, ["models", "--verbose"]);
    listing.raw(verboseListing());
    const told = rig.engine.told.length + 1;
    listing.exit(0);
    await rig.engine.awaitTold(told);
    const next = await (async () => {
      for (;;) {
        const saved = await rig.stateFile("models");
        if (saved) return rig.routes();
        await rig.settle();
      }
    })();
    await rig.settle();
    // The load also reads the program's version once (the facts name a version command); only the model-list command counts here.
    assert.equal(rig.started.filter((one) => one.argv.includes("models")).length, 1, "a second routes ask of the same load read the model list again");
    assert.deepEqual(new Set(next.map((route) => route.model)), new Set(["opencode/beam-free", "opencode/nolimit-free"]));
    const added = next.find((route) => route.model === "opencode/nolimit-free");
    assert.equal(added.register, "nolimit");
    assert.equal(added.shared_name, "nolimit");

    // What the plugin's facts and config say of its models: the table is today's listing of the CLI's free tier with tools (the models the CLI
    // pulled are gone and the ones it added are there, each under its shared name: the id without its provider and without a trailing -free),
    // the model-list command is `opencode models --verbose`, the setting that turns models on has no default choice (the table's starting
    // ticks are in force until the user changes one) and the panel offers one box for each model the account names, the setting that lets a
    // lapsed plan be used is off by default, the free models need no plan, and the facts name the spent free quota as a limit.
    const facts = pluginFacts();
    const ids = tableIds(facts);
    assert.deepEqual([...ids].sort(), [
      "opencode/beam-free", "opencode/big-pickle", "opencode/deepseek-v4.1-flash-free", "opencode/flint-40b-free", "opencode/hy4-flash-free",
      "opencode/iceman-free", "opencode/inkling-2-small-free", "opencode/longcat-2.5-free", "opencode/mimo-v2.6-flash-free",
      "opencode/nemotron-3.5-lightning-free", "opencode/nemotron-3.5-super-vl-free", "opencode/tidepool-alpha-free"]);
    const names = tableNames(facts);
    for (const id of ids) {
      let name = id.slice("opencode/".length);
      if (name.length > 5 && name.endsWith("-free")) name = name.slice(0, -5);
      assert.equal(names[id], name, id);
    }
    assert.deepEqual(facts.list_models_args, ["models", "--verbose"]);
    const modelsOn = pluginJson("config.json").models_on;
    assert.ok("value" in modelsOn, "opencode_cli describes no models_on setting");
    assert.equal(modelsOn.value, null, `models_on has a default choice: ${JSON.stringify(modelsOn.value)}`);
    assert.equal(modelsOn.choices_of, "models");
    assert.deepEqual(modelsOn.item, { type: "string", form: "model_id" });
    assert.equal(modelsOn.label_key, "web_opencode_cli__models_on");
    assert.equal(modelsOn.help_key, "web_opencode_cli__models_on_help");
    const payAsYouGo = pluginJson("config.json").allow_pay_as_you_go;
    assert.ok(payAsYouGo, "opencode_cli describes no allow_pay_as_you_go setting");
    assert.equal(payAsYouGo.value, false, `allow_pay_as_you_go is not off by default: ${JSON.stringify(payAsYouGo.value)}`);
    assert.equal(payAsYouGo.label_key, "web_opencode_cli__allow_pay_as_you_go");
    assert.equal(payAsYouGo.help_key, "web_opencode_cli__allow_pay_as_you_go_help");
    assert.deepEqual(facts.plans, [], "opencode_cli's facts do not say it has no plan");
    for (const model of facts.models) assert.deepEqual(model.plans ?? [], [], `${model.id} names a plan`);
    const limits = JSON.stringify(facts);
    for (const part of ["free_tier_limit", "Free usage exceeded", "Free usage limit reached"]) assert.ok(limits.includes(part), `the facts do not name ${part} as a limit`);
  }));

// A model the user turned off brings no route: with every free model but big-pickle in the user's list, the plugin brings eleven routes
// and none on big-pickle.
test("OpencodeCli.AModelTurnedOffInItsSettingsBringsNoRoute", () => {
  const all = tableIds();
  assert.equal(all.length, 12);
  return withPlugin({ settings: { models_on: all.filter((id) => id !== "opencode/big-pickle") } }, async (rig) => {
    const routes = await rig.routes();
    assert.equal(routes.length, 11);
    for (const route of routes) assert.notEqual(route.model, "opencode/big-pickle", "a model turned off has a route");
  });
});

// The account offers a login (the manifest registers it) and no refresh (OpenCode has no model-list command); the panel shows the
// CLI's name and its notice. It offers an install only on the platform the manifest registers one for.
test("OpencodeCli.ItsAccountOffersLoginAndNoRefreshAndOffersAnInstallOnlyWhereItHasACommand", async () => {
  await withPlugin({}, async (rig) => {
    const status = (await rig.engine.ask("account", "status", {})).body;
    assert.ok(manifest().targets.login, "the account offers no login");
    assert.equal(status.refresh, false, "the account offers a refresh, which OpenCode has no model-list command for");
    assert.equal(status.display_name, NAME_KEY);
    assert.equal(await noticeKey(rig.engine), NOTICE_KEY);
    assert.equal(packWords(NAME_KEY).find(([lang]) => lang === "en")[1], "OpenCode");
    for (const [lang, text] of packWords(NAME_KEY)) assert.ok(typeof text === "string" && text.length > 0, `${lang} pack holds no display name`);
  });
  // The install is the native build's installer script (opencode.ai/install.ps1) run by the system PowerShell with no profile and its
  // execution policy bypassed on Windows, never the npm build; no command for any other platform is on record, so none is registered
  // there and no button is drawn: a command is never written from memory.
  assert.deepEqual(installCommand("windows"), ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
    "-Command", "irm https://opencode.ai/install.ps1 | iex"]);
  assert.equal(manifest().targets.install.posix, undefined);
  for (const [host, drawn] of [["windows", true], ["linux", false]]) {
    await withPlugin({ host }, async (rig) => {
      await rig.engine.ask("account", "status", {});
      assert.equal((await sectionNode(rig.engine, "install")) !== undefined, drawn, `${host}: the install button`);
    });
  }
});

// A login opens a console on the CLI's own program with the manifest's login arguments, and ends when its window closes.
test("OpencodeCli.LoginOpensTheCliOwnConsoleWithItsArgs", () =>
  withPlugin({}, async (rig) => {
    await rig.engine.ask("account", "status", {});
    await rig.engine.press("login", "login");
    await rig.awaitOpened(1);
    assert.equal(rig.consoles.opened.length, 1);
    assert.equal(rig.consoles.opened[0].program, "/ram/bin/opencode", "the login did not open the CLI's own program");
    assert.deepEqual(rig.consoles.opened[0].args, ["auth", "login"]);
    rig.closeWindow();
    await rig.engine.awaitRoutesChanged(1);
  }));

/** The verdict that refuses a call with @p reason (and Beethoven's result @p answer, when given). */
const refusedWith = (reason, answer = "") => ({ allow: false, reason, answer });

/** The verdict that allows a call and rewrites it to @p args, the rewrite replacing @p rewriteKey. */
const allowedWith = (args, rewriteKey) => ({ allow: true, args, rewrite_key: rewriteKey });

// The start's environment, the half of the value rules the library's start shows: the config file is named by a path below the session
// folder, the four switches are 1, the user's folders are folders of the session, the relay's key rides its own variable, and the inline
// config is unset.
test("OpencodeCli.StartEnvPassesTheValueRules", () =>
  withPlugin({}, async (rig) => {
    const { process } = await started(rig);
    const dir = await rig.sessionDir();
    assert.ok(dir, "the start wrote no session folder");
    assert.deepEqual(rig.state.opens.map((one) => one.key), ["run-key-1"], "the library did not open one relay key for the process");
    assert.deepEqual(process.child.env, {
      BVN_RELAY_SESSION: "run-key-1",
      OPENCODE_CONFIG: `${dir}/.bvn/opencode.json`,
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
      OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
      XDG_CONFIG_HOME: `${dir}/.bvn/xdg/config`,
      XDG_STATE_HOME: `${dir}/.bvn/xdg/state`,
      OPENCODE_TEST_HOME: `${dir}/.bvn/home`,
      OPENCODE_DB: `${dir}/.bvn/opencode.db`,
    });
    assert.ok(process.child.envUnset.includes("OPENCODE_CONFIG_CONTENT"), "the inline config is not unset");
    // The gate is named by a file URL below the session folder, and the config's text is a file the start wrote.
    const config = await configOf(rig);
    // A path with a drive (or the memory folder's own) is named with a slash after the scheme, as a file URL names one.
    assert.deepEqual(config.plugin, [`file://${dir.startsWith("/") ? "" : "/"}${dir}/.bvn/gate.mjs`]);
  }));

// A plain call's start holds no argument that drops the hook or turns the CLI's own approvals off: the server mode, started with the
// session folder and nothing else.
test("OpencodeCli.NoStartArgumentDropsTheHookOnAPlainCallsStart", () =>
  withPlugin({}, async (rig) => {
    const forbidden = new Set(readFileSync(join(pluginDir, "tests", "fixtures", "forbidden_args.txt"), "utf8").split(/\r?\n/).filter((line) => line !== "" && !line.startsWith("#")));
    assert.ok(forbidden.size > 0, "no forbidden argument was read");
    const forbids = (argument) => {
      if (forbidden.has(argument)) return true;
      const equals = argument.indexOf("=");
      return equals >= 0 && (forbidden.has(argument.slice(0, equals)) || forbidden.has(argument.slice(equals + 1)));
    };
    const { process } = await started(rig);
    const dir = await rig.sessionDir();
    assert.deepEqual(process.child.argv, ["acp", "--cwd", dir]);
    for (const argument of process.child.argv) assert.ok(!forbids(argument), `${argument} is an argument no CLI start may carry`);
  }));

// The free tier refuses a request whose tools are denied, so every tool is held with ask and never deny, on each free model the facts
// list; each one is routable. One start per model: each process is ended before the next model's call.
test("OpencodeCli.FreeTierAnswersWithAsk", () =>
  withPlugin({}, async (rig) => {
    const facts = pluginFacts();
    const models = tableIds(facts);
    const names = tableNames(facts);
    assert.equal(models.length, 12);
    const shared = sharedNames(rig.engine.installedFile("config/models.ini"));
    for (const model of models) {
      assert.ok(model.startsWith("opencode/"));
      assert.ok(names[model], model);
      assert.ok(shared.get(names[model])?.fitness, `${model}: a free model Beethoven can route carries a fitness`);
    }
    for (const [at, model] of models.entries()) {
      const call = rig.post("reply with the word ready", { model });
      const process = await rig.server(at);
      const text = await rig.written("/.bvn/opencode.json");
      assert.ok(text, "the start wrote no config");
      assert.ok(!text.includes("deny"), "a denied tool makes the free tier refuse the request");
      const config = JSON.parse(text);
      assert.equal(config.model, model);
      assert.deepEqual(config.permission, { "*": "ask" });
      process.exit(0);
      await call.catch(() => {});
    }
  }));

/** The shared model names of the product's models.ini: name to its section's members, by the INI's own sections. */
function sharedNames(text) {
  const names = new Map();
  let section = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[(.+)\]$/.exec(line);
    if (header) { section = {}; names.set(header[1], section); continue; }
    const pair = /^([^=]+?)\s*=\s*(.*)$/.exec(line);
    if (pair && section) section[pair[1]] = pair[2];
  }
  return names;
}

// The recorded turn on a free model replays to its reply: the read the model called is decided at the gate, and the call ends with the
// chunks joined.
test("OpencodeCli.FreeTierTurnReplaysToItsReply", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "free-agent");
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.content, "The first line is line one.");
  }));

// The gate file is a module OpenCode loads: it starts only the hook words the relay gave, applies the answer to the tool's arguments or
// throws Beethoven's text, and every recorded call reaches the serve handler as its generic call. The module is the plugin's ship/gate.mjs
// as it stands; the hook words ride its settings file beside it, never its text.
test("OpencodeCli.GateFileServesEveryCall", () =>
  withPlugin({}, async (rig) => {
    const { process } = await startedAs(rig, "gate-agent");
    const dir = await rig.sessionDir();
    const text = await rig.written("/.bvn/gate.mjs");
    assert.ok(text, "the start copied no gate");
    assert.equal(text, pluginText("ship/gate.mjs"), "the gate is not the ship/gate.mjs module as it stands");

    // The hooks it takes and the one process it starts, named by the words the relay gave.
    for (const hook of ["tool.execute.before", "tool.execute.after", "session.created", "experimental.chat.system.transform"]) {
      assert.ok(text.includes(hook), hook);
    }
    assert.ok(await rig.written("/bvn_relay.json"), "the relay wrote no conf into the folder");
    assert.deepEqual(JSON.parse(await rig.written("/.bvn/gate.json")).hook, relayWords(dir, "hook"), "the hook words are not in the gate's settings");
    assert.ok(!text.includes("bvn_relay"), "the gate's text carries words of one start");
    assert.ok(text.includes("throw new Error("));
    assert.equal(text.split("spawn(").length - 1, 1, "the gate starts the hook from one place");
    for (const absent of ["fetch(", "eval(", "new Function", "require("]) assert.ok(!text.includes(absent), absent);

    // Each recorded call reaches the serve handler as the generic call Beethoven decides, under the call of the session it names.
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    const inputs = gateInputs();
    assert.ok(inputs.length > 0);
    let caller = "";
    const served = async (input) => {
      assert.ok(input, "the recording holds no such gate input");
      const seen = await rig.throughTheHandler(input);
      assert.ok(seen.served, `the gate input reached no served call: ${JSON.stringify(input)}`);
      assert.equal(seen.served.agent_name, "gate-agent", "the call was not served under its session's agent");
      if (caller === "") caller = seen.served.caller;
      assert.equal(seen.served.caller, caller, "a call of the one session was named by another caller");
      return seen.served;
    };

    const read = gateInput(inputs, "before", "read");
    let call = await served(read);
    assert.equal(call.form, "read");
    assert.equal(call.served_tool, "read_file");
    assert.deepEqual(call.args, { path: "<session>\\notes.txt" });
    assert.equal(call.rewrite_key, "filePath");
    assert.equal(call.call_id, "CALL-READ-1");
    assert.notEqual(call.caller, "", "the gate names no call, so a process of several calls refuses it");
    call = await served(gateInput(inputs, "before", "edit"));
    assert.equal(call.served_tool, "replace_text");
    assert.deepEqual(call.args, { path: "<session>\\.bvn\\stage\\notes.txt", old: "line two", new: "line TWO", all: false });
    assert.equal(call.rewrite_key, "filePath");
    call = await served(gateInput(inputs, "before", "write"));
    assert.equal(call.served_tool, "create_file");
    assert.deepEqual(call.args, { path: "<session>\\.bvn\\stage\\new.txt", text: "fresh file\n" });
    assert.equal(call.rewrite_key, "filePath");
    call = await served(gateInput(inputs, "before", "bash"));
    assert.equal(call.served_tool, "run");
    assert.deepEqual(call.args, { line: "ping -n 3 127.0.0.1", cwd: "<session>\\.bvn\\tree\\1" });
    assert.equal(call.rewrite_key, "command");
    call = await served(gateInput(inputs, "before", "glob"));
    assert.equal(call.served_tool, "list_files");
    assert.deepEqual(call.args, { path: "", pattern: "**/*.txt" });
    assert.equal(call.rewrite_key, "path");
    call = await served(gateInput(inputs, "before", "grep"));
    assert.equal(call.served_tool, "search");
    assert.deepEqual(call.args, { text: "needle", path: "<session>\\.bvn\\tree\\1", glob: "*.txt", regex: true });
    assert.equal(call.rewrite_key, "path");
    call = await served(gateInput(inputs, "before", "webfetch"));
    assert.equal(call.served_tool, "web");
    assert.deepEqual(call.args, { url: "https://example.com/harbour" });
    assert.ok(!call.rewrite_key);
    call = await served(gateInput(inputs, "before", "websearch"));
    assert.equal(call.served_tool, "web");
    assert.deepEqual(call.args, { query: "harbour code" });

    // The after-tool hook and the model request's hook are answered with context, never served as calls of their own.
    const served0 = rig.state.serves.length;
    assert.deepEqual(await rig.hookOf(gateInput(inputs, "after", "read")), {});
    assert.deepEqual(await rig.hookOf(gateInput(inputs, "system", "")), {});
    assert.equal(rig.state.serves.length, served0, "a context hook was served as a call");

    // The decisions as the gate reads them: an allowed call carries the arguments the native tool runs on, a command is not cut short by the
    // tool's own clock, a refusal carries Beethoven's text, and the after-tool hook appends.
    const stagedArgs = { filePath: "C:/bvn_served/s1/.bvn/stage/notes.txt" };
    rig.state.verdict = allowedWith(stagedArgs, "filePath");
    assert.deepEqual(await rig.hookOf(read), { args: stagedArgs });

    rig.state.verdict = allowedWith({ command: "RELAY-LINE", workdir: "C:/bvn_served/s1" }, "command");
    assert.deepEqual(await rig.hookOf(gateInput(inputs, "before", "bash")), { args: { command: "RELAY-LINE", workdir: "C:/bvn_served/s1", timeout: 600000 } });

    rig.state.verdict = refusedWith("[serve.denied] skill");
    assert.deepEqual(await rig.hookOf(gateInput(inputs, "before", "glob")), { deny: "[serve.denied] skill" });

    rig.state.verdict = refusedWith("[serve.answer]\nTHE PAGE SAYS HELLO", "THE PAGE SAYS HELLO");
    assert.deepEqual(await rig.hookOf(gateInput(inputs, "before", "webfetch")), { deny: "[serve.answer]\nTHE PAGE SAYS HELLO" });

    rig.state.verdict = { allow: true, brought: { text: "Note from Beethoven.", memories: [] } };
    await rig.hookOf(read);
    assert.deepEqual(await rig.hookOf(gateInput(inputs, "after", "read")), { append: "Note from Beethoven." });
    const afterEdit = { ...gateInput(inputs, "after", "read"), callID: "CALL-EDIT-1" };
    assert.deepEqual(await rig.hookOf(afterEdit), {}, "an after-tool hook of a call that brought nothing appends");
  }));

// A permission request names its call by id and its session; it is put to the serve handler (never answered by the plugin on the spot),
// and the answer is the option the serve handler's verdict for that call asks for; a request that offers neither option is cancelled.
test("OpencodeCli.PermissionAnsweredFromTheDecision", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "permit-agent");
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
    // Everything but the turn's answer: the recorded permission request among it.
    assert.ok(await replay.playUntil(process, replay.steps.length - 1), replay.why);

    await rig.engine.changed(() => rig.state.permits.length >= 1, "the permission request was never put to the serve handler");
    const asked = rig.state.permits[0];
    assert.equal(asked.agent_name, "permit-agent");
    assert.equal(asked.key, "run-key-1");
    assert.equal(asked.request.call_id, "CALL-READ-1");
    assert.equal(asked.request.allow_option, "once");
    assert.equal(asked.request.reject_option, "reject");
    assert.notEqual(asked.call, "", "the request was put to the serve handler under no call");
    assert.deepEqual((await answerTo(rig, process, 0)).result, { outcome: { outcome: "selected", optionId: "once" } });

    // The same request refused, and a request that offers no option.
    const request = recordedLines("server.ndjson").filter((line) => line.method === "session/request_permission").pop();
    assert.ok(request, "the recording holds no permission request");
    rig.state.permitVerdict = refusedWith("not this one");
    process.printRaw(`${JSON.stringify({ ...request, id: 41 })}\n`);
    await rig.engine.changed(() => rig.state.permits.length >= 2, "the second request");
    assert.deepEqual((await answerTo(rig, process, 41)).result, { outcome: { outcome: "selected", optionId: "reject" } });
    rig.state.permitVerdict = allowedWith(null, "");
    process.printRaw(`${JSON.stringify({ ...request, id: 42, params: { ...request.params, options: [] } })}\n`);
    await rig.engine.changed(() => rig.state.permits.length >= 3, "the third request");
    assert.deepEqual((await answerTo(rig, process, 42)).result, { outcome: { outcome: "cancelled" } });

    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
  }));

// With ask, a subagent's permission never reaches the client and its turn hangs, so the config gives the subagent agents allow; the gate
// still decides every call, and a call of a subagent is served under the call that started it.
test("OpencodeCli.SubagentAgentIsAllowedSoItsCallsReachTheGate", () =>
  withPlugin({}, async (rig) => {
    const { process } = await startedAs(rig, "sub-agent");
    const config = await configOf(rig);
    assert.equal(typeof config.agent, "object");
    for (const agent of ["general", "explore"]) {
      assert.ok(config.agent[agent], agent);
      assert.deepEqual(config.agent[agent].permission, { "*": "allow" });
    }
    assert.deepEqual(config.permission, { "*": "ask" });
    assert.ok((await rig.written("/.bvn/gate.mjs")).includes("parentID"), "the gate does not tell a subagent's session from the coordinator's");

    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    const inputs = gateInputs();
    const sub = gateInput(inputs, "before", "read", 1);
    assert.equal(sub.parentID, "SESSION-1");
    const coordinatorSeen = await rig.throughTheHandler(gateInput(inputs, "before", "read", 0));
    const subSeen = await rig.throughTheHandler(sub);
    assert.ok(coordinatorSeen.served && subSeen.served, "a read reached no served call");
    assert.notEqual(coordinatorSeen.served.caller, "");
    assert.equal(subSeen.served.caller, coordinatorSeen.served.caller, "the subagent's call was not served under the call of the session that started it");
    assert.equal(subSeen.served.agent_name, "sub-agent");
    assert.equal(subSeen.served.call_id, "CALL-READ-2");
  }));

// Reading the recorded turn: the session opens in a folder of its own with no server of Beethoven's, the prompt is sent once the session
// exists (the system prompt, then the message, to the session the CLI named), the tool the model called is decided at the gate, and the
// call ends with the chunks joined as its reply and the turn's usage.
test("OpencodeCli.OneShotTranscript", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "oneshot-agent", "reply with the word ready", {
      messages: [message("system", "be brief"), message("user", "reply with the word ready")] });
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.content, "The first line is line one.");

    const lines = process.lines();
    const opens = withMethod(lines, "session/new");
    assert.equal(opens.length, 1);
    assert.ok(paramOf(opens[0], "cwd").endsWith("/project"), "the session was not opened in its own stage root");
    assert.notEqual(paramOf(opens[0], "cwd"), await rig.sessionDir(), "the session was opened in the process's folder");
    assert.deepEqual(opens[0].params.mcpServers, []);
    assert.ok(!("tag" in opens[0]), "the plugin's tag reached the wire");

    const prompts = withMethod(lines, "session/prompt");
    assert.equal(prompts.length, 1);
    assert.equal(paramOf(prompts[0], "sessionId"), "SESSION-1");
    assert.equal(prompts[0].params.prompt.length, 1);
    const prompt = promptTextOf(prompts[0]);
    assert.ok(prompt.includes("be brief"), prompt);
    assert.ok(prompt.includes("reply with the word ready"), prompt);
    assert.ok(prompt.indexOf("be brief") < prompt.indexOf("reply with the word ready"), "the system prompt does not lead");
    assert.ok(reply.prompt_tokens !== undefined, "the turn's usage was not carried by the response");
  }));

/** Plays the recording @p file as one plain call, to its end, and answers the reply body of the turn (its usage is the response's own).
 *  @p allowReadFirst sends the gate's recorded input of the read tool before the turn plays, for the recording that asks permission for it.
 *  @p stepsFile names the recorded usage inputs of the gate (one per finished model step), sent on the process's relay key after every line
 *  of the turn but its response, as the gate sends them while the turn runs; empty for a turn whose gate sent none. */
async function usageOfRecordedTurn(rig, file, allowReadFirst, stepsFile = "") {
  const { call, process } = await startedAs(rig, "usage-agent", "reply with the word ready", {
    messages: [message("system", "be brief"), message("user", "reply with the word ready")] });
  const replay = recordedReplay(file);
  await playOpen(replay, process);
  if (allowReadFirst) assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
  if (stepsFile !== "") {
    // The turn's lines but its response, then the gate's usage inputs, then the response.
    assert.ok(await replay.playUntil(process, replay.steps.length - 1), replay.why);
    for (const input of recordedLines(stepsFile)) {
      assert.deepEqual(await rig.hookOf(input), {}, `a usage input of the gate was not answered with nothing: ${JSON.stringify(input)}`);
    }
  }
  assert.ok(await replay.play(process), replay.why);
  // The turn's usage is the response's: a recording whose read had no gate input ends in the library's stream check, which the usage case does not judge.
  return (await call).body;
}

// A turn of one model step is recorded as its response states it: the input charged is the uncached input plus what the provider's cache
// served (318 + 7424), the cached part alone, and the output plus the thinking tokens (107 + 5).
test("OpencodeCli.ASingleStepTurnRecordsTheResponsesUsage", () =>
  withPlugin({}, async (rig) => {
    const reply = await usageOfRecordedTurn(rig, "server.ndjson", true);
    assert.equal(reply.prompt_tokens, 7742);
    assert.equal(reply.cached_tokens, 7424);
    assert.equal(reply.completion_tokens, 112);
  }));

// A turn the CLI refuses with its expired-key sentence (expired_key.ndjson, hand-written from a run's log: the sentence is the CLI's own,
// the JSON-RPC error that carries it is the form of the recorded answers) is the account's fault: the answer is auth_required and its error
// is the CLI's sentence, whole, so the person reads what to do. It is no failed connection.
test("OpencodeCli.AnExpiredKeyIsTheAccountsFaultInTheCLIsOwnWords", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "expired-agent", "reply with the word ready", {
      messages: [message("system", "be brief"), message("user", "reply with the word ready")] });
    const replay = recordedReplay("expired_key.ndjson");
    await playOpen(replay, process);
    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.equal(reply.auth_required, true, "an expired key was not marked as the account's fault");
    assert.equal(reply.error, "This API key has expired. Create a new API key in OpenCode Console and replace it in your client or secret store. Signing in again will not renew this key.",
      "the CLI's own sentence did not reach the person whole");
  }));

// A turn of three model steps (two reads, then the answer; multi_step_usage.ndjson, recorded on OpenCode 1.19.5). The ACP stream carries no
// per-step token count: the response's usage is the last step's alone (308 uncached, 20736 cached, 24 out). The gate hands over each finished
// step from OpenCode's plugin bus (multi_step_usage_hooks.ndjson), and the turn is recorded as their sum: 62848 in (21376 uncached and 41472
// cached), the cached part alone, 83 out. The figure of the response is not used, so no line says it is the last step's.
test("OpencodeCli.AMultiStepTurnRecordsTheSumOfItsSteps", () =>
  withPlugin({}, async (rig) => {
    rig.engine.logStart();
    const reply = await usageOfRecordedTurn(rig, "multi_step_usage.ndjson", false, "multi_step_usage_hooks.ndjson");
    assert.equal(reply.prompt_tokens, 62848);
    assert.equal(reply.cached_tokens, 41472);
    assert.equal(reply.completion_tokens, 83);
    assert.equal(warned(await rig.engine.logTake(), "the last step's only"), 0, "a turn with its steps counted was said to be the last step's");
  }));

// A turn in which no step was counted (an OpenCode that publishes no such event, or a gate that did not load) is recorded as the response
// states it, the last step's alone (21044 in of which 20736 cached, 24 out), and the plugin says once that it is.
test("OpencodeCli.ATurnWithNoStepCountedRecordsTheResponsesUsageAndSaysSo", () =>
  withPlugin({}, async (rig) => {
    rig.engine.logStart();
    const reply = await usageOfRecordedTurn(rig, "multi_step_usage.ndjson", false);
    assert.equal(reply.prompt_tokens, 21044);
    assert.equal(reply.cached_tokens, 20736);
    assert.equal(reply.completion_tokens, 24);
    assert.equal(warned(await rig.engine.logTake(), "the last step's only"), 1);
  }));

// A plain call whose ask holds three messages (a question, its answer and the next question) reaches the CLI with all three, in the order of
// the chat: the session's prompt holds the history, not only the last message.
test("OpencodeCli.APlainCallIsOpenedWithTheWholeTranscript", () =>
  withPlugin({}, async (rig) => {
    const asked = "name the first harbour on the coast";
    const answered = "The first harbour is Tern Quay.";
    const last = "and what is the second harbour called";
    const { process } = await startedAs(rig, "transcript-agent", last, { messages: [message("user", asked), message("assistant", answered), message("user", last)] });
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    await awaitWritten(rig, process, "session/prompt", 1);
    const prompts = withMethod(process.lines(), "session/prompt");
    assert.equal(prompts.length, 1);
    const sent = promptTextOf(prompts[0]);
    const [firstAt, answerAt, lastAt] = [sent.indexOf(asked), sent.indexOf(answered), sent.indexOf(last)];
    assert.ok(firstAt >= 0, `the first message is missing from the prompt: ${sent}`);
    assert.ok(answerAt >= 0, `the answer is missing from the prompt: ${sent}`);
    assert.ok(lastAt >= 0, sent);
    assert.ok(firstAt < answerAt && answerAt < lastAt, `the history is out of order: ${sent}`);
  }));

/** Prints the second turn's messages: the history before it and the new text. */
const secondTurn = (first, answer, text) => [message("system", "be brief"), message("user", first), message("assistant", answer), message("user", text)];

// OpenCode carries a conversation as one ACP session of its process: a planner's questions are asked in order, each with the history before
// it, and the second must reach the session the first opened, carrying only what is new. The process is opened once, the session once, and
// the session is prompted twice under one id; the second prompt holds the new question and neither the first question, the first answer nor
// the system prompt the session already has.
test("OpencodeCli.TwoTurnsOfOneConversationGoToOneSession", () =>
  withPlugin({}, async (rig) => {
    const firstText = "name the first harbour on the coast";
    const one = rig.post(firstText, { conversation: "plan-run-1", messages: [message("system", "be brief"), message("user", firstText)] });
    const process = await rig.server(0);
    await answerInitialize(process);
    await answerNewSession(rig, process, 1, "SESSION-1");
    await answerPrompt(rig, process, 1, "SESSION-1", "Tern Quay.");
    const first = (await one).body;
    assert.ok(!first.error, first.error);
    assert.equal(first.content, "Tern Quay.");

    const written = process.lines().length;
    const text = "and what is the second harbour called";
    const two = rig.post(text, { conversation: "plan-run-1", messages: secondTurn(firstText, "Tern Quay.", text) });
    await process.awaitLines(written + 1);
    const next = process.lines()[written];
    assert.equal(next.method, "session/prompt", `the second turn did not go to the open session: ${JSON.stringify(next)}`);
    assert.equal(paramOf(next, "sessionId"), "SESSION-1");
    assert.equal(withMethod(process.lines(), "session/new").length, 1, "the second turn opened a session of its own");
    const sent = promptTextOf(next);
    assert.ok(sent.includes(text), sent);
    assert.ok(!sent.includes(firstText), `the first question was sent again: ${sent}`);
    assert.ok(!sent.includes("Tern Quay."), `the first answer was sent again: ${sent}`);
    assert.ok(!sent.includes("be brief"), `the system prompt was sent again: ${sent}`);
    await answerPrompt(rig, process, 2, "SESSION-1", "Gull Cove.");
    assert.equal((await two).body.content, "Gull Cove.");
    const prompts = withMethod(process.lines(), "session/prompt");
    assert.equal(prompts.length, 2, "the process was not prompted twice");
    assert.equal(paramOf(prompts[0], "sessionId"), paramOf(prompts[1], "sessionId"), "the turns went to two sessions");
  }));

/** The gate's usage input for one finished model step of @p session: @p uncached input tokens, @p cached tokens the provider's cache served, @p out output tokens. */
const stepInput = (session, messageId, uncached, cached, out) => ({ event: "usage", sessionID: session, messageID: messageId,
  tokens: { input: uncached, output: out, reasoning: 0, cache: { read: cached, write: 0 } } });

/** Sends the gate's usage input @p input on the process's relay key and expects it answered with nothing. */
async function handOverStep(rig, input) {
  assert.deepEqual(await rig.hookOf(input), {}, `a usage input of the gate was not answered with nothing: ${JSON.stringify(input)}`);
}

// Two turns of one session: the second turn's usage is its own steps and nothing of the first's. The first turn has two steps (100 uncached +
// 0 cached + 10 out, then 200 + 50 + 20) and is recorded 350 in of which 50 cached, 30 out; the second has one (300 + 60 + 40) and is recorded
// 360 in of which 60 cached, 40 out, not the sum of all three steps.
test("OpencodeCli.TheSecondTurnCountsOnlyItsOwnSteps", () =>
  withPlugin({}, async (rig) => {
    const firstText = "name the first harbour on the coast";
    const one = rig.post(firstText, { conversation: "usage-run-1", messages: [message("system", "be brief"), message("user", firstText)] });
    const process = await rig.server(0);
    await answerInitialize(process);
    await answerNewSession(rig, process, 1, "SESSION-1");
    await awaitWritten(rig, process, "session/prompt", 1);
    await handOverStep(rig, stepInput("SESSION-1", "STEP-1", 100, 0, 10));
    await handOverStep(rig, stepInput("SESSION-1", "STEP-2", 200, 50, 20));
    await answerPrompt(rig, process, 1, "SESSION-1", "Tern Quay.");
    const before = (await one).body;
    assert.ok(!before.error, before.error);
    assert.deepEqual([before.prompt_tokens, before.cached_tokens, before.completion_tokens], [350, 50, 30]);

    const text = "and what is the second harbour called";
    const two = rig.post(text, { conversation: "usage-run-1", messages: secondTurn(firstText, "Tern Quay.", text) });
    await awaitWritten(rig, process, "session/prompt", 2);
    await handOverStep(rig, stepInput("SESSION-1", "STEP-3", 300, 60, 40));
    await answerPrompt(rig, process, 2, "SESSION-1", "Gull Cove.");
    const after = (await two).body;
    assert.deepEqual([after.prompt_tokens, after.cached_tokens, after.completion_tokens], [360, 60, 40], "the second turn counted the steps of the first");
  }));

// A step whose usage input reaches the plugin after its turn's answer is not lost: it is counted in the next turn's figure. The first turn has
// one step (100 + 0 cached + 10 out) before its answer; a second step (200 + 50 + 20) arrives after it; the second turn has its own (300 + 60 +
// 40). The first is recorded 100 in, 0 cached, 10 out; the second the late step and its own, 610 in of which 110 cached, 60 out.
test("OpencodeCli.AStepThatArrivesAfterItsAnswerCountsInTheNextTurn", () =>
  withPlugin({}, async (rig) => {
    const firstText = "name the first harbour on the coast";
    const one = rig.post(firstText, { conversation: "usage-run-2", messages: [message("system", "be brief"), message("user", firstText)] });
    const process = await rig.server(0);
    await answerInitialize(process);
    await answerNewSession(rig, process, 1, "SESSION-1");
    await awaitWritten(rig, process, "session/prompt", 1);
    await handOverStep(rig, stepInput("SESSION-1", "STEP-1", 100, 0, 10));
    await answerPrompt(rig, process, 1, "SESSION-1", "Tern Quay.");
    const before = (await one).body;
    assert.ok(!before.error, before.error);
    await handOverStep(rig, stepInput("SESSION-1", "STEP-2", 200, 50, 20));
    assert.deepEqual([before.prompt_tokens, before.cached_tokens, before.completion_tokens], [100, 0, 10]);

    const text = "and what is the second harbour called";
    const two = rig.post(text, { conversation: "usage-run-2", messages: secondTurn(firstText, "Tern Quay.", text) });
    await awaitWritten(rig, process, "session/prompt", 2);
    await handOverStep(rig, stepInput("SESSION-1", "STEP-3", 300, 60, 40));
    await answerPrompt(rig, process, 2, "SESSION-1", "Gull Cove.");
    const after = (await two).body;
    assert.deepEqual([after.prompt_tokens, after.cached_tokens, after.completion_tokens], [610, 110, 60], "the late step was lost or counted twice");
  }));

// A plan run ends when its caller releases the conversation: the session is told to stop, and the next run, named differently, opens a
// session of its own with its whole first question, never the earlier run's session.
test("OpencodeCli.ANewPlanRunOpensANewSession", () =>
  withPlugin({}, async (rig) => {
    const one = rig.post("name the first harbour on the coast", { conversation: "plan-run-1" });
    const process = await rig.server(0);
    await answerInitialize(process);
    await answerNewSession(rig, process, 1, "SESSION-1");
    await answerPrompt(rig, process, 1, "SESSION-1", "Tern Quay.");
    assert.ok(!(await one).body.error);

    rig.engine.ask("llm_style", "release", { conversation: "plan-run-1" }).catch(() => {});
    await awaitWritten(rig, process, "session/cancel", 1);
    assert.equal(paramOf(withMethod(process.lines(), "session/cancel")[0], "sessionId"), "SESSION-1", "releasing the run ended no session");

    const two = rig.post("name the lighthouse", { conversation: "plan-run-2" });
    await answerNewSession(rig, process, 2, "SESSION-2");
    await answerPrompt(rig, process, 2, "SESSION-2", "Skerry Light.");
    assert.equal((await two).body.content, "Skerry Light.");
    const prompts = withMethod(process.lines(), "session/prompt");
    assert.equal(prompts.length, 2);
    assert.equal(paramOf(prompts[1], "sessionId"), "SESSION-2");
    assert.ok(promptTextOf(prompts[1]).includes("name the lighthouse"));
  }));

// The server mode is started declaring no file system and no terminal, so the CLI keeps its own tools and the gate catches them.
test("OpencodeCli.AcpNoFileSystemNoTerminal", () =>
  withPlugin({}, async (rig) => {
    const { process } = await started(rig);
    await process.awaitLines(1);
    const init = process.lines()[0];
    assert.equal(init.method, "initialize");
    assert.equal(init.jsonrpc, "2.0");
    assert.ok(Number.isInteger(init.id), JSON.stringify(init));
    assert.ok(!("tag" in init), JSON.stringify(init));
    assert.equal(init.params.protocolVersion, 1);
    assert.deepEqual(init.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  }));

// The ACP mode has no effort argument: an effort asked for reaches neither the arguments, nor the config (which holds exactly the members a
// start with no effort writes), nor the session's request.
test("OpencodeCli.EffortIsNotPassedOnAcp", () =>
  withPlugin({}, async (rig) => {
    assert.equal(pluginFacts().modes.server.takes_effort, false);
    const { process } = await started(rig, "reply with the word ready", { effort: "high" });
    const dir = await rig.sessionDir();
    assert.deepEqual(process.child.argv, ["acp", "--cwd", dir]);
    const text = await rig.written("/.bvn/opencode.json");
    assert.ok(text, "the start wrote no config");
    assert.ok(!text.includes("high"), text);
    assert.ok(!text.includes("variant"), text);
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["agent", "autoupdate", "model", "permission", "plugin", "share", "small_model", "snapshot"],
      "the effort changed what the config holds");
    await awaitWritten(rig, process, "session/new", 1);
    const sent = JSON.stringify(withMethod(process.lines(), "session/new")[0]);
    assert.ok(!sent.includes("high"), sent);
    assert.ok(!sent.includes("variant"), sent);
  }));

// ---- the user's logins, the free quota, the gate's text ---------------------------------------------------------------------------------

// A plain call's start leaves the user's own data folder (and so their logins) in place and keeps the sessions in a database of the session
// folder, the config, state and home folders being folders of the session.
test("OpencodeCli.ThePlainCallsStartKeepsTheUsersLoginsReachable", () =>
  withPlugin({}, async (rig) => {
    assert.ok(pluginFacts().env.set_names.includes("OPENCODE_DB"), "OPENCODE_DB is not in env.set_names");
    const { process } = await started(rig);
    const dir = await rig.sessionDir();
    const env = process.child.env;
    assert.ok(!("XDG_DATA_HOME" in env), "the start hides the user's logins: it sets XDG_DATA_HOME");
    assert.ok(!process.child.envUnset.includes("XDG_DATA_HOME"), "the start unsets the user's own XDG_DATA_HOME");
    assert.ok("OPENCODE_DB" in env, "the start does not keep the sessions in a database of the session folder");
    assert.ok(env.OPENCODE_DB.startsWith(`${dir}/`), env.OPENCODE_DB);
    for (const name of ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "OPENCODE_TEST_HOME"]) {
      assert.ok(name in env, `the start does not set ${name}`);
      assert.ok(env[name].startsWith(`${dir}/`), env[name]);
    }
  }));

/** The words OpenCode's own retry status carries when the free quota is spent (recorded: session.status, type retry). */
const FREE_USAGE_WORDS = "Free usage exceeded, subscribe to Go";

/** What the gate hands the hook for a session.status event OpenCode published. */
const statusInput = (session, type, reason, text) => ({ event: "status", sessionID: session, status: type, reason, message: text, attempt: 1, next: 1793494334499 });

/** The recorded server mode's session, as its gate inputs name it. */
const recordedSession = () => gateInput(gateInputs(), "before", "read").sessionID;

// The free quota is spent: OpenCode never answers the prompt and says so only on its plugin bus, as a retry status whose action's reason is
// free_tier_limit. The gate hands it to the hook, and the call's turn ends at once as a usage limit with OpenCode's words, the session is told to
// stop, and no one waits for the call's clock.
test("OpencodeCli.AFreeUsageRetryEndsThePlainCallsTurnAsAUsageLimit", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "free-agent");
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    const printed = await rig.hookOf(statusInput(recordedSession(), "retry", "free_tier_limit", FREE_USAGE_WORDS));
    assert.deepEqual(printed, {}, "the status hook is answered with more than nothing");
    const reply = (await call).body;
    assert.ok(reply.error, "the call waited on a prompt OpenCode will never answer");
    assert.equal(reply.limit, "usage");
    assert.ok(reply.error.includes("Free usage exceeded"), reply.error);
    await awaitWritten(rig, process, "session/cancel", 1);
    assert.equal(process.killed(), false, "the stop killed the process every agent rides");
  }));

// Any other retry (a provider hiccup OpenCode retries by itself) is no end: the hook is answered with nothing, and the turn goes on to its
// reply, which is no limit.
test("OpencodeCli.ARetryForAnotherReasonLeavesTheCallToOpenCode", () =>
  withPlugin({}, async (rig) => {
    const { call, process } = await startedAs(rig, "free-agent");
    const replay = recordedReplay("server.ndjson");
    await playOpen(replay, process);
    assert.deepEqual(await rig.hookOf(statusInput(recordedSession(), "retry", "provider_error", "Provider returned an error, retrying")), {});
    assert.ok(gateAllows(await rig.hookOf(gateInput(gateInputs(), "before", "read"))));
    assert.ok(await replay.play(process), replay.why);
    const reply = (await call).body;
    assert.ok(!reply.error, reply.error);
    assert.equal(reply.limit, "", "a retry for another reason was read as a limit");
    assert.equal(reply.content, "The first line is line one.");
    assert.equal(withMethod(process.lines(), "session/cancel").length, 0, "the session was stopped for a retry OpenCode handles");
  }));

/** How many times @p part occurs in @p text. */
const occurrences = (text, part) => text.split(part).length - 1;

// The gate is an OpenCode plugin: it hears the retry status on its event hook and hands it to Beethoven's hook with the session, the status, the
// reason of its action, the message, the attempt and the time of the next one; any status that is not a retry (busy, idle) it leaves alone. The
// gate is a module this suite does not run, so its text is read.
test("OpencodeCli.TheGateHandsOverARetryStatusAndNothingElse", () => {
  const text = pluginText("ship/gate.mjs");
  for (const part of ["session.status", "\"retry\"", "event: \"status\"", "reason", "attempt", "next"]) assert.ok(text.includes(part), `the gate does not hand over a retry status: it lacks ${part}`);
  assert.equal(occurrences(text, "spawn("), 1, "the gate starts the hook from more than one place");
  // OpenCode stores a running tool's input from the object the gate rewrote, before the after-hook runs, so putting the model's arguments back
  // there changes nothing the model reads: the gate holds no copy of them and the after-hook restores none; a command Beethoven will refuse is
  // refused at the before-hook. The rewrite itself stays: the tool runs on the arguments the gate sets in place. The gate hands the answer to the
  // CLI as the tool's output: it remembers the answer by the call's id and replaces the tool's output with it in its after-tool hook.
  const before = text.indexOf("\"tool.execute.before\"");
  const after = text.indexOf("\"tool.execute.after\"");
  const system = text.indexOf("\"experimental.chat.system.transform\"");
  assert.ok(before >= 0 && after >= 0 && system >= 0 && after < system);
  assert.ok(!text.includes("const asked"), "the gate still keeps the arguments the model gave");
  assert.ok(!text.slice(after, system).includes("Object.assign(input.args"), "the after-hook still puts arguments back into a record that was stored before it ran");
  assert.ok(text.slice(before, after).includes("Object.assign(output.args, answer.args)"), "the before-hook no longer rewrites the arguments the tool runs on");
  assert.ok(text.includes("answer.output"), "the gate reads no output the hook answers with");
  assert.ok(text.includes("output.output = "));
});

// The gate is an OpenCode plugin: it hears a finished assistant message on its event hook (message.updated, the message's completed time set) and
// hands its tokens to Beethoven's hook once for each message id, with the session, so the turn's usage can be the sum of its steps.
test("OpencodeCli.TheGateHandsOverEachFinishedStepsTokensOnce", () => {
  const text = pluginText("ship/gate.mjs");
  for (const part of ["\"message.updated\"", "\"assistant\"", "time.completed", "counted.has(info.id)", "counted.add(info.id)", "event: \"usage\"", "sessionID: info.sessionID", "tokens: info.tokens"]) {
    assert.ok(text.includes(part), `the gate does not hand over a finished step's tokens: it lacks ${part}`);
  }
  assert.equal(occurrences(text, "spawn("), 1, "the gate starts the hook from more than one place");
});

// The facts map each model only to a shared name of the product's models.ini, one model to a name, and say for each mode what proves it: a mode the
// facts leave unproven says why, and each proven mode names its recordings.
test("OpencodeCli.ItsFactsMapOnlySharedNamesAndSayWhyAnUnprovenModeIsSo", () =>
  withPlugin({}, async (rig) => {
    const facts = pluginFacts();
    const models = tableIds(facts);
    const names = tableNames(facts);
    const shared = sharedNames(rig.engine.installedFile("config/models.ini"));
    assert.ok(models.length > 0);
    const taken = new Set();
    for (const [model, name] of Object.entries(names)) {
      assert.ok(shared.has(name), `${name} is not a shared name of models.ini`);
      assert.ok(!taken.has(name), `two models map to ${name}`);
      taken.add(name);
      assert.ok(models.includes(model), "a model the facts do not list is mapped");
    }
    for (const model of models) assert.ok(model in names, `${model} maps to no shared name`);
    const modes = Object.entries(facts.modes).map(([name, mode]) => [`modes.${name}`, mode]).concat([["mcp", facts.mcp]]);
    for (const [name, mode] of modes) {
      const source = facts.sources[`${name}.served`];
      assert.ok(typeof source === "string" && source !== "", mode.served === "proven" ? `${name}: a proven mode names no recording that proves it` : `${name}: an unproven mode does not say why it is so`);
    }
  }));

