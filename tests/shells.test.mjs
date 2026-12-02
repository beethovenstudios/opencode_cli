// What the plugin reads a shell call of the CLI as, on each shell it runs: PowerShell where the plugin's host is told Windows, a POSIX shell
// where it is told Linux. A lookup the model typed through the CLI's shell tool means a tool Beethoven serves; the serve exit is handed the
// generic call (its form, its tool, its parts), and the case judges that call. The lookups themselves are cli_host's data
// (shell_lookups.json); the plugin only names its shell tool.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";

import { libraryFile, facts as pluginFacts } from "./cli_server.mjs";
import { gateInput, gateInputs, playOpen, pluginText, recordedReplay, withPlugin } from "./rig.mjs";

/** The two hosts the plugin is told it runs on, and the shell each runs the CLI's shell tool in. */
const HOSTS = ["windows", "linux"];
const SHELL_OF = { windows: "powershell", linux: "posix_sh" };

/** One case for each host: the same body, the plugin told that host. */
const eachHost = (name, body) => {
  for (const host of HOSTS) test(`Shells/OpencodeCliShells.${name}/${host}`, () => body(host));
};

/** The recorded bash input with its command set to @p line (and its starting folder to @p folder when given). */
function bashInput(line, folder) {
  const input = structuredClone(gateInput(gateInputs(), "before", "bash", 0));
  assert.ok(input && input.args, "the recording holds no bash input");
  input.args.command = line;
  if (folder !== undefined) input.args.workdir = folder;
  return input;
}

/** A plain call of the agent "gate-agent" started and its session opened, so a gate input that names the session reaches the serve exit. */
async function openGate(rig) {
  const { token } = await rig.engine.agent("gate-agent");
  rig.post("reply with the word ready", { agentToken: token });
  const process = await rig.server(0);
  await playOpen(recordedReplay("server.ndjson"), process);
  return process;
}

/** Runs @p body with a plugin told @p host, a gate turn open: `serve(line, folder)` answers the generic call the serve exit was handed,
 *  `serveFull` the call and the gate's printed answer. */
async function onGate(host, body) {
  await withPlugin({ host }, async (rig) => {
    await openGate(rig);
    const serveFull = async (line, folder) => {
      const seen = await rig.throughTheHandler(bashInput(line, folder));
      assert.ok(seen.served, `${line}: reached no served call (${JSON.stringify(seen.answer)})`);
      return { call: seen.served, answer: seen.answer };
    };
    await body(rig, async (line, folder) => (await serveFull(line, folder)).call, serveFull);
  });
}

/** The lookups a call stands for, as the plugin read them: its parts, or the one tool of a call that is a single lookup. A call that is no
 *  lookup (form is not answer) holds none. */
function partsOf(call) {
  if (call.form !== "answer") return [];
  const parts = (call.parts ?? []).map((one) => ({ tool: one.tool, args: one.args }));
  if (parts.length === 0 && call.served_tool) parts.push({ tool: call.served_tool, args: call.args });
  return parts;
}

/** The parts of a call that name a tool (a part that only echoes or answers nothing is left out). */
const lookupsOf = (call) => partsOf(call).filter((one) => one.tool !== "");

const part = (tool, args) => ({ tool, args });
const reading = (path) => part("read_file", { path });
const listing = (path, pattern = "*") => part("list_files", { path, pattern });
const echo = (text) => part("", { text });
const history = (against, path = "") => part("history", { path, against });

/** Asserts that every line of @p table, [line, parts], is answered as the parts it names. @p of reads a call into its parts. */
async function expectAnswered(serve, table, of = partsOf) {
  for (const [line, parts] of table) {
    const call = await serve(line);
    assert.equal(call.form, "answer", `${line}: refused as a run`);
    assert.deepEqual(of(call), parts, line);
  }
}

/** Asserts that every line of @p lines stays a run, whole: no part of it was read as a lookup. */
async function expectRuns(serve, lines) {
  for (const line of lines) {
    const call = await serve(line);
    assert.equal(call.form, "command", line);
    assert.equal(call.served_tool, "run", line);
    assert.deepEqual(call.parts ?? [], [], `${line}: a part of it was read as a lookup`);
  }
}

// ---- the shells ---------------------------------------------------------------------------------------------------------------------

const onWindows = (host) => host === "windows";
const joint = (host) => (onWindows(host) ? "; " : " && ");
const chainListing = (host) => (onWindows(host) ? "Get-ChildItem -Force" : "ls -la");
const chainRead = (host, path) => (onWindows(host) ? "Get-Content " : "cat ") + path;

/** A lookup command line of the shell of @p host, by the tool it means. */
function lookupLine(host, tool) {
  const lines = onWindows(host)
    ? { list_files: "Get-ChildItem -Force | Select-Object Name,Length", read_file: "Get-Content linked_list.py" }
    : { list_files: "ls -la", read_file: "cat linked_list.py" };
  return { history: "git diff HEAD -- linked_list.py", search: "rg -n \"needle\" src", ...lines }[tool];
}

// A plain call's start on Windows unsets SHELL, so OpenCode always runs the bash tool in PowerShell there; elsewhere the variable is the user's.
eachHost("ThePlainCallsStartDecidesTheShellOnThisPlatform", (host) =>
  withPlugin({ host }, async (rig) => {
    const call = rig.post("reply with the word ready");
    const process = await rig.server(0);
    const unset = process.child.envUnset;
    assert.ok(unset.includes("OPENCODE_CONFIG_CONTENT"), "the inline config is not unset");
    if (onWindows(host)) assert.ok(unset.includes("SHELL"), "OpenCode may still pick a POSIX shell on Windows");
    else assert.ok(!unset.includes("SHELL"), "the user's shell is unset off Windows");
    process.exit(0);
    await call.catch(() => {});
  }));

