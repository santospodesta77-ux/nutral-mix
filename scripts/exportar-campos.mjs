// Saca de src/App.jsx la lista de campos y lotes (CAMPOS) y la deja en api/_campos.json
// para que la usen las funciones del servidor (por ejemplo el conector de Claude, api/mcp.js).
// Corre solo antes de cada build (npm run build → prebuild).
import fs from "fs";
const src = fs.readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const ini = src.indexOf("const CAMPOS = [");
if (ini < 0) throw new Error("No encuentro CAMPOS en App.jsx");
let i = src.indexOf("[", ini), prof = 0, fin = -1;
for (; i < src.length; i++) { const c = src[i]; if (c === "[") prof++; else if (c === "]") { prof--; if (!prof) { fin = i + 1; break; } } }
const CAMPOS = Function(`"use strict"; return (${src.slice(src.indexOf("[", ini), fin)});`)();
const salida = CAMPOS.map(c => ({ id: c.id, nombre: c.nombre,
  lotes: (c.lotes || []).map(l => ({ id: String(l.id), label: String(l.label ?? l.id), ha: l.ha || 0 })) }));
fs.writeFileSync(new URL("../api/_campos.json", import.meta.url), JSON.stringify(salida));
console.log(`api/_campos.json: ${salida.length} campos, ${salida.reduce((s, c) => s + c.lotes.length, 0)} lotes`);
