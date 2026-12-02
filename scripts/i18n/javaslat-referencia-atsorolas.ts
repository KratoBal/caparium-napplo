// The re-link of the corrected pool references on the settings page (t-20261202-caparium-medence-referencia-helyesbites, acrobot 64836, 2026-12-02):
// mine, each to be checked by Lili. Under the sheets, through PROPOSALS (proposals.ts): a later sheet row with her English wins, and the import names
// this line as replaced, to be deleted.
const SOURCE = "JAVASLAT (murena, 2026-12-02, acrobot 64836): the settings page's reference re-link, on the list for Lili to check";

export const REFERENCIA_ATSOROLAS_PROPOSALS: Readonly<Record<string, { en: string; source: string }>> = {
  "Referencia átsorolás (helyesbítés visszamenőleg)": { en: "Reference re-link (correction, retroactive)", source: SOURCE },
  "Itt állnak azok a medence-határok, amelyeket 2026. 12. 02. óta helyesbítésként mentettek, de a medence korábbi mérései még a közös határt mutatják. Az Átsorolás gombbal a medence saját határa a korábbi mérésekre is érvényes lesz. Naplózva van, az átkötött mérések listájával.": {
    en: "These are the pool limits saved as a correction since 2 Dec 2026 whose earlier measurements still show the common limit. The Re-link button makes the pool's own limit apply to the earlier measurements too. It is logged, with the list of the measurements moved.",
    source: SOURCE,
  },
  "Nincs átsorolandó referencia.": { en: "No reference to re-link.", source: SOURCE },
  "Átkötendő mérés": { en: "Measurements to move", source: SOURCE },
  "Átsorolás": { en: "Re-link", source: SOURCE },
  "{pool} {parameter} átsorolása": { en: "Re-link {pool} {parameter}", source: SOURCE },
  "Átsorolod a {pool} {parameter} méréseit a medence saját határára? A korábbi mérések megítélése is megváltozik.": {
    en: "Re-link the {pool} {parameter} measurements to the pool's own limit? How the earlier measurements are judged will change too.",
    source: SOURCE,
  },
  "{pool} {parameter}: {n} mérés átkötve.": { en: "{pool} {parameter}: {n} measurements moved.", source: SOURCE },
  "Az átsorolás nem sikerült.": { en: "The re-link did not work.", source: SOURCE },
  "A referencia nem található.": { en: "The reference was not found.", source: SOURCE },
  "Határ": { en: "Limit", source: SOURCE },
  "Mentve": { en: "Saved", source: SOURCE },
  "Ennél a referenciánál nincs mit átsorolni (már megtörtént, vagy nem helyesbítésként mentették).": {
    en: "There is nothing to re-link for this reference (it has been done, or it was not saved as a correction).",
    source: SOURCE,
  },
};