// The plugin decides, as it does for its other tools, that a lookup the model made through its shell tool means a tool Beethoven serves: the
// generic call names the tool and its arguments in the answer form, and the shell's own command is not what runs.
eachHost("ALookupThroughTheShellToolIsReadAsTheToolItMeans", (host) =>
  onGate(host, async (rig, serve) => {
    const expected = [
      ["list_files", { path: "", pattern: "*" }],
      ["read_file", { path: "linked_list.py" }],
      ["history", { path: "linked_list.py", against: "head" }],
      ["search", { text: "needle", path: "src", glob: "", regex: true }],
    ];
    for (const [tool, args] of expected) {
      const line = lookupLine(host, tool);
      const call = await serve(line);
      assert.equal(call.form, "answer", `${tool}: ${line}`);
      assert.equal(call.served_tool, tool, line);
      assert.deepEqual(call.args, args, line);
      assert.equal(call.vendor_tool, "bash", "the call is not the model's own shell call");
    }
  }));

// A command that is no plain lookup stays a command: a program that is no lookup, a pipe into anything but a formatter the data names, a chain
// with a part that is no lookup and a redirection are all the shell tool's run tool.
eachHost("ACommandThatIsNoLookupIsStillARun", (host) =>
  onGate(host, async (rig, serve) => {
    const list = lookupLine(host, "list_files");
    const read = lookupLine(host, "read_file");
    for (const line of ["python other.py", `${list} | Remove-Item`, `${list} > out.txt`, `${read} && python run.py`]) {
      const call = await serve(line);
      assert.equal(call.form, "command", line);
      assert.equal(call.served_tool, "run", line);
      assert.equal(call.rewrite_key, "command", line);
    }
  }));

// A command that is a chain of lookups is one served call of several parts, in the order the model wrote them.
eachHost("AChainOfLookupsIsOneCallOfSeveralParts", (host) =>
  onGate(host, async (rig, serve) => {
    const line = chainListing(host) + joint(host) + chainRead(host, "linked_list.py");
    const call = await serve(line);
    assert.equal(call.form, "answer", line);
    assert.equal(call.vendor_tool, "bash", "the call is not the model's own shell call");
    assert.equal(call.parts.length, 2, line);
    assert.equal(call.parts[0].tool, "list_files");
    assert.deepEqual(call.parts[0].args, { path: "", pattern: "*" });
    assert.equal(call.parts[0].header, chainListing(host), "a part is shown as the model wrote it");
    assert.equal(call.parts[1].tool, "read_file");
    assert.deepEqual(call.parts[1].args, { path: "linked_list.py" });
    assert.equal(call.parts[1].header, chainRead(host, "linked_list.py"), "a part is shown as the model wrote it");
  }));

// A cd part sets the folder the parts after it use, and the cd itself is no part of the call.
eachHost("AChainsCdSetsTheFolderOfTheLaterParts", (host) =>
  onGate(host, async (rig, serve) => {
    const call = await serve(`cd src${joint(host)}${chainRead(host, "a.py")}`);
    assert.equal(call.parts.length, 1);
    assert.equal(call.parts[0].tool, "read_file");
    assert.deepEqual(call.parts[0].args, { path: "src/a.py" });
  }));

// A reviewer's habit: cd into the session folder, then ask for the history. The cd is no part, the history is answered.
eachHost("ACdIntoTheSessionFolderThenALookupIsAnsweredAsTheLookup", (host) =>
  onGate(host, async (rig, serve) => {
    const call = await serve(`cd "D:\\work\\session\\1"${joint(host)}git log --oneline -5`);
    assert.equal(call.form, "answer");
    assert.equal(call.parts.length, 1);
    assert.equal(call.parts[0].tool, "history");
  }));

// A chain with a part that is no listed lookup (and no cd) is not a lookup: it stays the shell tool's run.
eachHost("AChainWithOnePartThatIsNoLookupIsStillARun", (host) =>
  onGate(host, async (rig, serve) => {
    await expectRuns(serve, [`${chainListing(host)}${joint(host)}python other.py`, `cd src${joint(host)}python other.py`]);
  }));

// What a chain may not hold stays refused: a redirection, an or-chain, a substitution, a backtick and a pipe into anything but a listed
// formatter make the line a run, whole.
eachHost("AChainWithARedirectionOrAnOrOrASubstitutionIsStillARun", (host) =>
  onGate(host, async (rig, serve) => {
    const list = chainListing(host);
    const read = chainRead(host, "linked_list.py");
    const j = joint(host);
    await expectRuns(serve, [`${list} > out.txt`, `${list} || rm x`, `${list}${j}${read} > out.txt`, `${list}${j}${read} | Remove-Item`,
      `${list}${j}$(${read})`, `${list}${j}\`${read}\``]);
  }));

