// The starting stock with its own date (Lili 2026-12-03, card a824641c, acrobot 65898): mine, each to be checked by Lili. Under the sheets,
// through PROPOSALS (proposals.ts): a later sheet row with her English wins, and the import names this line as replaced, to be deleted.
const SOURCE = "JAVASLAT (nautilus, 2026-12-03, acrobot 65898): the starting stock's date on the dosing page, on the list for Lili to check";

export const KEZDOKESZLET_PROPOSALS: Readonly<Record<string, { en: string; source: string }>> = {
  "Aktuális készlet": { en: "Current stock", source: SOURCE },
  "kezdőkészlet {date}: {qty} {unit}": { en: "opening stock {date}: {qty} {unit}", source: SOURCE },
  "Kezdőkészlet dátuma": { en: "Opening stock date", source: SOURCE },
  "Készlet kezdete": { en: "Stock start", source: SOURCE },
  "Készlet kezdete (szer)": { en: "Stock start (chemical)", source: SOURCE },
  "Ez a nap a készlet kezdete ({date}) előtti. A fogyás bekerül a naplóba, de a készletet nem csökkenti. Jó a dátum?": {
    en: "This day is before the stock start ({date}). The usage goes into the log, but does not lower the stock. Is the date right?",
    source: SOURCE,
  },
  "Dátum javítása": { en: "Correct the date", source: SOURCE },
  "Így mentem": { en: "Save as it is", source: SOURCE },
  "A kezdés dátuma érvényes nap legyen.": { en: "The start date must be a valid day.", source: SOURCE },
  "A készlet kezdete nem lehet a jövőben.": { en: "The stock start cannot be in the future.", source: SOURCE },
  "Kezdődátuma csak a kezdőkészlet bevételezésének lehet.": { en: "Only the opening stock's intake can have a start date.", source: SOURCE },
  "Ennek a szernek már van készlete; a kezdés dátumát adminisztrátor a szer szerkesztésénél írhatja át.": {
    en: "This chemical already has stock; an administrator can change the start date when editing the chemical.",
    source: SOURCE,
  },
};
