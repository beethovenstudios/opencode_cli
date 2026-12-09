// The models the CLI's own listing offers: every model it printed is kept, marked usable by the plugin's filter, with its prices and modality.
// SPDX-License-Identifier: Apache-2.0

import { test } from "node:test";
import assert from "node:assert/strict";

import { facts as pluginFacts } from "./cli_server.mjs";
import { runVendor, withPlugin } from "./rig.mjs";

/** One model of `opencode models --verbose`: its id line, then its object indented below it. */
const printed = (model) => `${model.providerID}/${model.id}\n${JSON.stringify(model, null, 2)}\n`;

const FREE = { id: "big-pickle", providerID: "opencode", name: "Big Pickle", status: "active", cost: { input: 0, output: 0 },
               limit: { context: 200000, output: 8192 }, capabilities: { toolcall: true }, modalities: { input: ["text", "image"], output: ["text"] } };
const PAID = { id: "grand-1", providerID: "opencode", name: "Grand 1", status: "active", cost: { input: 3, output: 15 },
               limit: { context: 100000, output: 4096 }, capabilities: { toolcall: true }, modalities: { input: ["text"], output: ["text"] } };
const OTHER = { id: "elsewhere-2", providerID: "openrouter", name: "Elsewhere 2", status: "active", cost: { input: 0, output: 0 },
                limit: { context: 8000, output: 1000 }, capabilities: { toolcall: true }, modalities: { input: ["text"], output: ["text"] } };
const RETIRED = { id: "old-free", providerID: "opencode", name: "Old", status: "deprecated", cost: { input: 0, output: 0 },
                  limit: { context: 8000, output: 1000 }, capabilities: { toolcall: true }, modalities: { input: ["text"], output: ["text"] } };
const NO_TOOLS = { id: "mute-free", providerID: "opencode", name: "Mute", status: "active", cost: { input: 0, output: 0 },
                   limit: { context: 8000, output: 1000 }, capabilities: { toolcall: false }, modalities: { input: ["text"], output: ["text"] } };

const readListing = (engine, stdout, exit = 0) =>
  runVendor(engine, `globalThis.bvnCase = JSON.stringify(v.cliModels({ stdout: ${JSON.stringify(stdout)}, exit_code: ${exit} }));`);

// The listing is the CLI's whole list: the free tool models are usable and carry the shared name and the context as before, and every other model it
// printed (a paid one, another provider's, one no longer active, one that cannot call tools) is kept with usable false.
test("OpencodeListing.CliModelsKeepsEveryPrintedModelAndMarksTheUsableOnes", () =>
  withPlugin({}, async ({ engine }) => {
    const { models } = await readListing(engine, [FREE, PAID, OTHER, RETIRED, NO_TOOLS].map(printed).join(""));
    assert.deepEqual(models.map((one) => one.id), ["opencode/big-pickle", "opencode/grand-1", "openrouter/elsewhere-2", "opencode/old-free", "opencode/mute-free"]);
    const byId = (id) => models.find((one) => one.id === id);
    assert.equal(byId("opencode/big-pickle").usable, true);
    assert.equal(byId("opencode/big-pickle").name, "big-pickle");
    assert.equal(byId("opencode/big-pickle").context, 200000);
    for (const id of ["opencode/grand-1", "openrouter/elsewhere-2", "opencode/old-free", "opencode/mute-free"]) {
      assert.equal(byId(id).usable, false, `${id} is marked usable`);
    }
    assert.deepEqual(await readListing(engine, printed(FREE), 1).then((one) => one.models), [], "a failed command listed models");
  }));

// A model's prices are the listing's cost figures (USD per million tokens, a free model's zero kept as zero) and its modality the listing's own words
// for what goes in and what comes out.
test("OpencodeListing.CliModelsKeepsThePricesAndModalities", () =>
  withPlugin({}, async ({ engine }) => {
    const { models } = await readListing(engine, [FREE, PAID].map(printed).join(""));
    const free = models.find((one) => one.id === "opencode/big-pickle");
    assert.equal(free.price, 0, "a free model's output price is zero, not absent");
    assert.equal(free.price_in, 0);
    assert.deepEqual(free.tasks, ["text+image->text"]);
    const paid = models.find((one) => one.id === "opencode/grand-1");
    assert.equal(paid.price, 15);
    assert.equal(paid.price_in, 3);
    assert.deepEqual(paid.tasks, ["text->text"]);
  }));

// The plugin declares what its listing's models do, and that the list is the vendor's whole catalogue with its source sentence.
test("OpencodeListing.ItsFactsDeclareTheListingsTasksAndThatItIsComplete", () =>
  withPlugin({}, async () => {
    const facts = pluginFacts();
    assert.deepEqual(facts.listing_tasks, ["text-generation"]);
    assert.equal(facts.listing_complete, true);
    assert.equal(typeof facts.sources?.listing_complete, "string", "no source sentence for listing_complete");
  }));
