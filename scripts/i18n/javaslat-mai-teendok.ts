// The home page's compact list of timed replacements (Lili 2026-12-01 "túl zsúfolt", acrobot's sample): mine, each to be checked by Lili.
// Under the sheets, through PROPOSALS (proposals.ts): a later sheet row with her English wins, and the import names this line as replaced.
const SOURCE = "JAVASLAT (murena, 2026-12-01, card 0f0e17d8): the compact list of timed replacements on the home page, on the list for Lili to check";

export const MAI_TEENDOK_PROPOSALS: Readonly<Record<string, { en: string; source: string }>> = {
  "+ {n} további ▾": { en: "+ {n} more ▾", source: SOURCE },
  "{n} tétel · sürgősség szerint": { en: "{n} items · by urgency", source: SOURCE },
  "esedékes volt: {day}": { en: "was due: {day}", source: SOURCE },
  "Kész": { en: "Done", source: SOURCE },
  "Késik {n} napja": { en: "{n} days late", source: SOURCE },
  "Kevesebb ▴": { en: "Fewer ▴", source: SOURCE },
  "Ma": { en: "Today", source: SOURCE },
  "További műveletek: {chemical}, {pool}": { en: "More actions: {chemical}, {pool}", source: SOURCE },
};
