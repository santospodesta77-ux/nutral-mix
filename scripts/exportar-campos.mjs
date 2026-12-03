// Saca de src/App.jsx la lista de campos y lotes (CAMPOS) y la deja en api/_campos.js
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
// Módulo JS (no .json) para que Vercel lo empaquete seguro con la función que lo importa
fs.writeFileSync(new URL("../api/_campos.js", import.meta.url),
  "// Generado por scripts/exportar-campos.mjs a partir de CAMPOS en src/App.jsx: no editar a mano.\nexport default " + JSON.stringify(salida) + ";\n");
console.log(`api/_campos.js: ${salida.length} campos, ${salida.reduce((s, c) => s + c.lotes.length, 0)} lotes`);
