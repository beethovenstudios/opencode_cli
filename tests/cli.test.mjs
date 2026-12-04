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

const NOTICE_KEY = "web_opencode_cli__notice";
const NAME_KEY = "web_opencode_cli__display_name";

/** Every language folder of the plugin's packs, each with what its web.json holds under the key (undefined: the key is missing). */
const packWords = (key) => readdirSync(join(pluginDir, "localization")).map((lang) => [lang, JSON.parse(readFileSync(join(pluginDir, "localization", lang, "web.json"), "utf8")).web?.[key]]);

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
    assert.equal(typeof (await engine.ask("account", "status", {})).body.login, "boolean", "opencode_cli provides no account");
    assert.ok((await engine.routes(5000)).body.routes.every((route) => route.api_style === "cli"), "opencode_cli provides no llm_style cli");
  }));

// The folder is the library's alone: it loads as a product plugin and holds the vendor's files.
test("OpencodeCli.ItRunsOnThePluginEngineAlone", () =>
  withPlugin({}, async () => {
    for (const file of ["cli.json", "config.json", "lib/vendor.js", "ship/gate.mjs", "ship/install_probe.mjs"]) {
      assert.ok(existsSync(join(pluginDir, file)) && pluginText(file) !== "", `opencode_cli has no ${file}`);
    }
    const config = pluginJson("config.json");
    assert.ok("program" in config);
    assert.ok("routes" in config);
    assert.deepEqual(config.routes.value, [], "the default routes list is not empty");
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

// The refresh runs `opencode models --verbose`, and what the plugin reads of it is exactly the models that are the CLI's own (provider
// opencode), active, free for input and output, and able to call tools, each with its shared name and the context its listing gives
// (none when it gives none).
test("OpencodeCli.ItsModelListIsTheFreeActiveToolModelsOfItsListing", () =>
  withPlugin({ lists: true }, async (rig) => {
    const refresh = rig.engine.ask("account", "refresh", { program: "" });
    await rig.awaitRuns(1);
    assert.deepEqual(rig.runs[0].argv, ["models", "--verbose"], "the refresh ran no model-list command");
    await rig.finishRun(verboseListing(), 0);
    const outcome = (await refresh).body;
    assert.equal(outcome.code, "saved", outcome.detail);
    assert.equal(outcome.detail, "3");
    const saved = await rig.stateFile("models");
    assert.ok(saved, "nothing was saved as the plugin's model list");
    assert.deepEqual(JSON.parse((await rig.engine.folderRead(saved)).text), { models: [
      { id: "opencode/beam-free", name: "beam", context: 1048576 },
      { id: "opencode/big-pickle", name: "big-pickle", context: 200000 },
      { id: "opencode/nolimit-free", name: "nolimit" }] });
  }));

// A listing that is not the CLI's (a notice, an error) saves nothing.
test("OpencodeCli.AListingItCannotReadSavesNothing", () =>
  withPlugin({ lists: true }, async (rig) => {
    const refresh = rig.engine.ask("account", "refresh", { program: "" });
    await rig.awaitRuns(1);
    await rig.finishRun("a new version is available\n", 0);
    const outcome = (await refresh).body;
    assert.equal(outcome.code, "refresh_refused", outcome.detail);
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

// The account offers a login (the facts name its arguments) and no refresh (OpenCode has no model-list command); the panel shows the
// CLI's name and its notice. Whether it offers an install follows the plugin's own command for the platform the host runs on, so the case
// asserts that the offer and the question agree and never which machine it runs on.
test("OpencodeCli.ItsAccountOffersLoginAndNoRefreshAndOffersAnInstallOnlyWhereItHasACommand", async () => {
  await withPlugin({}, async (rig) => {
    const status = (await rig.engine.ask("account", "status", {})).body;
    assert.equal(status.login, true, "the account offers no login");
    assert.equal(status.refresh, false, "the account offers a refresh, which OpenCode has no model-list command for");
    assert.equal(status.display_name, NAME_KEY);
    assert.equal(status.notice[0].key, NOTICE_KEY);
    assert.equal(packWords(NAME_KEY).find(([lang]) => lang === "en")[1], "OpenCode");
    for (const [lang, text] of packWords(NAME_KEY)) assert.ok(typeof text === "string" && text.length > 0, `${lang} pack holds no display name`);
    const { argv } = (await rig.engine.ask("account", "install_argv", {})).body;
    assert.equal(status.install, Array.isArray(argv) && argv.length > 0, "the account's offer of an install and its install question disagree");
  });
  // The install question per platform: the native build's installer script (opencode.ai/install.ps1) run by the system PowerShell with no
  // profile and its execution policy bypassed on Windows, never the npm build; no command for any other platform is on record, so the plugin
  // gives none there and the account offers no install: a command is never written from memory.
  await withPlugin({ host: "windows" }, async (rig) => {
    const { argv } = (await rig.engine.ask("account", "install_argv", {})).body;
    assert.deepEqual(argv, ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
      "-Command", "irm https://opencode.ai/install.ps1 | iex"]);
    assert.equal((await rig.engine.ask("account", "status", {})).body.install, true);
  });
  await withPlugin({ host: "linux" }, async (rig) => {
    const { argv } = (await rig.engine.ask("account", "install_argv", {})).body;
    assert.deepEqual(argv ?? [], []);
    assert.equal((await rig.engine.ask("account", "status", {})).body.install, false);
  });
});

// A login opens a console on the CLI's own program with the facts' login arguments, and ends when its window closes.
test("OpencodeCli.LoginOpensTheCliOwnConsoleWithItsArgs", () =>
  withPlugin({}, async (rig) => {
    const login = rig.engine.ask("account", "login", { login_id: await rig.engine.mintLogin(), program: "" });
    await rig.awaitOpened(1);
    assert.equal(rig.consoles.opened.length, 1);
    assert.equal(rig.consoles.opened[0].program, "/ram/bin/opencode", "the login did not open the CLI's own program");
    assert.deepEqual(rig.consoles.opened[0].args, ["auth", "login"]);
    rig.closeWindow();
    const outcome = (await login).body;
    assert.equal(outcome.code, "login_opened", outcome.detail);
  }));

// ---- the start ----------------------------------------------------------------------------------------------------------------------------

/** The gate's answer lets the tool run: it carries arguments to run on, or nothing, and no refusal. */
const gateAllows = (printed) => printed !== null && typeof printed === "object" && !("deny" in printed);

/** The verdict that refuses a call with @p reason (and Beethoven's result @p answer, when given). */
const refusedWith = (reason, answer = "") => ({ allow: false, reason, answer });

/** The verdict that allows a call and rewrites it to @p args, the rewrite replacing @p rewriteKey. */
const allowedWith = (args, rewriteKey) => ({ allow: true, args, rewrite_key: rewriteKey });

/** Starts OpenCode's process for a plain call with @p extra on the turn; answers the process (a made-up server). */
async function started(rig, text = "reply with the word ready", extra = {}) {
  const call = rig.post(text, extra);
  const process = await rig.server(0);
  return { call, process };
}

/** The config file the start of process @p index wrote into its session folder, parsed. */
async function configOf(rig, index = 0) {
  const text = await rig.written("/.bvn/opencode.json");
  assert.ok(text, "the start wrote no config");
  return JSON.parse(text);
}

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

/** Starts a plain call whose tool calls are offered to the agent named @p agent. */
async function startedAs(rig, agent, text = "reply with the word ready", extra = {}) {
  const { token } = await rig.engine.agent(agent);
  const call = rig.post(text, { ...extra, agentToken: token });
  const process = await rig.server(0);
  return { call, process };
}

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

// The facts name the leading recordings and say they were written by hand from the recorded runs; none holds the account's home, a session id
// of the CLI or a machine path.
test("OpencodeCli.McpRecordingsAreNamedAndScrubbed", () => {
  const sources = pluginFacts().sources;
  assert.ok("mcp.served" in sources, "sources has no 'mcp.served'");
  assert.ok("fixtures.hand_edited" in sources);
  const vendorId = /(ses|msg|per)_[A-Za-z0-9]+/;
  for (const file of ["mcp.ndjson", "mcp_hooks.ndjson"]) {
    assert.ok(sources["mcp.served"].includes(file), `mcp.served does not name ${file}`);
    assert.ok(sources["fixtures.hand_edited"].includes(file), `fixtures.hand_edited does not name ${file}`);
    const text = readFileSync(join(pluginDir, "tests", "fixtures", file), "utf8");
    assert.ok(text.length > 0);
    assert.ok(!text.includes("Users"));
    assert.ok(!text.includes("D:\\\\projects"));
    assert.ok(!vendorId.test(text));
  }
});

// ---- the gate's context, the usage's key, the user's folders, the ship files -------------------------------------------------------------

// The facts name the recordings that prove the mode and every file written by hand, and no recording holds the account's home, a session id
// of the CLI or a machine path.
test("OpencodeCli.TheManifestSourcesNameTheServedProof", () => {
  const sources = pluginFacts().sources;
  assert.ok("modes.server.served" in sources);
  assert.ok("fixtures.hand_edited" in sources);
  const vendorId = /(ses|msg|per)_[A-Za-z0-9]+/;
  for (const file of ["server.ndjson", "server_hooks.ndjson"]) {
    assert.ok(sources["modes.server.served"].includes(file), `modes.server.served does not name ${file}`);
    assert.ok(sources["fixtures.hand_edited"].includes(file), `fixtures.hand_edited does not name ${file}`);
    const text = readFileSync(join(pluginDir, "tests", "fixtures", file), "utf8");
    assert.ok(text.length > 0);
    assert.ok(!text.includes("Users"));
    assert.ok(!text.includes("D:\\\\projects"));
    assert.ok(!vendorId.test(text));
  }
});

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

// The facts say where each folder variable comes from and what is left alone, and that the home variable's name says test, so a later version
// of the CLI may drop it.
test("OpencodeCli.TheManifestSourcesNameTheFolderMoves", () => {
  const sources = pluginFacts().sources;
  assert.ok("env.folders" in sources, "sources has no 'env.folders'");
  const text = sources["env.folders"];
  for (const name of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "OPENCODE_TEST_HOME", "XDG_CACHE_HOME"]) assert.ok(text.includes(name), `env.folders does not name ${name}`);
  assert.ok(text.includes("may drop"), `env.folders does not warn that the home variable may go: ${text}`);
  assert.ok(text.includes("Model not found"), `env.folders does not say why the cache is left alone: ${text}`);
});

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
    assert.equal((await rig.engine.ask("account", "status", {})).body.notice[0].key, NOTICE_KEY, "the panel is not given the plugin's notice key");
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
// config names the copy. The install runs from an id the installer capability minted, since the plugin gives no install command of its own.
test("OpencodeCli.TheInstallStepCopiesTheShipProbe", () =>
  withPlugin({}, async (rig) => {
    const probe = pluginText("ship/install_probe.mjs");
    assert.ok(probe.length > 0, "opencode_cli has no ship/install_probe.mjs");
    const install = await installThroughAMintedId(rig);
    assert.equal(install.outcome.code, "installed", install.outcome.detail);
    assert.ok(install.step.folder, "the install step ran in no folder");
    assert.deepEqual(install.step.argv, ["models"]);
    const kept = install.step.folder;
    assert.equal((await rig.engine.folderRead(`${kept}/install/probe.mjs`)).text, probe, "the install step does not copy the ship probe");
    const writes = (await rig.engine.folderLog()).writes;
    assert.ok(!writes.includes(`${kept}/install/probe.js`), "the install step writes a probe built as text");
    const config = JSON.parse((await rig.engine.folderRead(`${kept}/install/opencode.json`)).text);
    assert.deepEqual(config.plugin, [`file://${kept.startsWith("/") ? "" : "/"}${kept}/install/probe.mjs`]);
  }));

/** Runs an install of the plugin through an id minted by the installer capability (as the account's install question mints one), since the
 *  plugin gives no install command of its own: the installer runs the minted command, then the plugin's install step runs and ends well.
 *  Answers { step, outcome }. */
async function installThroughAMintedId(rig, argv = ["opencode_setup", "--quiet"]) {
  const installId = await rig.engine.mintInstall(argv);
  assert.ok(installId, "no install id was minted");
  const asked = rig.engine.ask("account", "install", { install_id: installId });
  await rig.awaitInstalls(1);
  rig.installs[0].finish(0);
  await rig.awaitRuns(1);
  const step = rig.runs[0];
  await rig.finishRun("", 0);
  return { step, outcome: (await asked).body };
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
    const install = await installThroughAMintedId(rig);
    assert.equal(install.outcome.code, "installed", install.outcome.detail);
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

// ---- the search folders, the gate's reading of a call, and the turn's end -------------------------------------------------------------------

import { readCapture } from "./acp_replay.mjs";
import { runVendor } from "./rig.mjs";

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

// The mode in which a CLI runs with Beethoven's MCP server as the source of its tools is named `mcp`: no plugin's facts hold the old name as a
// block, as the process block's mode, as a word the process carries, or anywhere in the file. The old name is joined from two parts so this
// case does not itself name it.
test("CliPlugins.NoVendorNamesTheOldMode", () => {
  const oldMode = `cli_${"runner"}`;
  const text = pluginText("cli.json");
  const facts = JSON.parse(text);
  assert.ok(!(oldMode in facts), `opencode_cli still has a block named ${oldMode}`);
  const block = facts.process ?? {};
  assert.notEqual(block.mode, oldMode, "opencode_cli runs its process on the old mode");
  for (const word of block.carries ?? []) assert.notEqual(word, oldMode, "opencode_cli carries the old mode");
  assert.ok(!text.includes(oldMode), "opencode_cli names the old mode somewhere in its facts");
});