/** The commands the CLI's models were seen to type, with the parameters and flags the shell accepts for a lookup. */
function wideLookups(host) {
  if (onWindows(host)) {
    return [
      ["Get-Content -LiteralPath \"linked_list.py\"; Write-Output \"---TESTS---\"; Get-Content -LiteralPath \"tests/test_linked_list.py\"",
        [reading("linked_list.py"), echo("---TESTS---"), reading("tests/test_linked_list.py")]],
      ["Get-ChildItem -LiteralPath . -Recurse -File | Select-Object FullName", [listing("", "**/*")]],
      ["Get-Content -Path a.py -TotalCount 20", [part("read_file", { path: "a.py", from: "1", to: "20" })]],
      ["Get-Content a.py -Raw", [reading("a.py")]],
      ["Get-ChildItem -Path src -Filter *.py", [listing("src", "*.py")]],
      ["Get-ChildItem -Directory -Force", [listing("")]],
      ["Select-String -Path src -Pattern \"needle\" -SimpleMatch", [part("search", { text: "needle", path: "src", glob: "", regex: false })]],
      ["Get-ChildItem -Force | Select-Object Name,Length; Write-Output \"---\"; Get-Content linked_list.py -Raw",
        [listing(""), echo("---"), reading("linked_list.py")]],
      ["Write-Output '---'", [echo("---")]],
      ["rg -n \"a|b|c\"", [part("search", { text: "a|b|c", path: "", glob: "", regex: true })]],
      ["Get-Location", [part("", { folder: true })]],
      ["pwd", [part("", { folder: true })]],
      ["gl", [part("", { folder: true })]],
      ["exit", [echo("")]],
      ["exit 0", [echo("")]],
      ["git diff run_start -- a.py b.py 2>$null; echo \"---\"; git log --oneline -3",
        [history("run_start", "a.py"), history("run_start", "b.py"), echo("---"), history("run_start")]],
      ["git -C src diff HEAD -- a.py", [history("head", "src/a.py")]],
      ["Get-ChildItem 2>$null", [listing("")]],
      ["Get-Content a.py 2>&1", [reading("a.py")]],
      ["Get-ChildItem -Force -Recurse -Depth 3 src", [listing("src", "**/*")]],
      ["rg -n -i \"needle\" src -g \"*.py\"", [part("search", { text: "needle", path: "src", glob: "*.py", regex: true, ignore_case: true })]],
      ["echo test", [echo("test")]],
      ["Write-Output \"two words\"", [echo("two words")]],
      ["$true", [echo("")]],
      ["history", [history("run_start")]],
      ["Get-ChildItem; echo test; $true; history", [listing(""), echo("test"), echo(""), history("run_start")]],
    ];
  }
  return [
    ["cat linked_list.py; echo \"---TESTS---\"; cat tests/test_linked_list.py", [reading("linked_list.py"), echo("---TESTS---"), reading("tests/test_linked_list.py")]],
    ["find src -type f", [listing("src", "**/*")]],
    ["head -n 20 a.py", [part("read_file", { path: "a.py", from: "1", to: "20" })]],
    ["ls -la -- src", [listing("src")]],
    ["grep -rn \"needle\" src", [part("search", { text: "needle", path: "src", glob: "", regex: true })]],
    ["echo '---'", [echo("---")]],
    ["rg -n \"a|b|c\"", [part("search", { text: "a|b|c", path: "", glob: "", regex: true })]],
    ["pwd", [part("", { folder: true })]],
    ["exit", [echo("")]],
    ["exit 0", [echo("")]],
    ["git diff run_start -- a.py b.py 2>/dev/null; echo \"---\"; git log --oneline -3",
      [history("run_start", "a.py"), history("run_start", "b.py"), echo("---"), history("run_start")]],
    ["git -C src diff HEAD -- a.py", [history("head", "src/a.py")]],
    ["ls 2>/dev/null", [listing("")]],
    ["cat a.py 2>&1", [reading("a.py")]],
    ["rg -n -i \"needle\" src -g \"*.py\"", [part("search", { text: "needle", path: "src", glob: "*.py", regex: true, ignore_case: true })]],
    ["echo test", [echo("test")]],
    ["echo \"two words\"", [echo("two words")]],
    ["true", [echo("")]],
    ["history", [history("run_start")]],
    ["ls && echo test && true && history", [listing(""), echo("test"), echo(""), history("run_start")]],
  ];
}

// A lookup's parameters are read as the shell reads them, from the plugin's data: the commands the CLI's models typed and were refused for (a
// named path parameter, a range, a literal echoed between reads) are answered in one call.
eachHost("ALookupWithTheShellsOwnParametersIsAnswered", (host) =>
  onGate(host, async (rig, serve) => expectAnswered(serve, wideLookups(host))));

/** The git lookups the CLI's models were seen to type, alone and chained, with the history asks they are read as. */
function gitLookups(host) {
  const echoed = onWindows(host) ? "\"----\"" : "echo \"----\"";
  return [
    ["git status", [history("run_start")]],
    ["git status --short", [history("run_start")]],
    ["git status -s", [history("run_start")]],
    ["git status --porcelain", [history("run_start")]],
    ["git log --oneline -20", [history("run_start")]],
    ["git log -5", [history("run_start")]],
    ["git log -n 5", [history("run_start")]],
    ["git log --oneline --stat", [history("run_start")]],
    ["git diff", [history("run_start")]],
    ["git diff --stat", [history("run_start")]],
    ["git diff --name-only", [history("run_start")]],
    ["git diff HEAD", [history("head")]],
    ["git diff --stat HEAD", [history("head")]],
    ["git show --stat HEAD", [history("head")]],
    ["git diff -- a.py b.py", [history("run_start", "a.py"), history("run_start", "b.py")]],
    ["git diff HEAD -- a.py", [history("head", "a.py")]],
    ["git log --oneline -20; git status --short", [history("run_start"), history("run_start")]],
    ["git status --short; git diff -- tests/test_cli.py wordfreq/__main__.py",
      [history("run_start"), history("run_start", "tests/test_cli.py"), history("run_start", "wordfreq/__main__.py")]],
    [`git status --porcelain; ${echoed}; git diff --stat HEAD`, [history("run_start"), echo("----"), history("head")]],
  ];
}

