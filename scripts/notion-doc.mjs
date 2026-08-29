// Produces LAST_LEG_NOTION.md: a self-contained variant of LAST_LEG.md for pasting
// or importing into Notion.
//
// Two things break on import and are fixed here:
//   1. Notion does not resolve in-page `#anchor` links, so cross-references become
//      plain bold section names.
//   2. Repo-relative links (reports, contracts) point nowhere once the doc leaves
//      the repo, so they become inline code, and the reports they referenced are
//      appended in full as an appendix.
//
// Mermaid fences are left alone: Notion renders mermaid code blocks natively.
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const src = await readFile(resolve("LAST_LEG.md"), "utf8");
let out = src;

// 1. In-page anchors -> a readable reference to the real heading. Several link
//    texts ("tier B", "for Ethereum") only make sense while they are clickable, so
//    resolve each anchor to the section it actually points at.
const slug = (h) => h.toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");
const headings = Object.fromEntries(
  [...src.matchAll(/^#{1,6} (.+)$/gm)].map((m) => [slug(m[1]), m[1]]));

let anchors = 0;
out = out.replace(/\[([^\]]+)\]\(#([a-z0-9-]+)\)/g, (match, text, anchor, offset) => {
  anchors++;
  const clean = text.replace(/^`|`$/g, "");
  const title = headings[anchor];
  if (!title) return `**${clean}**`;
  // When the link text is the heading, or a prefix of it, the heading alone reads best.
  if (title.toLowerCase().startsWith(clean.toLowerCase())) return `**${title}**`;
  // Don't append the heading if the sentence around it already names it.
  const lineStart = out.lastIndexOf("\n", offset) + 1;
  let lineEnd = out.indexOf("\n", offset + match.length);
  if (lineEnd < 0) lineEnd = out.length;
  const context = out.slice(lineStart, lineEnd).replace(match, "");
  if (context.toLowerCase().includes(title.toLowerCase())) return `**${clean}**`;
  return `${clean} (**${title}**)`;
});

// 2. Repo-relative links -> inline code paths.
let files = 0;
out = out.replace(/\[`?([^\]]+?)`?\]\((?!https?:|#)([^)]+)\)/g, (_, text, path) => {
  files++;
  return `\`${path}\``;
});

// 3. Strip references that only make sense inside the repository. A reader in Notion
//    has no checkout, so build commands and file paths are noise; the reports they
//    point at are reproduced in the appendix instead.
const derepo = [
  [/Reports: `reports\/ETH_GAS_REPORT\.md`,\n`reports\/TRON_GAS_REPORT\.md` and\n`reports\/COST_REPORT\.md`\. Costs in money are summarised under\n\*\*What it costs\*\*\./,
   "The full measurement reports for both chains, and the cost breakdown behind every\ndollar figure quoted here, are reproduced in the appendix at the end of this document."],
  [/ Full output: `reports\/TRON_GAS_REPORT\.md`\./, " The full report is in the appendix."],
  [/ Full output: `reports\/ETH_GAS_REPORT\.md`\./, " The full report is in the appendix."],
  [/ \(`tron\/contracts\/Probe\.sol`\)/, ""],
  [/Foundry compiles for the TVM from `tron\/` with its own profile pinned to/,
   "Foundry compiles for the TVM under a separate profile pinned to"],
  // Line wrapping changes with edits, so match across whitespace rather than exact breaks.
  [/\s*Regenerate with `npm run costs`;\s*(?:the )?full breakdown (?:is )?in\s*`reports\/COST_REPORT\.md`\./,
   " The full breakdown is in the appendix."],
  [/ Regenerate with `npm run costs`\./, ""],
  [/Produced by `npm run verify:eth` against the live deployment\./,
   "Produced by the guarantee verification run against the live deployment."],
  [/`npm run verify:eth` exercises the three properties the merge exists to buy, against the live\ndeployment; the results are reproduced in\n`reports\/ETH_GAS_REPORT\.md`\./,
   "A dedicated verification run exercises the three properties the merge exists to buy,\nagainst the live deployment; its results are in the appendix."],
  [/^\*Generated file: `reports\/[A-Z_]+\.md`\.\*\n\n/gm, ""],
];
const stripRepoRefs = (text) => derepo.reduce((acc, [p, r]) => acc.replace(p, r), text);
out = stripRepoRefs(out);

// 4. Appendix: the rendered reports, inlined so the document stands alone.
const inline = async (file, title) => {
  const body = (await readFile(resolve("reports", file), "utf8"))
    .replace(/^# .*\n/, "")                                  // drop its own title
    .replace(/^(#{1,5}) /gm, (_, h) => "#".repeat(h.length + 2) + " ")  // demote
    .replace(/\[`?([^\]]+?)`?\]\((?!https?:)([^)]+)\)/g, "`$2`")        // local links
    .trim();
  return `## ${title}\n\n${body}\n`;
};

const appendix = [
  "\n\n---\n\n# Appendix: full measurement data\n",
  "Reproduced verbatim from the generated reports so this document needs nothing outside",
  "itself. Explorer links are live.\n",
  await inline("ETH_GAS_REPORT.md", "Ethereum — Platåberget Glamsterdam gas report"),
  await inline("TRON_GAS_REPORT.md", "TRON — Nile energy report"),
  await inline("COST_REPORT.md", "Cost report"),
].join("\n");

// A source line break leaves this reference straddling three lines once unlinked.
out = out.replace(
  /Renting Energy rather than burning it — see\n\*\*Acquiring Energy is the dominant cost decision\*\* —\ncloses most of the remaining gap\./,
  "Renting Energy rather than burning it — see **Acquiring Energy is the dominant cost\ndecision** above — closes most of the remaining gap.");

// Keep Sources as the closing section; the appendix goes before it.
const sourcesMatch = /\n(?:---\n\n)?## Sources/.exec(out);
if (!sourcesMatch) throw new Error("Sources section not found");
const sourcesAt = sourcesMatch.index;
out = out.slice(0, sourcesAt).trimEnd() + appendix + "\n" + out.slice(sourcesAt);
out = stripRepoRefs(out);

// 5. Header note so a Notion reader knows what they are looking at.
out = out.replace(
  /^# Adaptor-signature delivery through a prefunded USDT vault\n/,
  "# Adaptor-signature delivery through a prefunded USDT vault\n\n" +
  "*Self-contained edition, generated from the specification kept alongside the " +
  "implementation — edit it there rather than this copy. All measurement data is " +
  "reproduced in the appendix.*\n");

await writeFile(resolve("LAST_LEG_NOTION.md"), out);
console.log(`wrote LAST_LEG_NOTION.md — ${anchors} anchors flattened, ${files} repo links inlined`);

const remaining = [...out.matchAll(/\]\((?!https?:)([^)]+)\)/g)].map((m) => m[1]);
console.log(remaining.length ? `WARNING unresolved links: ${remaining.join(", ")}` : "no unresolved links remain");

const repoRefs = [...out.matchAll(/^.*(npm run|reports\/|scripts\/|tron\/contracts|package\.json|\.mjs).*$/gm)].map((m) => m[0].trim());
console.log(repoRefs.length
  ? `WARNING ${repoRefs.length} repo reference(s) survived:\n  ${repoRefs.join("\n  ")}`
  : "no repo-only references remain");
