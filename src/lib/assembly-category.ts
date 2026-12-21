import { ASSEMBLY_SLOTS } from "./assembly.shared";

const categoryNames: Record<(typeof ASSEMBLY_SLOTS)[number], readonly string[]> = {
  "Procesador (CPU)": ["Procesadores", "Procesador", "CPU"],
  "Tarjeta madre": ["Tarjeta Madre", "Tarjetas Madre"],
  "Memoria RAM": ["Memoria RAM", "Memorias RAM", "RAM", "Memorias", "Memoria"],
  "Almacenamiento": ["Almacenamiento"],
  "Tarjeta de video (GPU)": ["Tarjetas de Video", "Tarjeta de Video", "GPU"],
  "Fuente de poder": ["Fuente de poder", "Fuentes de poder"],
  "Gabinete": ["Gabinetes", "Gabinete"],
  "Enfriamiento": ["Enfriamiento"],
};

function normalizeName(name: string) {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toLocaleLowerCase("es");
}

export function assemblyCategoryForSlot(slot: string | null, categories: readonly { id: string; name: string }[]): string {
  const knownSlot = ASSEMBLY_SLOTS.find(value => value === slot);
  if (!knownSlot) return "all";
  for (const name of categoryNames[knownSlot]) {
    const category = categories.find(value => normalizeName(value.name) === normalizeName(name));
    if (category) return category.id;
  }
  return "all";
}