// A git lookup is answered by `history` with the arguments the tool takes (it requires `against`), alone and in a chain.
eachHost("AGitLookupIsAnsweredByHistoryWithTheArgumentsItTakes", (host) =>
  onGate(host, async (rig, serve) => expectAnswered(serve, gitLookups(host))));

// In PowerShell a bare quoted string as a statement writes itself, as echo does in the POSIX shells: the call is answered part by part, each
// string as an echo part holding its text with the shell's escapes applied. In a POSIX shell a bare string is a command name, so a chain
// holding one is a run.
eachHost("ABareStringInAChainIsAnEchoPartOnlyWhereTheShellEchoesIt", (host) =>
  onGate(host, async (rig, serve) => {
    if (onWindows(host)) {
      await expectAnswered(serve, [
        ["Get-Content -Raw src\\report.py; \"`n===UTIL===`n\"; Get-Content -Raw src\\util.py; \"`n===TESTS===`n\"; Get-Content -Raw tests\\test_report.py",
          [reading("src/report.py"), echo("\n===UTIL===\n"), reading("src/util.py"), echo("\n===TESTS===\n"), reading("tests/test_report.py")]],
        ["\"hello there\"", [echo("hello there")]],
        ["'---'", [echo("---")]],
        ["'a`nb'", [echo("a`nb")]],
        ["\"a`tb\"", [echo("a\tb")]],
        ["\"say `\"hi`\"\"", [echo("say \"hi\"")]],
        ["Get-Content a.py; '---'", [reading("a.py"), echo("---")]],
      ]);
    } else {
      await expectRuns(serve, ["cat a.py; \"---\"; cat b.py", "\"hello there\"", "cat a.py && '---'"]);
    }
  }));

// The tool's starting folder is where a lookup starts, as a leading cd is: a read of a.py with the folder src reads src/a.py.
eachHost("AToolsWorkdirIsTheStartingFolderOfALookup", (host) =>
  onGate(host, async (rig, serve, serveFull) => {
    const { call } = await serveFull(chainRead(host, "a.py"), "src");
    const parts = partsOf(call);
    assert.equal(parts.length, 1, "the read of a.py in src was not answered");
    assert.deepEqual(parts[0], reading("src/a.py"));
  }));

// A git command that names its folder with -C is that folder's lookup: two of them are two history parts.
eachHost("AGitCommandWithItsFolderNamedIsALookupOfThatFolder", (host) =>
  onGate(host, async (rig, serve) => {
    const call = await serve(`git -C /work/project log --oneline -5${joint(host)}git -C /work/project status --short`);
    assert.deepEqual(partsOf(call).map((one) => one.tool), ["history", "history"]);
  }));

// The mapping is data, beside the shared library's other data: its lookups list, for each shell, the lookups that mean a tool, and the plugin's
// own declaration names its shell tool and the argument for the command and the starting folder; no code names a shell command.
eachHost("TheShellToolsLookupsAreDataInTheSharedLibrary", async (host) => {
  const lookups = JSON.parse(libraryFile("shell_lookups.json"));
  assert.ok(Object.keys(lookups).length > 0, "the shared library lists no shell lookups");
  assert.ok(SHELL_OF[host] in lookups, "no lookups for the shell this platform runs");
  for (const shell of ["powershell", "posix_sh"]) {
    const list = lookups[shell]?.lookups;
    assert.ok(Array.isArray(list) && list.length > 0, `${shell}: no lookups`);
    const tools = new Set();
    for (const lookup of list) {
      assert.ok(Array.isArray(lookup.words) && lookup.words.length > 0 && typeof lookup.tool === "string" && lookup.tool !== "",
        `${shell}: a declaration names no command words or no tool: ${JSON.stringify(lookup)}`);
      tools.add(lookup.tool);
    }
    for (const tool of ["list_files", "read_file", "history", "search"]) assert.ok(tools.has(tool), `${shell}: no lookup means ${tool}`);
    assert.ok(Array.isArray(lookups[shell].tails), `${shell}: the formatters a lookup may end with are not listed`);
  }
  const bash = pluginFacts().tools.bash;
  assert.equal(bash.command_arg, "command");
  assert.equal(bash.folder_arg, "workdir");
  assert.equal(bash.shell.windows, "powershell");
  assert.equal(bash.shell.posix, "posix_sh");
  assert.ok(!("lookups" in bash), "the plugin keeps a copy of the shell lookups the library holds");
  for (const [file, code] of [["lib/vendor.js", pluginText("lib/vendor.js")], ["cli_host/lib/shell_lookups.js", libraryFile("lib/shell_lookups.js")]]) {
    assert.ok(code !== "", `${file} cannot be read`);
    for (const command of ["Get-ChildItem", "Get-Content", "git diff", "git log", "Set-Location", "Get-Location"]) {
      assert.ok(!code.includes(command), `${file} names the shell command ${command}`);
    }
  }
});

// A lookup the serve handler answers (the native call is not run, the answer is the call's output) reaches the CLI as the output the tool is
// to show: the gate's answer carries it, and it is no refusal, which the CLI shows as a failed call.
eachHost("AnAnsweredLookupIsTheToolsOutputAndNoRefusal", (host) =>
  onGate(host, async (rig) => {
    rig.state.verdict = { allow: false, reason: "[serve.answer]\nlinked_list.py", answer: "linked_list.py", as_output: true };
    const printed = await rig.hookOf(bashInput(lookupLine(host, "list_files")));
    assert.equal(typeof printed, "object", JSON.stringify(printed));
    assert.ok(!("deny" in printed), `the answer is told as a refusal: ${JSON.stringify(printed)}`);
    assert.equal(printed.output, "linked_list.py", JSON.stringify(printed));
  }));

