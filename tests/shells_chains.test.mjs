// The cases that hold on either shell and the PowerShell lookups (split from shells.test.mjs along its section comments; the suite notes follow).
// What the plugin reads a shell call of the CLI as, on each shell it runs: PowerShell where the plugin's host is told Windows, a POSIX shell
// where it is told Linux. A lookup the model typed through the CLI's shell tool means a tool Beethoven serves; the serve exit is handed the
// generic call (its form, its tool, its parts), and the case judges that call. The lookups themselves are cli_host's data
// (shell_lookups.json); the plugin only names its shell tool.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { libraryFile, facts as pluginFacts } from "./cli_server.mjs";
import { gateInput, gateInputs, playOpen, pluginText, recordedReplay, withPlugin } from "./rig.mjs";
import { eachHost, bashInput, onGate, partsOf, part, reading, listing, echo, history, expectAnswered, expectRuns, onWindows, joint, chainRead, lookupLine } from "./shells_support.mjs";

/** The parts of a call that name a tool (a part that only echoes or answers nothing is left out). */
const lookupsOf = (call) => partsOf(call).filter((one) => one.tool !== "");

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
