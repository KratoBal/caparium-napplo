// The pool switch-off's texts ("Itt már nem használjuk", review of #284, acrobot 2026-12-01): mine, each to be checked by Lili. Under the
// sheets, through PROPOSALS (proposals.ts): a later sheet row with her English wins, and the import names this line as replaced.
const SOURCE = "JAVASLAT (murena, 2026-12-01, card 0f0e17d8): the pool's switch-off of one chemical's timed replacement, on the list for Lili to check";

export const MEDENCE_KIKAPCSOLO_PROPOSALS: Readonly<Record<string, { en: string; source: string }>> = {
  "Itt már nem használjuk": { en: "We no longer use it here", source: SOURCE },
  "Itt már nem használjuk: {chemical}, {pool}? Erre a párra nem jelzünk több cserét. Az adagolás oldalon újra bekapcsolható.": { en: "We no longer use {chemical} in {pool}? No more replacement notices for this pair. It can be switched back on the dosing page.", source: SOURCE },
  "Itt már nem használjuk: erre a párra nem jelzünk cserét.": { en: "We no longer use it here: no replacement notice for this pair.", source: SOURCE },
  "Ennél a medencénél a csere jelzése él.": { en: "The replacement notice is on for this tank.", source: SOURCE },
  "Rendben: erre a párra nem jelzünk több cserét.": { en: "Done: no more replacement notices for this pair.", source: SOURCE },
  "Újra használjuk": { en: "We use it again", source: SOURCE },
  "Újra jelezzük a cserét erre a párra.": { en: "The replacement notice for this pair is back on.", source: SOURCE },
};