/** A read of two or more files in one command, which the shell prints one after the other. */
function multiFileReads(host) {
  if (onWindows(host)) {
    return [
      ["cat a.py b.py", [reading("a.py"), reading("b.py")]],
      ["type a.py b.py", [reading("a.py"), reading("b.py")]],
      ["Get-Content a.py, b.py", [reading("a.py"), reading("b.py")]],
      ["Get-Content a.py,b.py", [reading("a.py"), reading("b.py")]],
      ["cat src/a.py tests/b.py c.py", [reading("src/a.py"), reading("tests/b.py"), reading("c.py")]],
      ["cat a.py b.py; Write-Output '---'; Get-Content c.py, d.py", [reading("a.py"), reading("b.py"), echo("---"), reading("c.py"), reading("d.py")]],
    ];
  }
  return [
    ["cat a.py b.py", [reading("a.py"), reading("b.py")]],
    ["cat src/a.py tests/b.py c.py", [reading("src/a.py"), reading("tests/b.py"), reading("c.py")]],
    ["cat a.py b.py && echo '---' && cat c.py d.py", [reading("a.py"), reading("b.py"), echo("---"), reading("c.py"), reading("d.py")]],
  ];
}

// A model that reads two files with one command is answered as the reads of each file, in the order it named them, alone and inside a chain.
eachHost("ACatOfSeveralFilesIsAnsweredAsAReadOfEach", (host) =>
  onGate(host, async (rig, serve) => expectAnswered(serve, multiFileReads(host))));

// A session that may not run commands asks for the project's tests by their usual command lines: they are answered as the lookup of the
// project's tests, alone, with a formatter after them and inside a chain.
eachHost("ARequestForTheProjectsTestsIsAnsweredAsALookupOfThem", (host) =>
  onGate(host, async (rig, serve) => {
    const tests = part("project_tests", {});
    const asked = onWindows(host)
      ? [["python -m pytest -q", [tests]], ["python -m pytest tests/test_matrix_json.py -q 2>&1 | Select-Object -Last 20", [tests]],
        ["pytest -q", [tests]], ["Get-Content a.py; python -m pytest -q", [reading("a.py"), tests]]]
      : [["python -m pytest -q", [tests]], ["python -m pytest tests/test_matrix_json.py -q 2>&1", [tests]],
        ["pytest -q", [tests]], ["cat a.py && python -m pytest -q", [reading("a.py"), tests]]];
    for (const [line, parts] of asked) {
      const call = await serve(line);
      assert.equal(call.form, "answer", `${line}: refused as a run`);
      assert.deepEqual(partsOf(call).map((one) => one.tool), parts.map((one) => one.tool), line);
    }
  }));

// ---- cases that hold on either shell ----------------------------------------------------------------------------------------------------

/** Runs @p body with a gate turn open on the default host. */
const onDefault = (body) => onGate("windows", body);

// Every shell's lookups are read by the one reader on every host, not only the shell this host's start picks: the reader is the library's and
// the host only chooses which shell's data it is handed. A shell's data may leave out a pattern it has no use for (the POSIX shell has no
// guarded body and no assignment); a pattern left out is none, never one that matches every line.
test("OpencodeCli.EveryShellsLookupsAreReadOnEveryHost", () =>
  withPlugin({}, async (rig) => {
    const data = libraryFile("shell_lookups.json");
    rig.engine.onExit("module_op", (frame) => (frame.op === "asset.read" ? { ok: true, result: { text: data }, error_token: "" }
      : { ok: false, result: null, error_token: "unavailable" }));
    const answer = await rig.engine.script(`
import { readCommand } from "plugin:cli_host/lib/shell_lookups.js";
const folder = "<session>\\\\.bvn\\\\tree\\\\1";
const read = function (line, shell) {
  try { return readCommand(line, folder, shell); } catch (failure) { return { threw: String(failure) }; }
};
globalThis.bvnCase = JSON.stringify({
  posix_chain: read("ls -la && cat a.py", "posix_sh"),
  posix_run: read("python other.py", "posix_sh"),
  powershell_chain: read("Get-ChildItem -Force; Get-Content a.py", "powershell"),
  powershell_run: read("python other.py", "powershell"),
});
`);
    assert.equal(answer.error, undefined, answer.error);
    const read = typeof answer.value === "string" ? JSON.parse(answer.value) : answer.value;
    for (const shell of ["posix", "powershell"]) {
      const chain = read[`${shell}_chain`];
      assert.ok(chain && !("threw" in chain), `the reader failed on a chain of lookups: ${JSON.stringify(chain)}`);
      assert.equal(chain.chained, true, JSON.stringify(chain));
      assert.deepEqual(chain.parts.map((one) => [one.tool, one.args]), [["list_files", { path: "", pattern: "*" }], ["read_file", { path: "a.py" }]]);
      assert.equal(read[`${shell}_run`], null, `a program that is no lookup was read as one, or the reader failed: ${JSON.stringify(read[`${shell}_run`])}`);
    }
  }));

