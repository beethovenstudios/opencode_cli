// How the tools of Beethoven are named for this CLI and read from its gate: the names its routes carry, the tool each entry of the facts
// serves, and the tool of Beethoven's server formed from the server's name alone.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";

import { facts as pluginFacts } from "./cli_server.mjs";
import { gateInput, gateInputs, playOpen, recordedReplay, withPlugin } from "./rig.mjs";

/** The name the CLI gives the tool @p tool of Beethoven's server, from the route's pattern. */
const servedName = (route, tool) => route.served_tool.name.replace("{tool}", tool);

// A refusal of a tool the agent does not offer lists the agent's own tools as OpenCode's session writes a tool of Beethoven's server:
// bvn_<tool>. The route is what tells the host so: the pattern of the name and the server's name.
test("VendorTool.ARefusedOpenWaveNamesTheVendorsToolOnOpenCode", () =>
  withPlugin({}, async (rig) => {
    const routes = await rig.routes();
    assert.ok(routes.length > 0, "the vendor brought no route");
    for (const route of routes) {
      assert.equal(servedName(route, "open_wave"), "bvn_open_wave");
      assert.equal(route.served_tool.server, "bvn");
    }
  }));

// A tool of Beethoven's that one of OpenCode's own tools serves is named by that tool, and a tool two of its tools serve (web) by neither:
// the names come from the facts' `tool` members, which the library's routes read.
test("VendorTool.ANativeToolIsNamedByItsToolOnOpenCode", () =>
  withPlugin({}, async (rig) => {
    const routes = await rig.routes();
    assert.ok(routes.length > 0);
    const expected = { read_file: "read", create_file: "write", replace_text: "edit", run: "bash", search: "grep", list_files: "glob" };
    for (const route of routes) {
      for (const [tool, vendorName] of Object.entries(expected)) assert.equal(route.tool_names[tool], vendorName, tool);
      assert.ok(!("web" in route.tool_names), "web is served by two tools, so neither names it");
      assert.ok(!("open_wave" in route.tool_names), "a tool only the server serves is named by the server's pattern");
      assert.equal(servedName(route, "open_wave"), "bvn_open_wave");
    }
  }));

// Each tool the gate's hook reads as one of Beethoven's tools reads it as the tool its own entry in the facts says.
test("VendorTool.EveryHandlersToolIsItsEntrysToolOnOpenCode", () =>
  withPlugin({}, async (rig) => {
    const { token } = await rig.engine.agent("tool-agent");
    rig.post("reply with the word ready", { agentToken: token });
    const process = await rig.server(0);
    await playOpen(recordedReplay("server.ndjson"), process);
    const inputs = gateInputs();
    assert.ok(inputs.length > 0);
    const tools = pluginFacts().tools;
    for (const vendorTool of ["read", "edit", "write", "bash", "glob", "grep", "webfetch"]) {
      assert.ok(vendorTool in tools, vendorTool);
      const tool = tools[vendorTool].tool;
      assert.ok(typeof tool === "string" && tool !== "", `${vendorTool}: the entry says no tool`);
      const seen = await rig.throughTheHandler(gateInput(inputs, "before", vendorTool));
      assert.ok(seen.served, `${vendorTool}: the tool's hook input reached no served call`);
      assert.equal(seen.served.served_tool, tool, `${vendorTool}: the hook reads the tool as another tool than its entry says`);
    }
  }));

// A tool of Beethoven's server is formed from the server's name alone: the gate reads <server>_<tool> as a call of that server whether or
// not the tools table lists it.
test("VendorTool.ALanesToolIsFormedWithNoHandEntryOnOpenCode", () =>
  withPlugin({ edit: (facts) => { for (const name of Object.keys(facts.tools)) if (name.startsWith("bvn_")) delete facts.tools[name]; } }, async (rig) => {
    const { token } = await rig.engine.agent("lane-agent");
    rig.post("reply with the word ready", { agentToken: token, served_tools: ["open_wave", "done"] });
    const process = await rig.server(0);
    await playOpen(recordedReplay("server.ndjson"), process);
    const input = structuredClone(gateInput(gateInputs(), "before", "read"));
    input.tool = "bvn_open_wave";
    input.args = {};
    const seen = await rig.throughTheHandler(input);
    assert.ok(seen.served, `the call reached no served call: ${JSON.stringify(seen.answer)}`);
    assert.equal(seen.served.form, "mcp");
    assert.equal(seen.served.mcp_server, "bvn");
    assert.equal(seen.served.served_tool, "open_wave");
  }));
