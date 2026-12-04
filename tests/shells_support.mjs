// What the plugin reads a shell call of the CLI as, on each shell it runs: PowerShell where the plugin's host is told Windows, a POSIX shell
// where it is told Linux. A lookup the model typed through the CLI's shell tool means a tool Beethoven serves; the serve exit is handed the
// generic call (its form, its tool, its parts), and the case judges that call. The lookups themselves are cli_host's data
// (shell_lookups.json); the plugin only names its shell tool.
// SPDX-License-Identifier: Apache-2.0
// The helpers more than one file of the plugin's cli cases use.

import { test } from "node:test";
import assert from "node:assert/strict";
import { libraryFile, facts as pluginFacts } from "./cli_server.mjs";
import { gateInput, gateInputs, playOpen, pluginText, recordedReplay, withPlugin } from "./rig.mjs";

/** The two hosts the plugin is told it runs on, and the shell each runs the CLI's shell tool in. */
export const HOSTS = ["windows", "linux"];
/** One case for each host: the same body, the plugin told that host. */
export const eachHost = (name, body) => {
  for (const host of HOSTS) test(`Shells/OpencodeCliShells.${name}/${host}`, () => body(host));
};

/** The recorded bash input with its command set to @p line (and its starting folder to @p folder when given). */
export function bashInput(line, folder) {
  const input = structuredClone(gateInput(gateInputs(), "before", "bash", 0));
  assert.ok(input && input.args, "the recording holds no bash input");
  input.args.command = line;
  if (folder !== undefined) input.args.workdir = folder;
  return input;
}

/** A plain call of the agent "gate-agent" started and its session opened, so a gate input that names the session reaches the serve exit. */
export async function openGate(rig) {
  const { token } = await rig.engine.agent("gate-agent");
  rig.post("reply with the word ready", { agentToken: token });
  const process = await rig.server(0);
  await playOpen(recordedReplay("server.ndjson"), process);
  return process;
}

/** Runs @p body with a plugin told @p host, a gate turn open: `serve(line, folder)` answers the generic call the serve exit was handed,
 *  `serveFull` the call and the gate's printed answer. */
export async function onGate(host, body) {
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
export function partsOf(call) {
  if (call.form !== "answer") return [];
  const parts = (call.parts ?? []).map((one) => ({ tool: one.tool, args: one.args }));
  if (parts.length === 0 && call.served_tool) parts.push({ tool: call.served_tool, args: call.args });
  return parts;
}

export const part = (tool, args) => ({ tool, args });
export const reading = (path) => part("read_file", { path });
export const listing = (path, pattern = "*") => part("list_files", { path, pattern });
export const echo = (text) => part("", { text });
export const history = (against, path = "") => part("history", { path, against });

/** Asserts that every line of @p table, [line, parts], is answered as the parts it names. @p of reads a call into its parts. */
export async function expectAnswered(serve, table, of = partsOf) {
  for (const [line, parts] of table) {
    const call = await serve(line);
    assert.equal(call.form, "answer", `${line}: refused as a run`);
    assert.deepEqual(of(call), parts, line);
  }
}

/** Asserts that every line of @p lines stays a run, whole: no part of it was read as a lookup. */
export async function expectRuns(serve, lines) {
  for (const line of lines) {
    const call = await serve(line);
    assert.equal(call.form, "command", line);
    assert.equal(call.served_tool, "run", line);
    assert.deepEqual(call.parts ?? [], [], `${line}: a part of it was read as a lookup`);
  }
}

export const onWindows = (host) => host === "windows";
export const joint = (host) => (onWindows(host) ? "; " : " && ");
export const chainRead = (host, path) => (onWindows(host) ? "Get-Content " : "cat ") + path;

/** A lookup command line of the shell of @p host, by the tool it means. */
export function lookupLine(host, tool) {
  const lines = onWindows(host)
    ? { list_files: "Get-ChildItem -Force | Select-Object Name,Length", read_file: "Get-Content linked_list.py" }
    : { list_files: "ls -la", read_file: "cat linked_list.py" };
  return { history: "git diff HEAD -- linked_list.py", search: "rg -n \"needle\" src", ...lines }[tool];
}