// How a command is split into parts is data, beside the lookups: the words that join parts and the words that change the folder are listed for
// each shell, and no code names any of them.
test("OpencodeCli.TheShellsChainRulesAreDataInTheSharedLibrary", () => {
  const lookups = JSON.parse(libraryFile("shell_lookups.json"));
  assert.ok(Object.keys(lookups).length > 0);
  const has = (list, word) => Array.isArray(list) && list.includes(word);
  for (const shell of ["powershell", "posix_sh"]) {
    const chain = lookups[shell]?.chain;
    assert.ok(chain && Object.keys(chain).length > 0, `${shell}: the lookups list no chain rules`);
    assert.ok(Array.isArray(chain.joints) && chain.joints.length > 0, `${shell}: no words join a chain's parts`);
    assert.ok(has(chain.joints, ";"), `${shell}: ; does not join parts`);
    assert.ok(Array.isArray(chain.folder) && chain.folder.length > 0, `${shell}: no word changes the folder`);
    assert.ok(has(chain.folder, "cd"), `${shell}: cd is not listed`);
    assert.ok(has(chain.echo, "echo"), `${shell}: echo does not echo its text`);
    assert.ok(has(chain.empty, "exit"), `${shell}: exit does not answer nothing`);
    assert.ok(has(chain.here, "pwd"), `${shell}: pwd does not name the folder`);
    assert.ok(has(chain.quiet, "2>&1"), `${shell}: 2>&1 is not dropped`);
  }
  assert.ok(has(lookups.posix_sh.chain.joints, "&&"), "&& does not join parts of a POSIX chain");
  assert.ok(has(lookups.powershell.chain.folder, "Set-Location"), "Set-Location does not change the folder of a PowerShell chain");
  assert.ok(has(lookups.powershell.chain.quiet, "2>$null"));
  assert.ok(has(lookups.posix_sh.chain.quiet, "2>/dev/null"));
});

// A formatter that ends a listing may carry an argument (the first N names), and a listing may name its filter: the listing is answered as the
// tool that lists, whatever the formatter after it shows.
test("OpencodeCli.AListingEndedByAFormatterWithAnArgumentIsStillAListing", () =>
  onDefault(async (rig, serve) => {
    for (const line of ["Get-ChildItem -Force | Select-Object Name, Length", "Get-ChildItem -Recurse -File -Filter *.json | Select-Object FullName -First 50",
      "Get-ChildItem -Recurse -File | Select-Object -First 20 FullName", "Get-ChildItem -Recurse -File | Select-Object -ExpandProperty FullName"]) {
      const call = await serve(line);
      assert.equal(call.form, "answer", `${line}: refused as a run`);
      const parts = partsOf(call);
      assert.equal(parts.length, 1, line);
      assert.equal(parts[0].tool, "list_files", line);
      assert.equal(parts[0].args.path, "", line);
    }
  }));

// A separator inside quotes is literal: a search for "a;b" is one search, not two commands.
test("OpencodeCli.ASeparatorInsideQuotesIsLiteral", () =>
  onDefault(async (rig, serve) => {
    const parts = partsOf(await serve("rg -n \"a;b && c\" src"));
    assert.equal(parts.length, 1, "the quoted separators split the search");
    assert.equal(parts[0].tool, "search");
    assert.equal(parts[0].args.text, "a;b && c");
  }));

// A search for the files that hold a text and one that leaves a folder out are still searches (the answer is a superset of the asked one),
// never a run.
test("OpencodeCli.ASearchForFilesOrWithAnExcludedGlobIsStillASearch", () =>
  onDefault(async (rig, serve) => {
    for (const line of ["rg -n \"needle\" src --glob '!build/**' -l", "rg -l \"needle\" src"]) {
      const parts = partsOf(await serve(line));
      assert.equal(parts.length, 1, line);
      assert.equal(parts[0].tool, "search", line);
      assert.equal(parts[0].args.text, "needle", line);
      assert.equal(parts[0].args.path, "src", line);
    }
  }));

// Reading several files is still only reading: a redirection after the list, or a flag the lookup does not list, makes the line a run, whole.
test("OpencodeCli.ACatOfSeveralFilesWithARedirectionOrAnUnlistedFlagIsStillARun", () =>
  onDefault(async (rig, serve) => expectRuns(serve, ["cat a.py b.py > out.txt", "cat a.py --unlisted b.py"])));

// `npm test` asks for the project's tests and nothing else: a word after `test` asks for a run the record is not, so such a line takes no part
// in the lookups.
test("OpencodeCli.NpmTestIsALookupAndNpmTestWithAnythingAfterItIsARun", () =>
  onDefault(async (rig, serve) => {
    const bare = await serve("npm test");
    assert.equal(bare.form, "answer", "npm test: refused as a run");
    assert.equal(partsOf(bare).length, 1);
    await expectRuns(serve, ["npm test publish", "npm test -- --watch", "npm test -- publish"]);
  }));

// Only the project's tests are answered so. Any other program a read-only session asks to run stays a run.
test("OpencodeCli.AnyOtherProgramIsStillARun", () =>
  onDefault(async (rig, serve) => expectRuns(serve, ["python other.py", "python -m http.server"])));

