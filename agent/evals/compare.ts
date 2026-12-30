// Runs the same cases against the Mastra and LangChain versions and writes one table.
//   npm run eval:compare -- --trials 3 --model anthropic/claude-haiku-5-5
// Extra options are passed through to evals/run.ts.
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { median, type CaseResult } from "./run.js";

type Run = { framework: string; model: string; trials: number; results: CaseResult[] };

export function compareTable(runs: Run[]): string {
  const row = (label: string, value: (r: Run) => string) => `| ${label} | ${runs.map(value).join(" | ")} |`;
  const passed = (rs: CaseResult[]) => `${rs.filter((r) => r.pass).length}/${rs.length}`;
  const categories = [...new Set(runs.flatMap((r) => r.results.map((x) => x.category)))];
  const ids = [...new Set(runs.flatMap((r) => r.results.map((x) => x.id)))];
  const forCase = (r: Run, id: string) => r.results.filter((x) => x.id === id);
  const different = ids.filter((id) => new Set(runs.map((r) => passed(forCase(r, id)))).size > 1);
  return [
    `# Mastra vs. LangChain`,
    ``,
    `Same core prompt, tools, approval policy, cases and scoring. Each version adds its own memory instructions. **Model:** ${runs[0].model} · **Trials:** ${runs[0].trials} · **Date:** ${new Date().toLocaleDateString()}`,
    ``,
    `| | ${runs.map((r) => r.framework).join(" | ")} |`,
    `|---|${runs.map(() => "---|").join("")}`,
    row("Runs passed", (r) => `**${passed(r.results)}**`),
    ...categories.map((c) => row(c, (r) => passed(r.results.filter((x) => x.category === c)))),
    row("Median time per case", (r) => `${(median(r.results.map((x) => x.ms)) / 1000).toFixed(1)}s`),
    row("Tokens per case (avg)", (r) => Math.round(r.results.reduce((n, x) => n + x.tokens, 0) / r.results.length).toLocaleString()),
    row("Errors", (r) => String(r.results.filter((x) => x.error).length)),
    ``,
    `## Cases that came out differently`,
    ``,
    ...(different.length ? different.map((id) => `- **${id}**: ${runs.map((r) => `${r.framework} ${passed(forCase(r, id))}`).join(", ")}`) : ["None."]),
    ``,
    `A gap of a run or two can be chance. Repeat with more trials before drawing a conclusion.`,
    ``,
  ].join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const here = dirname(fileURLToPath(import.meta.url));
  const out = join(here, "results");
  mkdirSync(out, { recursive: true });
  const runs: Run[] = [];
  for (const framework of ["mastra", "langchain"]) {
    const before = new Set(readdirSync(out));
    // Separate processes, so each version starts with its own clean database and calendar.
    spawnSync(process.execPath, ["--import", "tsx", join(here, "run.ts"), "--framework", framework, ...process.argv.slice(2)], { stdio: "inherit" });
    const file = readdirSync(out).find((f) => !before.has(f) && f.endsWith(`-${framework}.json`));
    if (!file) {
      console.error(`\nThe ${framework} run didn't finish, so there's nothing to compare.`);
      process.exit(1);
    }
    runs.push(JSON.parse(readFileSync(join(out, file), "utf8")));
  }
  const table = compareTable(runs);
  writeFileSync(join(out, "compare.md"), table);
  console.log(`\n${table}\nSaved to evals/results/compare.md`);
}
