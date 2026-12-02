// The version line and the update command of this vendor: what its recording and its facts say, and what its manifest grants.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";

import { facts as pluginFacts, manifest } from "./cli_server.mjs";
import { readCapture } from "./acp_replay.mjs";
import { runVendor, withPlugin } from "./rig.mjs";

/** This vendor's program as its plugin describes it. */
const VENDOR = { version_line: "1.19.6", version: "1.19.6", command: "opencode upgrade", update_args: ["upgrade"], installer: true };

/** The recording's lines before its output, as name to value. */
function recordedFields(text) {
  const fields = {};
  for (const line of text.split(/\r?\n/)) {
    if (line === "--- output") break;
    const colon = line.indexOf(": ");
    if (colon >= 0 && !(line.slice(0, colon) in fields)) fields[line.slice(0, colon)] = line.slice(colon + 2);
  }
  return fields;
}

const sourceSentence = (facts, name) => (typeof facts.sources?.[name] === "string" ? facts.sources[name] : "");

// The recorded version line reads, by the plugin's own version reader, to the version the plugin keeps as recorded.
test("OpencodeUpdate.TheRecordedVersionLineReadsToItsVersion", () =>
  withPlugin({}, async ({ engine }) => {
    const line = readCapture("opencode_cli", "version.txt");
    assert.notEqual(line.trim(), "", "opencode_cli has no recorded version line");
    const read = await runVendor(engine, `globalThis.bvnCase = JSON.stringify(v.cliVersion({ stdout: ${JSON.stringify(line)} }));`);
    assert.equal(read.version, VENDOR.version);
  }));

// The facts name the version command and the recorded version, each with its source sentence.
test("OpencodeUpdate.TheFactsNameTheVersionCommandAndTheRecordedVersion", () => {
  const facts = pluginFacts();
  assert.deepEqual(facts.version_args, ["--version"]);
  assert.equal(facts.recorded_version, VENDOR.version);
  assert.notEqual(sourceSentence(facts, "version_args"), "", "no source for version_args");
  assert.notEqual(sourceSentence(facts, "recorded_version"), "", "no source for recorded_version");
});

// The update command is exactly the vendor's entry, carries no major-version switch, channel or version, and has its source sentence.
test("OpencodeUpdate.TheUpdateCommandIsExactlyTheVendorsEntry", () => {
  const facts = pluginFacts();
  assert.deepEqual(facts.update_args, VENDOR.update_args);
  for (const argument of facts.update_args) {
    assert.notEqual(argument, "--major");
    assert.notEqual(argument, "--version");
    assert.ok(!argument.includes("channel"), argument);
  }
  assert.notEqual(sourceSentence(facts, "update_args"), "", "no source for update_args");
});

// An automatic update is on exactly where a recording allows it.
test("OpencodeUpdate.AnAutomaticUpdateIsOnExactlyWhereARecordingAllowsIt", () => {
  assert.equal(pluginFacts().update_auto === true, readCapture("opencode_cli", "update_current.txt") !== "");
});

// The manifest grants the dialog capability, and the installer where the vendor needs it.
test("OpencodeUpdate.TheManifestGrantsTheDialogAndWhereNeededTheInstaller", () => {
  const capabilities = manifest().capabilities;
  assert.ok("dialog" in capabilities, "not granted the dialog capability");
  assert.equal("installer" in capabilities, VENDOR.installer);
});

// The recording of the update command on a current program shows what an automatic update needs: it ended with code 0, asked nothing, asked for
// no raised rights, left the program as it was, and printed the recorded version.
test("OpencodeUpdate.TheRecordedUpdateOnACurrentProgramAsksNothingAndChangesNothing", () => {
  const fields = recordedFields(readCapture("opencode_cli", "update_current.txt"));
  assert.notEqual(fields.recorded ?? "", "");
  assert.notEqual(fields.how ?? "", "");
  assert.equal(fields.command, VENDOR.command);
  assert.equal(fields.exit_code, "0");
  assert.equal(fields.asked_anything, "no");
  assert.equal(fields.raised_rights, "no");
  assert.equal(fields.program_time_changed, "False");
  assert.equal(fields.version, VENDOR.version_line);
});

// A vendor with no check of its own names none.
test("OpencodeUpdate.TheVendorNamesNoCheckOfItsOwn", () => {
  assert.ok(!("update_check_args" in pluginFacts()));
});
