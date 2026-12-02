// The home page's compact list of timed replacements (Lili 2026-12-01 "túl zsúfolt", acrobot's sample): mine, each to be checked by Lili.
// Under the sheets, through PROPOSALS (proposals.ts): a later sheet row with her English wins, and the import names this line as replaced.
const SOURCE = "JAVASLAT (murena, 2026-12-01, card 0f0e17d8): the compact list of timed replacements on the home page, on the list for Lili to check";

export const MAI_TEENDOK_PROPOSALS: Readonly<Record<string, { en: string; source: string }>> = {
  "+ {n} további ({parts}) ▾": { en: "+ {n} more ({parts}) ▾", source: SOURCE },
  "{n} csere": { en: "{n} replacements", source: SOURCE },
  "{n} fogyó készlet": { en: "{n} chemicals running low", source: SOURCE },
  "mérés": { en: "measurement", source: SOURCE },
  "Mai teendők": { en: "Today's tasks", source: SOURCE },
  "Hiányzik": { en: "Missing", source: SOURCE },
  "Elfogyott": { en: "Out", source: SOURCE },
  "Fogyóban": { en: "Running low", source: SOURCE },
  "{deadline} elmúlt: {pools}": { en: "past {deadline}: {pools}", source: SOURCE },
  "{level} {unit}": { en: "{level} {unit}", source: SOURCE },
  "{level} {unit}, kb. {days} napra elég": { en: "{level} {unit}, enough for about {days} days", source: SOURCE },
  "{n} tétel · sürgősség szerint": { en: "{n} items · by urgency", source: SOURCE },
  "esedékes volt: {day}": { en: "was due: {day}", source: SOURCE },
  "Kész": { en: "Done", source: SOURCE },
  "Késik {n} napja": { en: "{n} days late", source: SOURCE },
  "Kevesebb ▴": { en: "Fewer ▴", source: SOURCE },
  "Ma": { en: "Today", source: SOURCE },
  "További műveletek: {chemical}, {pool}": { en: "More actions: {chemical}, {pool}", source: SOURCE },
};
