import type { MemoryFact } from "../core/types";

const groups = (facts: MemoryFact[]) => {
  const out = new Map<string, MemoryFact[]>();
  for (const f of [...facts].sort((a, b) => (a.about === "me" ? -1 : b.about === "me" ? 1 : a.about.localeCompare(b.about)))) {
    out.set(f.about, [...(out.get(f.about) ?? []), f]);
  }
  return out;
};

/** For the model: facts grouped by who they are about, keys as they are stored. */
export function rememberedForModel(facts: MemoryFact[], sep = "\n"): string {
  if (!facts.length) return "(nothing yet)";
  return [...groups(facts)]
    .map(([about, fs]) => `${about === "me" ? "About them" : `About ${about}`}: ${fs.map((f) => `${f.key}=${f.value}`).join("; ")}`)
    .join(sep);
}

/** For the person: what Kid remembers, written by code so it lists only what is really kept. */
export function rememberedForPerson(facts: MemoryFact[]): string {
  if (!facts.length) return "I don't remember anything about you yet.";
  const lines = [...groups(facts)].map(
    ([about, fs]) => `${about === "me" ? "About you" : `About ${about}`}:\n${fs.map((f) => `- ${f.key.replace(/_/g, " ")}: ${f.value}`).join("\n")}`,
  );
  return `Here's what I remember.\n\n${lines.join("\n\n")}\n\nTell me to forget any of it, or correct it, whenever you like.`;
}
