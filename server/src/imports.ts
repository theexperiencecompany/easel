/** One import or export-from in compiled code: `import React, { useState as s } from "react"`. */
export type Import = { from: string; names: string[]; whole: boolean };

const STATEMENT = /\b(?:import|export)\s+(?!type\b)([^"';()]*?)\s*\bfrom\s*["']([^"']+)["']/g;

/** Reads what a file takes from each place. `whole` means it wants everything: `import * as X`. */
export function readImports(code: string): Import[] {
  return [...code.matchAll(STATEMENT)].map(([, clause = "", from = ""]) => ({ from, ...readClause(clause) }));
}

export function readClause(clause: string): { names: string[]; whole: boolean } {
  const names: string[] = [];
  const braces = clause.match(/\{([\s\S]*)\}/)?.[1];
  for (const part of braces?.split(",") ?? []) {
    const name = part.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, "").trim();
    if (name && !name.startsWith("type ")) names.push(name.split(/\s+as\s+/)[0] as string);
  }
  const before = clause.replace(/\{[\s\S]*\}/, "").replace(/\*\s*(as\s+[\w$]+)?/, "").replaceAll(",", "").trim();
  if (before) names.push("default");
  return { names, whole: clause.includes("*") };
}

export const isPackage = (from: string) => /^(@[\w-]|[a-z])/i.test(from) && !from.startsWith("node:");
