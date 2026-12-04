// What the plugin reads a shell call as, on each shell it runs (split from shells.test.mjs along its section comments; the suite notes follow).
// What the plugin reads a shell call of the CLI as, on each shell it runs: PowerShell where the plugin's host is told Windows, a POSIX shell
// where it is told Linux. A lookup the model typed through the CLI's shell tool means a tool Beethoven serves; the serve exit is handed the
// generic call (its form, its tool, its parts), and the case judges that call. The lookups themselves are cli_host's data
// (shell_lookups.json); the plugin only names its shell tool.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { libraryFile, facts as pluginFacts } from "./cli_server.mjs";
import { gateInput, gateInputs, playOpen, pluginText, recordedReplay, withPlugin } from "./rig.mjs";
import { eachHost, onGate, part, reading, listing, echo, history, expectAnswered, expectRuns, onWindows, joint, chainRead, lookupLine } from "./shells_support.mjs";

const SHELL_OF = { windows: "powershell", linux: "posix_sh" };

const chainListing = (host) => (onWindows(host) ? "Get-ChildItem -Force" : "ls -la");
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

    // The mapping is data, beside the shared library's other data: its lookups list, for each shell, the lookups that mean a tool, and the
    // plugin's own declaration names its shell tool and the argument for the command and the starting folder; no code names a shell command.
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

    // How a command is split into parts is data, beside the lookups: the words that join parts and the words that change the folder are listed
    // for each shell, and no code names any of them.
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

    // Every shell's lookups are read by the one reader on every host, not only the shell this host's start picks: the reader is the library's
    // and the host only chooses which shell's data it is handed. A pattern a shell's data leaves out is none, never one that matches every line.
    rig.engine.onExit("module_op", (frame) => (frame.op === "asset.read" ? { ok: true, result: { text: JSON.stringify(lookups) }, error_token: "" }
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