// A formatter that only formats the text a lookup printed changes nothing a lookup answers, so the line is still read as its lookups, whole.
test("OpencodeCli.ALookupEndedByFormattersThatOnlyFormatTheTextIsStillALookup", () =>
  onDefault(async (rig, serve) => {
    const cases = [
      ["python -m pytest -q 2>&1 | Out-String", ["project_tests"]],
      ["Get-Content src/orders.py | Out-String", ["read_file"]],
      ["Get-ChildItem -Recurse -File | Select-Object -ExpandProperty FullName; Write-Output \"---ORDERS---\"; Get-Content src/orders.py | Out-String",
        ["list_files", "", "read_file"]],
      ["Get-ChildItem | Select-Object Name | Format-Table -AutoSize", ["list_files"]],
    ];
    for (const [line, tools] of cases) {
      const call = await serve(line);
      assert.equal(call.form, "answer", `${line}: refused as a run`);
      assert.deepEqual(partsOf(call).map((one) => one.tool), tools, line);
    }
  }));

// What an interpreter prints about itself is a harmless query: it is answered and never refused as a run.
test("OpencodeCli.AnInterpretersVersionQueryIsAnsweredAndNotARun", () =>
  onDefault(async (rig, serve) => {
    for (const line of ["python --version", "python -V", "python3 --version"]) {
      const call = await serve(line);
      assert.equal(call.form, "answer", `${line}: refused as a run`);
      assert.equal(partsOf(call).length, 1, line);
    }
  }));

// What writes or runs anything stays a run, whatever a lookup or a version query stands beside it.
test("OpencodeCli.WhatWritesOrRunsAnythingIsStillARunBesideALookup", () =>
  onDefault(async (rig, serve) => expectRuns(serve, ["python -c \"open('x','w')\"", "python --version > v.txt", "python -V; python other.py",
    "python -m pytest -q > out.txt", "Remove-Item a.py", "cat a.py | Remove-Item"])));

// ---- the PowerShell lookups ----------------------------------------------------------------------------------------------------------

// A line whose every command only reads is served as the lookups it holds, whatever formatting stage follows a lookup, whatever sets up that
// formatting, and whether a lookup is guarded by a path test.
test("OpencodeCli.AReadOnlyLineWithFormattingStagesOrAGuardIsServedAsItsLookups", () =>
  onDefault(async (rig, serve) => {
    const table = [
      [String.raw`Get-Content -LiteralPath src/report.py | ForEach-Object -Begin {$i=0} -Process {$i++; "{0,4}: {1}" -f $i,$_}`, [reading("src/report.py")]],
      [String.raw`$i=0; Get-Content src\report.py | ForEach-Object { $i++; "{0}: {1}" -f $i, $_ }`, [reading("src/report.py")]],
      [String.raw`Get-Content src\report.py | ForEach-Object { $_.Trim() }`, [reading("src/report.py")]],
      ["Get-Content a.py | Sort-Object", [reading("a.py")]],
      ["Get-Content a.py | Measure-Object -Line", [reading("a.py")]],
      ["Get-Content a.py | Where-Object { $_ -match 'def ' }", [reading("a.py")]],
      ["Get-ChildItem src | Sort-Object Name | Format-List", [listing("src")]],
      ["Get-ChildItem -Recurse -File | Where-Object { $_.Name -like '*.py' } | Select-Object FullName", [listing("", "**/*")]],
      ["Get-ChildItem -Force | Select-Object Name; if (Test-Path tests) { Get-ChildItem tests | Select-Object Name }", [listing(""), listing("tests")]],
      ["if (Test-Path src) { Get-ChildItem src }", [listing("src")]],
    ];
    await expectAnswered(serve, table, lookupsOf);
  }));

// Paths listed in one argument are several lookups, each judged and served on its own: the joined text is never taken for one path.
test("OpencodeCli.SeveralPathsInOneArgumentAreServedAsALookupForEach", () =>
  onDefault(async (rig, serve) => {
    const table = [
      ['Get-Content -LiteralPath "src/orders.py","src/util.py","tests/test_report.py","tests/test_orders.py" -Raw',
        [reading("src/orders.py"), reading("src/util.py"), reading("tests/test_report.py"), reading("tests/test_orders.py")]],
      ["Get-Content -Path a.py,b.py", [reading("a.py"), reading("b.py")]],
      ["Get-ChildItem -Force src,src/report,tests | Select-Object FullName,Length", [listing("src"), listing("src/report"), listing("tests")]],
      ["Get-ChildItem -LiteralPath src,tests", [listing("src"), listing("tests")]],
    ];
    await expectAnswered(serve, table, lookupsOf);
  }));

// A path test written as a statement of its own, ahead of a listing, is a lookup like the listing: the path test is the lookup of the path it
// names; the listing keeps its own.
test("OpencodeCli.APathTestAheadOfAListingIsServedAsALookupForEach", () =>
  onDefault(async (rig, serve) => {
    const line = 'Test-Path -LiteralPath "src/report.py"; Get-ChildItem -LiteralPath "src" -Name';
    const call = await serve(line);
    assert.equal(call.form, "answer", `${line}: refused as a run`);
    const seen = lookupsOf(call);
    assert.equal(seen.length, 2, line);
    assert.equal(seen[0].args.path, "src/report.py", "the path test names the file it tests");
    assert.equal(seen[1].tool, "list_files");
    assert.deepEqual(seen[1].args, listing("src").args);
    assert.equal((await serve("Test-Path src/report.py")).form, "answer", "a path test alone is refused as a run");
  }));

// The git read commands that follow a listing in one line are read as the run's history, in the order written.
test("OpencodeCli.AListingFollowedByGitReadsIsServedAsALookupForEach", () =>
  onDefault(async (rig, serve) => {
    const line = "Get-ChildItem -Force; git status --short; git log --oneline -5";
    const call = await serve(line);
    assert.equal(call.form, "answer", `${line}: refused as a run`);
    assert.deepEqual(lookupsOf(call).map((one) => one.tool), ["list_files", "history", "history"], line);
  }));

