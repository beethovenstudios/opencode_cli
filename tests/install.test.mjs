// The install command this vendor offers, per platform: the plugin's own translator gives it, from the recorded native installer.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";

import { runVendor, withPlugin } from "./rig.mjs";

// OpenCode offers its own install on Windows: the native build's installer script (opencode.ai/install.ps1), run by the system PowerShell
// with no profile and its execution policy bypassed. Never the npm build.
test("OpencodeInstall.ItsInstallCommandOnWindowsIsTheNativeInstallerRunByPowerShell", () =>
  withPlugin({}, async ({ engine }) => {
    const said = await runVendor(engine, "globalThis.bvnCase = JSON.stringify(v.installArgv({ platform: \"windows\" }));");
    assert.deepEqual(said.argv, ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
      "-Command", "irm https://opencode.ai/install.ps1 | iex"]);
  }));

// No install command for any other platform is on record, so the plugin gives none there: a command is never written from memory.
test("OpencodeInstall.ItGivesNoInstallCommandOnAPlatformWhoseCommandIsNotOnRecord", () =>
  withPlugin({}, async ({ engine }) => {
    const said = await runVendor(engine, "globalThis.bvnCase = JSON.stringify(v.installArgv({ platform: \"posix\" }));");
    assert.deepEqual(said.argv, []);
  }));
