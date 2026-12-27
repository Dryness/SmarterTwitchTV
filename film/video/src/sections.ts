// The film's sections on the bar grid: seven one-bar shots (17.5 s at 96 BPM),
// two bars each in French (35 s).
// The music is composed to this table (scripts/sections.ts prints it into
// ../music/sections.json). `role` picks the music for the section
// (music/styles/storybook.py: intro, hit, verse, verse2, groove, build,
// climax, breakdown, finale).
import { BAR, SHOT_BARS } from "./lib/consts";

export type Section = { id: string; bars: number; from: number; dur: number; startBar: number; role?: string };

export function sections(): Section[] {
  const table: [string, number, string?][] = [
    ["cold", SHOT_BARS, "intro"],
    ["title", SHOT_BARS, "hit"],
    ["rail", SHOT_BARS, "verse"],
    ["tabs", SHOT_BARS, "groove"],
    ["search", SHOT_BARS, "build"],
    ["theme", SHOT_BARS, "climax"],
    ["finale", SHOT_BARS, "finale"],
  ];
  let at = 0;
  return table.map(([id, b, role]) => {
    const s: Section = { id, bars: b, from: at * BAR, dur: b * BAR, startBar: at + 1 };
    if (role) s.role = role;
    at += b;
    return s;
  });
}

export const total = () => sections().reduce((s, x) => s + x.dur, 0);
