/** Stryker plugin: writes each result as it arrives, so a stopped run still reports what it did. */
import fs from "node:fs";
import { declareClassPlugin, PluginKind } from "@stryker-mutator/api/plugin";

class JsonlReporter {
  write(row) {
    fs.appendFileSync(process.env.MUTATION_OUT, `${JSON.stringify(row)}\n`);
  }
  onMutationTestingPlanReady(event) {
    this.write({ type: "plan", total: event.mutantPlans.length });
  }
  onMutantTested(r) {
    this.write({ type: "mutant", status: r.status, file: r.fileName, mutator: r.mutatorName, replacement: r.replacement, location: r.location });
  }
}

export const strykerPlugins = [declareClassPlugin(PluginKind.Reporter, "jsonl", JsonlReporter)];