// Whatever writes, runs code or reaches outside stays a run, whole, however many lookups or formatting stages stand beside it.
test("OpencodeCli.AWritingOrRunningLineIsStillARunBesideLookupsAndFormatters", () =>
  onDefault(async (rig, serve) => expectRuns(serve, ["Set-Content a.py 'x'", "Remove-Item a.py", "Get-Content a.py > out.txt", "Get-Content a.py | Out-File b.py",
    "Get-Content a.py,b.py | Set-Content c.py", 'python -c "print(1)"', "Get-Content a.py | ForEach-Object { Set-Content b.py $_ }",
    "Get-ChildItem src | ForEach-Object { Remove-Item $_.FullName }", "Get-Content a.py | Where-Object { Remove-Item b.py }",
    "if (Test-Path a.py) { Remove-Item a.py }", "$i=0; Remove-Item a.py", "Get-ChildItem; git commit -m x",
    "Get-ChildItem -Force; git status --short; git push"])));

// A search of the text a lookup printed is a lookup of that file: the line-numbering stage and the Select-String after it are formatting and
// filtering.
test("OpencodeCli.ASelectStringAfterAReadIsServedAsALookupOfThatFile", () =>
  onDefault(async (rig, serve) => {
    for (const line of [
      String.raw`$i=0; Get-Content src/report.py | ForEach-Object { $i++; "{0}: {1}" -f $i, $_ } | Select-String -Pattern 'format_report_date|def build_report'`,
      "Get-Content src/report.py | Select-String -Pattern 'def ' -SimpleMatch", "Get-Content src/report.py | Select-String 'def ' -CaseSensitive"]) {
      const call = await serve(line);
      assert.equal(call.form, "answer", `${line}: refused as a run`);
      const seen = lookupsOf(call);
      assert.equal(seen.length, 1, line);
      assert.ok(seen[0].tool === "search" || seen[0].tool === "read_file", `${line}: served as ${seen[0].tool}`);
      assert.equal(seen[0].args.path, "src/report.py", line);
    }
  }));

// Select-String with its own path is a search of that path, with the pattern as the text searched for.
test("OpencodeCli.ASelectStringWithAPathIsServedAsASearch", () =>
  onDefault(async (rig, serve) => {
    const line = "Select-String -Path src/report.py -Pattern 'def '";
    const call = await serve(line);
    assert.equal(call.form, "answer", `${line}: refused as a run`);
    const seen = lookupsOf(call);
    assert.equal(seen.length, 1, line);
    assert.equal(seen[0].tool, "search");
    assert.equal(seen[0].args.text, "def ");
    assert.equal(seen[0].args.path, "src/report.py");
  }));

// The plain listings models type are served as a listing of the project: the POSIX spelling of a recursive listing (`ls -R`) where the shell's
// `ls` is Get-ChildItem's alias, and a recursive listing whose Where-Object tail only filters the listed paths.
test("OpencodeCli.ARecursiveListingWithAPathFilterIsServedAsAListing", () =>
  onDefault(async (rig, serve) => {
    for (const line of ["ls -R", String.raw`Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch 'node_modules|\.git' } | Select-Object -ExpandProperty FullName`,
      "Get-ChildItem -Recurse -File | Where-Object { $_.FullName -match 'src' } | Select-Object FullName",
      "Get-ChildItem -Recurse | Where-Object { $_.Name -like '*.md' }"]) {
      const call = await serve(line);
      assert.equal(call.form, "answer", `${line}: refused as a run`);
      const seen = lookupsOf(call);
      assert.equal(seen.length, 1, line);
      assert.equal(seen[0].tool, "list_files", line);
      assert.equal(seen[0].args.path, "", line);
      assert.equal(seen[0].args.pattern, "**/*", line);
    }
  }));

// A ForEach-Object tail whose script block only formats properties of each match is formatting: the Select-String before it is served as the
// search it is.
test("OpencodeCli.ASelectStringWithAFormattingForEachTailIsServedAsASearch", () =>
  onDefault(async (rig, serve) => {
    const line = String.raw`Select-String -Path "docs\plan\a_ember_oak_static_site_plan.md" -Pattern "nav text|eo-ink|text-decoration|underline" | ForEach-Object { "$($_.LineNumber): $($_.Line.Trim())" }`;
    const call = await serve(line);
    assert.equal(call.form, "answer", `${line}: refused as a run`);
    const seen = lookupsOf(call);
    assert.equal(seen.length, 1, line);
    assert.equal(seen[0].tool, "search");
    assert.equal(seen[0].args.text, "nav text|eo-ink|text-decoration|underline");
    assert.equal(seen[0].args.path, "docs/plan/a_ember_oak_static_site_plan.md");
  }));

// A script block that calls a command or writes is no formatter, so the line stays a run whole.
test("OpencodeCli.AForEachOrWhereBlockThatCallsACommandIsStillARun", () =>
  onDefault(async (rig, serve) => expectRuns(serve, ["Get-ChildItem | ForEach-Object { Remove-Item $_ }",
    "Get-ChildItem -Recurse -File | Where-Object { Set-Content x y }", "ls -R | ForEach-Object { Remove-Item $_.FullName }"])));

// A Select-String stage that feeds a write stays a run, whole.
test("OpencodeCli.ASelectStringThatFeedsAWriteIsStillARun", () =>
  onDefault(async (rig, serve) => expectRuns(serve, ["Get-Content a.py | Select-String x | Set-Content y", "Select-String -Path a.py -Pattern x | Out-File y.txt"])));
