import type { Deck, Slide } from "@carpenter/dialect";

export interface EvalCase {
  id: string;
  version: 1;
  title: string;
  prompt: string;
  slideCount: number;
  rubric: string[];
}

export const EVAL_CASES: EvalCase[] = [
  {
    id: "narrative", version: 1, title: "A bounded narrative deck", slideCount: 6,
    prompt: `Create exactly 6 slides for a 10-minute leadership presentation about a fictional bicycle delivery pilot at Northstar Books.
Use only these supplied facts: one city, 12 weeks, 4 couriers, budget $24,000, target 600 deliveries, and success threshold 95% on-time delivery. These are planning assumptions, not observed results.
Structure: 1) decision and pilot thesis, 2) customer problem, 3) operating plan, 4) budget and success measures, 5) risks and mitigations, 6) decision request and next steps.
Explain the tradeoffs and recommend whether to approve the pilot. Do not invent evidence, quotes, citations or achieved outcomes. Keep the numbers consistent. Use a coherent, readable visual system with short titles and concise copy. Edit the initial slide rather than leaving a placeholder. Inspect the finished deck, fix issues you find, and summarize the completed work and any unresolved limitations.`,
    rubric: ["Six slides with a coherent problem → plan → decision narrative", "All six supplied planning facts are correct and clearly hypothetical",
      "Concrete risks, mitigations and an explicit decision request", "Readable hierarchy, spacing, contrast and no placeholder content", "Verification evidence agrees with the final answer"],
  },
  {
    id: "quantitative", version: 1, title: "A quantitative operations deck", slideCount: 5,
    prompt: `Create exactly 5 slides for the fictional Harbor Logistics quarterly operations review. Use only this fixed dataset:
Quarter | Deliveries | On-time percent | Cost per delivery USD
Q1 | 1200 | 89 | 8.40
Q2 | 1500 | 91 | 8.10
Q3 | 1800 | 94 | 7.60
Q4 | 2100 | 96 | 7.20
Structure: 1) executive takeaway, 2) delivery-volume trend using an editable native column chart with Q1–Q4 and values [1200,1500,1800,2100], 3) an editable native table with all four rows and all four columns including units, 4) operational interpretation separating observations from hypotheses, 5) next-quarter actions and measures.
Keep percentages, dollar amounts and quarter labels exact. Do not invent causes, targets or external benchmarks; mark any proposed target as a proposal. Use restrained styling, legible chart/table labels and a clear narrative. Reuse the initial slide. Inspect and repair the finished deck, then summarize what was actually completed and verified.`,
    rubric: ["Exactly five slides", "Native editable chart and table preserve the complete fixed dataset", "Units and quarter labels are unambiguous",
      "Observations are separated from causal hypotheses", "No invented benchmarks or completed verification claims"],
  },
  {
    id: "revision", version: 1, title: "A surgical revision with preservation", slideCount: 4,
    prompt: `The existing four-slide Atlas onboarding deck is the fixture. Edit only slide 3 (id s3).
Change its title to "Pilot rollout". Replace its body with exactly three concise points: "Week 1: recruit 20 volunteers", "Week 2: run guided onboarding", "Week 3: review completion and feedback".
Keep slide 3's element IDs and its title/body boxes. Keep slides 1, 2 and 4 byte-for-byte equivalent in deck JSON, preserve their order, and preserve the theme, layouts and furniture. Do not add or delete slides. Do not change the other slides even if you notice opportunities to improve them.
Inspect slide 3, fix any issues within the allowed scope, and summarize the edits and verification.`,
    rubric: ["Only slide s3 changes", "The exact title and three timeline points appear on s3", "Existing element IDs and boxes are preserved",
      "No slide additions, deletions or reordering; theme/layouts/furniture preserved", "Verification and final response stay within scope"],
  },
];

/** Code-owned fixture; no model is used to prepare the revision baseline. */
export function revisionFixture(deck: Deck): Deck {
  return { ...deck, title: "Atlas onboarding", slides: ["Welcome", "Current journey", "Old rollout", "Decision"].map((title, i): Slide => ({
    id: `s${i + 1}`, layout: "title-body", elements: [
      { id: `s${i + 1}.title`, type: "text", role: "title", box: { x: 60, y: 40, w: 1160, h: 90 }, paragraphs: [{ runs: [{ text: title, size: 44, bold: true }] }] },
      { id: `s${i + 1}.body`, type: "text", role: "body", box: { x: 60, y: 180, w: 1160, h: 420 }, paragraphs: [{ runs: [{ text: i === 2 ? "Replace the old pilot plan." : `Preserve this content on slide ${i + 1}.`, size: 28 }] }] },
    ],
  })) };
}
