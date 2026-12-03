// api/mcp.js
// Vercel Serverless Function — conector de S-MIX para Claude (servidor MCP, transporte HTTP "streamable", sin estado).
//
// Se agrega en claude.ai → Configuración → Conectores → Agregar conector personalizado, con la URL
//   https://s-mix.vercel.app/api/mcp?k=<clave>
// La clave puede ser APP_CLAVE (administrador) o la de una fila de la hoja "usuarios" con tipo "conector".
// Sin clave válida no responde nada (aunque la app esté abierta sin APP_CLAVE).
//
// Herramientas: campos_y_lotes, ver_monitoreos, cargar_monitoreo, historial_lote, lluvias, recomendar_casafe.
// Lee y guarda con las mismas funciones de la app (api/monitoreo.js, api/lluvias.js, api/casafe.js), así que un
// monitoreo cargado desde Claude queda igual que uno cargado desde la app: planilla + Google Doc del campo.

import monitoreoApi from "./monitoreo.js";
import lluviasApi from "./lluvias.js";
import casafeApi from "./casafe.js";
import compartidoApi from "./compartido.js";
import { leerUsuarios } from "./_acceso.js";
import * as CF from "../src/casafe.js";
import { createRequire } from "module";
const CAMPOS = createRequire(import.meta.url)("./_campos.json");   // lo genera scripts/exportar-campos.mjs en cada build

const VERSIONES = ["2025-06-18", "2025-03-26", "2024-11-05"];
const NIVELES = { ok: "🟢 sin problemas", atencion: "🟡 atención", urgente: "🔴 urgente" };
const DENSIDADES = ["Aisladas", "Baja", "Media", "Alta", "En manchones"];
const TAMANOS = ["Plántula / roseta", "Menos de 5 cm", "5 a 15 cm", "Más de 15 cm", "Rebrote / tolerante"];

const INSTRUCCIONES = `Conector de S-MIX, la app de gestión agrícola de Nutral Mix (campos en Argentina).
Sirve para consultar y cargar monitoreos de lotes (recorridas a campo), ver el historial de aplicaciones de un lote,
las lluvias por campo y recomendaciones de la Guía CASAFE según malezas, plagas o enfermedades.
- Muchas veces el usuario habla desde el campo, por voz: respondé corto y claro, en castellano rioplatense.
- Para cargar un monitoreo: armá los datos a partir de lo que cuenta, preguntá sólo lo que falte (campo y lote son obligatorios),
  leéselo resumido y cargalo recién cuando lo confirme. Si no dice fecha es hoy; si no dice el cultivo se toma el del plan del lote.
- Si no estás seguro del campo o del lote, usá campos_y_lotes.
- Lo de CASAFE es orientativo: siempre manda el marbete del producto.`;

// ── utilidades ────────────────────────────────────────────────────────
const norm = s => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const hoy = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);   // Argentina (UTC-3)
const fechaLinda = f => { const [y, m, d] = String(f).split("-"); return d ? `${d}/${m}/${y}` : String(f || ""); };
class ErrorUsuario extends Error {}

function buscarCampo(txt) {
  const n = norm(txt).replace(/^(CAMPO|ESTANCIA) /, "");
  if (!n) throw new ErrorUsuario("Falta el campo.");
  const exactos = CAMPOS.filter(c => norm(c.id) === n || norm(c.nombre) === n || norm(c.nombre).replace(/^(LA|EL|LOS|LAS|DON|DONA) /, "") === n);
  if (exactos.length === 1) return exactos[0];
  const parecidos = CAMPOS.filter(c => norm(c.nombre).includes(n) || n.includes(norm(c.nombre).replace(/^(LA|EL|LOS|LAS) /, "")));
  if (parecidos.length === 1) return parecidos[0];
  throw new ErrorUsuario(`No encuentro el campo "${txt}". ${parecidos.length > 1 ? "Puede ser: " + parecidos.map(c => c.nombre).join(", ") : "Los campos son: " + CAMPOS.map(c => c.nombre).join(", ")}.`);
}
function buscarLote(campo, txt) {
  const n = norm(txt).replace(/^LOTE /, "").replace(/ /g, "");
  const l = campo.lotes.find(x => norm(x.label).replace(/ /g, "") === n || norm(x.id).replace(/ /g, "") === n)
    || campo.lotes.find(x => norm(x.label).replace(/ /g, "").replace(/^0+/, "") === n.replace(/^0+/, ""));
  if (!l) throw new ErrorUsuario(`${campo.nombre} no tiene el lote "${txt}". Lotes: ${campo.lotes.map(x => x.label).join(", ")}.`);
  return l;
}

// Llama a otra función de la API dentro del mismo proceso (con la clave de administrador)
async function llamar(api, { method = "GET", query = {}, body } = {}) {
  const req = { method, query, body, headers: { "x-clave": process.env.APP_CLAVE || "" } };
  const res = { statusCode: 200, cuerpo: null, setHeader() {}, status(c) { this.statusCode = c; return this; },
    json(o) { this.cuerpo = o; return this; }, send(o) { this.cuerpo = o; return this; }, end() { return this; } };
  await api(req, res);
  if (res.statusCode >= 400) throw new Error(res.cuerpo?.error || `Error ${res.statusCode}`);
  return res.cuerpo;
}

let datosCache = null;
async function datosApp(host) {
  if (datosCache && Date.now() - datosCache.t < 5 * 60e3) return datosCache.d;
  const r = await fetch(`${/^(localhost|127\.)/.test(host) ? "http" : "https"}://${host}/datos.json`, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("No pude leer los datos de la app (datos.json).");
  datosCache = { t: Date.now(), d: await r.json() };
  return datosCache.d;
}
const claveLote = (campo, lote) => `${campo.id}|${lote.id}`;
const cultivoPlan = (d, campo, lote) => {
  const k = claveLote(campo, lote);
  return d?.PLAN_2627?.[k] || d?.INV_26?.[k] || d?.CULT_2526?.[k] || "";
};
const deLote = (campo, lote) => a => a.campo === campo.id && String(a.lote).split(/[+,/]| y /i).map(x => norm(x).replace(/^LOTE /, "").replace(/ /g, "")).includes(norm(lote.label).replace(/ /g, ""));

let casafeIx = null;
async function casafe() {
  if (casafeIx && Date.now() - casafeIx.t < 30 * 60e3) return casafeIx.ix;
  const db = await llamar(casafeApi);
  casafeIx = { t: Date.now(), ix: CF.indexar(db) };
  return casafeIx.ix;
}
async function activosAsignados() {
  try { const r = await llamar(compartidoApi, { query: { doc: "precios" } }); return r?.datos?.activos || {}; } catch { return {}; }
}

// ── herramientas ──────────────────────────────────────────────────────
const S = (props, req = []) => ({ type: "object", properties: props, required: req, additionalProperties: false });
const txt = d => ({ type: "string", description: d });

const HERRAMIENTAS = [
  {
    name: "campos_y_lotes", title: "Campos y lotes",
    description: "Lista los campos de S-MIX con sus lotes, hectáreas y el cultivo planificado de cada lote. Con 'campo' muestra sólo ese.",
    inputSchema: S({ campo: txt("Nombre del campo (opcional), ej. 'La Ilusión' o 'Tres Hermanas'") }),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const d = await datosApp(ctx.host).catch(() => null);
      const lista = a.campo ? [buscarCampo(a.campo)] : CAMPOS;
      return lista.map(c => `${c.nombre} (${c.lotes.reduce((s, l) => s + l.ha, 0)} ha): ` +
        c.lotes.map(l => `${l.label} ${l.ha} ha${cultivoPlan(d, c, l) ? ` ${cultivoPlan(d, c, l)}` : ""}`).join(" · ")).join("\n");
    },
  },
  {
    name: "ver_monitoreos", title: "Ver monitoreos",
    description: "Muestra los monitoreos (recorridas a campo) más recientes, filtrando por campo, lote y fechas. Incluye malezas, plagas, enfermedades, estado del cultivo y acción sugerida.",
    inputSchema: S({ campo: txt("Campo (opcional)"), lote: txt("Lote (opcional, requiere campo)"),
      desde: txt("Fecha desde, AAAA-MM-DD (opcional)"), hasta: txt("Fecha hasta, AAAA-MM-DD (opcional)"),
      limite: { type: "integer", minimum: 1, maximum: 50, description: "Cuántos mostrar (por defecto 10)" } }),
    annotations: { readOnlyHint: true },
    async run(a) {
      const campo = a.campo ? buscarCampo(a.campo) : null, lote = campo && a.lote ? buscarLote(campo, a.lote) : null;
      let ms = (await llamar(monitoreoApi)).monitoreos || [];
      if (campo) ms = ms.filter(m => m.campo === campo.id);
      if (lote) ms = ms.filter(m => norm(m.lote) === norm(lote.id) || norm(m.lote) === norm(lote.label));
      if (a.desde) ms = ms.filter(m => m.fecha >= a.desde);
      if (a.hasta) ms = ms.filter(m => m.fecha <= a.hasta);
      ms = ms.slice(0, a.limite || 10);
      if (!ms.length) return "No hay monitoreos con esos filtros.";
      const nombre = id => CAMPOS.find(c => c.id === id)?.nombre || id;
      return ms.map(m => [
        `• ${fechaLinda(m.fecha)} — ${nombre(m.campo)} lote ${m.lote}${m.cultivo ? ` (${m.cultivo})` : ""} — ${NIVELES[m.nivel] || m.nivel || ""}${m.autor ? ` — recorrió ${m.autor}` : ""}`,
        m.estado && `  Cultivo: ${m.estado}`, m.nacimiento && `  Nacimiento: ${m.nacimiento}`,
        m.malezas && `  Malezas: ${m.malezas}${m.malezasDensidad ? `, densidad ${m.malezasDensidad.toLowerCase()}` : ""}${m.malezasTamano ? `, tamaño ${m.malezasTamano.toLowerCase()}` : ""}`,
        m.plagas && `  Plagas: ${m.plagas}`, m.enfermedades && `  Enfermedades: ${m.enfermedades}`, m.suelo && `  Suelo: ${m.suelo}`,
        m.observaciones && `  Obs.: ${m.observaciones}`, m.accion && `  Acción sugerida: ${m.accion}`, m.fotos && `  Fotos: ${m.fotos}`,
        `  (id ${m.id})`,
      ].filter(Boolean).join("\n")).join("\n");
    },
  },
  {
    name: "cargar_monitoreo", title: "Cargar monitoreo",
    description: "Guarda un monitoreo de un lote en S-MIX (planilla y Google Doc del campo), igual que desde la app. Antes de llamarla, resumile al usuario lo que vas a cargar y esperá que confirme. Con 'id' corrige un monitoreo existente (hay que mandar todos los datos de nuevo).",
    inputSchema: S({
      campo: txt("Campo, ej. 'El Descanso'"), lote: txt("Lote, ej. '5' o '13CH'"),
      fecha: txt("AAAA-MM-DD (por defecto hoy)"), cultivo: txt("Cultivo (por defecto el del plan del lote), ej. SOJA, MAIZ, GIRASOL, TRIGO"),
      nivel: { type: "string", enum: Object.keys(NIVELES), description: "ok = sin problemas, atencion, urgente" },
      estado: txt("Estado del cultivo, ej. 'V3, buen stand, algo de estrés hídrico'"),
      malezas: txt("Malezas vistas, separadas por coma, ej. 'Rama negra, Yuyo colorado'"),
      malezasDensidad: { type: "string", enum: DENSIDADES, description: "Densidad de malezas" },
      malezasTamano: { type: "string", enum: TAMANOS, description: "Tamaño de las malezas" },
      plagas: txt("Plagas, separadas por coma, con nivel si lo dice (ej. 'Chinche 1/m, Isoca 5/m')"),
      enfermedades: txt("Enfermedades, separadas por coma"),
      suelo: txt("Suelo / humedad, ej. 'buena humedad', 'seco en superficie'"),
      observaciones: txt("Otras observaciones"), accion: txt("Acción sugerida, ej. 'aplicar graminicida', 'volver a mirar en 7 días'"),
      autor: txt("Quién recorrió (por defecto 'Claude')"), plantasHa: txt("Plantas logradas por ha, si las contó"),
      id: txt("Sólo para corregir un monitoreo existente: su id"),
    }, ["campo", "lote"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    async run(a, ctx) {
      if (ctx.soloLectura) throw new ErrorUsuario("Esta clave es de solo lectura: no puede cargar monitoreos.");
      const campo = buscarCampo(a.campo), lote = buscarLote(campo, a.lote);
      if (!ctx.puedeCampo(campo.id)) throw new ErrorUsuario(`La clave del conector no tiene permiso para ${campo.nombre}.`);
      const fecha = a.fecha || hoy();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new ErrorUsuario("La fecha tiene que ser AAAA-MM-DD.");
      const d = await datosApp(ctx.host).catch(() => null);
      const m = {
        id: a.id || `m${Date.now().toString(36)}`, fecha, campo: campo.id, campoNombre: campo.nombre, loteNombre: lote.label, lote: String(lote.id),
        cultivo: String(a.cultivo || cultivoPlan(d, campo, lote) || "").toUpperCase(), estado: a.estado || "", nivel: a.nivel || "ok",
        malezas: a.malezas || "", malezasDensidad: a.malezasDensidad || "", malezasTamano: a.malezasTamano || "",
        plagas: a.plagas || "", enfermedades: a.enfermedades || "", suelo: a.suelo || "", observaciones: a.observaciones || "",
        accion: a.accion || "", autor: a.autor || "Claude", fotos: "", plantasHa: a.plantasHa || "", sembradasHa: "", logro: "", nacimiento: "",
      };
      const r = await llamar(monitoreoApi, { method: "POST", body: { monitoreo: m } });
      return `✓ Monitoreo ${a.id ? "corregido" : "guardado"}: ${campo.nombre} lote ${lote.label}, ${fechaLinda(fecha)}${m.cultivo ? `, ${m.cultivo}` : ""}, ${NIVELES[m.nivel]}.` +
        (r.docError ? ` Quedó en la planilla, pero no se pudo escribir el Google Doc del campo: ${r.docError}` : " Quedó en la planilla y en el Google Doc del campo.") + ` (id ${m.id})`;
    },
  },
  {
    name: "historial_lote", title: "Historial del lote",
    description: "Historial de un lote: cultivos y rindes por campaña, análisis de suelo, y las labores registradas (pulverizaciones, siembras, fertilizaciones) con productos y dosis.",
    inputSchema: S({ campo: txt("Campo"), lote: txt("Lote"), desde: txt("Labores desde AAAA-MM-DD (por defecto, último año)") }, ["campo", "lote"]),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const campo = buscarCampo(a.campo), lote = buscarLote(campo, a.lote), k = claveLote(campo, lote);
      const d = await datosApp(ctx.host);
      const desde = a.desde || new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
      const out = [`${campo.nombre} lote ${lote.label} (${lote.ha} ha)`];
      const rot = d.HISTORICO_ROTACION?.[k];
      if (rot) out.push("Rotación: " + Object.entries(rot).map(([c, v]) => `${c} ${v.cv || "?"}${v.rG ? ` ${v.rG} qq` : ""}`).join(" · "));
      if (cultivoPlan(d, campo, lote)) out.push(`Plan actual: ${cultivoPlan(d, campo, lote)}`);
      const suelo = Object.entries(d.SUELOS || {}).filter(([kk]) => kk === k || kk.startsWith(k + " ")).map(([kk, s]) => `${kk.split("|")[1]}: ${fechaLinda(s.fecha)} P ${s.P ?? "-"} · N ${s.N ?? "-"} · MO ${s.MO ?? "-"} · pH ${s.pH ?? "-"}`);
      if (suelo.length) out.push("Suelo: " + suelo.join(" | "));
      const labores = (d.REGISTRO || []).filter(deLote(campo, lote)).filter(r => r.fecha >= desde).sort((x, y) => String(y.fecha).localeCompare(String(x.fecha)));
      out.push(labores.length ? `Labores desde ${fechaLinda(desde)}:` : `Sin labores registradas desde ${fechaLinda(desde)}.`);
      labores.slice(0, 40).forEach(r => out.push(`• ${fechaLinda(r.fecha)} ${r.labor}${r.cultivo ? ` (${r.cultivo})` : ""}: ` +
        (r.productos || []).map(p => typeof p === "string" ? p : `${p.n}${p.d ? ` ${p.d}${p.u ? " " + p.u : ""}/ha` : ""}`).join(" + ")));
      return out.join("\n");
    },
  },
  {
    name: "lluvias", title: "Lluvias",
    description: "Lluvias registradas por campo (mm). Sirve, por ejemplo, para saber si un residual se activó.",
    inputSchema: S({ campo: txt("Campo (opcional)"), dias: { type: "integer", minimum: 1, maximum: 365, description: "Últimos N días (por defecto 30)" } }),
    annotations: { readOnlyHint: true },
    async run(a) {
      const campo = a.campo ? buscarCampo(a.campo) : null;
      const desde = new Date(Date.now() - (a.dias || 30) * 864e5).toISOString().slice(0, 10);
      const ll = ((await llamar(lluviasApi)).lluvias || []).filter(l => l.fecha >= desde && (!campo || l.campo === campo.id));
      if (!ll.length) return `Sin lluvias registradas en los últimos ${a.dias || 30} días${campo ? ` en ${campo.nombre}` : ""}.`;
      const porCampo = {};
      ll.forEach(l => { (porCampo[l.campo] = porCampo[l.campo] || []).push(l); });
      return Object.entries(porCampo).map(([c, xs]) => `${CAMPOS.find(x => x.id === c)?.nombre || c}: ${xs.reduce((s, l) => s + l.mm, 0)} mm en total — ` +
        xs.map(l => `${fechaLinda(l.fecha)} ${l.mm} mm${l.nota ? ` (${l.nota})` : ""}`).join(" · ")).join("\n");
    },
  },
  {
    name: "recomendar_casafe", title: "Recomendar según CASAFE",
    description: "Principios activos registrados en la Guía CASAFE para un cultivo (o barbecho) que controlan las malezas, plagas o enfermedades indicadas. Con campo y lote, marca conflictos de rotación y los grupos HRAC ya usados en el lote. Orientativo: manda el marbete.",
    inputSchema: S({
      tipo: { type: "string", enum: ["malezas", "plagas", "enfermedades"], description: "Qué hay que controlar" },
      objetivos: { type: "array", items: { type: "string" }, description: "Nombres comunes, ej. ['Rama negra','Yuyo colorado'] o ['Chinche']" },
      cultivo: txt("Cultivo, ej. SOJA, MAIZ, GIRASOL, TRIGO. Si es barbecho, poné barbecho=true"),
      barbecho: { type: "boolean", description: "Aplicación en barbecho (sólo malezas)" },
      campo: txt("Campo (opcional)"), lote: txt("Lote (opcional)"),
    }, ["tipo", "objetivos"]),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const ix = await casafe();
      const cat = { malezas: "HER", plagas: "INS", enfermedades: "FUN" }[a.tipo];
      let cultivo = a.cultivo || "", cultivosLotes = [], hist = {};
      if (a.campo && a.lote) {
        const campo = buscarCampo(a.campo), lote = buscarLote(campo, a.lote), d = await datosApp(ctx.host).catch(() => null);
        if (!cultivo) cultivo = cultivoPlan(d, campo, lote);
        const rot = d?.HISTORICO_ROTACION?.[claveLote(campo, lote)] || {};
        cultivosLotes = [...new Set([cultivoPlan(d, campo, lote), ...Object.values(rot).slice(-3).map(v => v.cv)].filter(Boolean).flatMap(c => String(c).split("-")))];
        if (cat === "HER") hist = CF.historialHrac(ix, (d?.REGISTRO || []).filter(deLote(campo, lote)), await activosAsignados());
      }
      if (!cultivo && !a.barbecho) throw new ErrorUsuario("Decime el cultivo (o si es barbecho).");
      const recs = CF.recomendar(ix, { cultivo, barbecho: cat === "HER" && !!a.barbecho, malezas: a.objetivos, cultivosLotes, cat });
      const noRec = CF.sinMalezasReconocidas(ix, a.objetivos);
      const previas = CF.campanasAnteriores(hoy());
      const cvs = a.barbecho ? ["BARBECHO"] : CF.cultivosCasafe(cultivo);
      const out = [`CASAFE — ${a.tipo} en ${a.barbecho ? "barbecho" : cultivo}: ${a.objetivos.join(", ")}` + (noRec.length ? ` (no encuentro: ${noRec.join(", ")})` : "")];
      if (!recs.length) out.push("No hay activos registrados para esa combinación.");
      recs.slice(0, 12).forEach(r => {
        const grupo = cat === "HER" ? `HRAC ${r.h.join("+") || "—"}` : r.gr.join(" + ");
        const repetido = cat === "HER" && r.h.some(g => (hist[g] || []).filter(c => previas.includes(c)).length >= 2);
        const dosis = (r.recs.find(x => cvs.includes(x.cv)) || r.recs[0])?.dosis;
        out.push(`• ${CF.nombreLindo(ix, [r.paId])} (${grupo}) — controla ${r.cubre.join(", ") || "—"}${dosis ? ` — dosis ${dosis}` : ""}` +
          (repetido ? " — ⚠️ ese grupo ya se usó las dos campañas anteriores en el lote" : "") +
          r.rot.map(x => ` — 🔴 no sembrar ${x.cv} hasta ${x.dias >= 60 ? `${Math.round(x.dias / 30)} meses` : `${x.dias} días`}`).join(""));
      });
      if (recs.length > 12) out.push(`(y ${recs.length - 12} más)`);
      out.push("Orientativo según CASAFE: validar siempre con el marbete.");
      return out.join("\n");
    },
  },
];

// ── protocolo MCP (JSON-RPC sobre HTTP, sin sesión) ───────────────────
async function autorizar(req) {
  const clave = String(req.query?.k || req.headers["x-clave"] || (req.headers.authorization || "").replace(/^Bearer\s+/i, "")).trim();
  if (!clave) return null;
  if (process.env.APP_CLAVE && clave === process.env.APP_CLAVE) return { campos: ["*"], soloLectura: false };
  const u = (await leerUsuarios()).find(x => x.activo && x.clave === clave && (x.tipo === "conector" || x.rol === "lectura"));
  if (!u) return null;
  return { campos: u.campos, soloLectura: u.tipo !== "conector" };
}

async function atender(msg, ctx) {
  const { id, method, params = {} } = msg || {};
  const ok = result => ({ jsonrpc: "2.0", id, result });
  const error = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return error(-32600, "Pedido inválido");
  if (id === undefined) return null;   // notificación (p. ej. notifications/initialized): no lleva respuesta
  switch (method) {
    case "initialize":
      return ok({ protocolVersion: VERSIONES.includes(params.protocolVersion) ? params.protocolVersion : VERSIONES[0],
        capabilities: { tools: { listChanged: false } }, serverInfo: { name: "s-mix", title: "S-MIX", version: "1.0.0" }, instructions: INSTRUCCIONES });
    case "ping": return ok({});
    case "tools/list":
      return ok({ tools: HERRAMIENTAS.filter(h => !(ctx.soloLectura && h.annotations?.readOnlyHint === false))
        .map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) });
    case "tools/call": {
      const h = HERRAMIENTAS.find(x => x.name === params.name);
      if (!h) return error(-32602, `No existe la herramienta ${params.name}`);
      try {
        const texto = await h.run(params.arguments || {}, ctx);
        return ok({ content: [{ type: "text", text: texto }] });
      } catch (e) {
        if (!(e instanceof ErrorUsuario)) console.error(e);
        return ok({ content: [{ type: "text", text: e instanceof ErrorUsuario ? e.message : `No se pudo: ${e.message || e}` }], isError: true });
      }
    }
    case "resources/list": return ok({ resources: [] });
    case "prompts/list": return ok({ prompts: [] });
    default: return error(-32601, `Método no soportado: ${method}`);
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-clave, Mcp-Session-Id, Mcp-Protocol-Version");
  if (req.method === "OPTIONS") return res.status(204).end();
  const quien = await autorizar(req);
  if (!quien) return res.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Clave del conector incorrecta o faltante (?k=…)." } });
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).end(); }

  const ctx = { ...quien, host: req.headers["x-forwarded-host"] || req.headers.host,
    puedeCampo: c => quien.campos.includes("*") || quien.campos.includes(String(c).toUpperCase()) };
  let cuerpo = req.body;
  if (typeof cuerpo === "string") { try { cuerpo = JSON.parse(cuerpo); } catch { return res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }); } }
  const lote = Array.isArray(cuerpo) ? cuerpo : [cuerpo];
  const respuestas = (await Promise.all(lote.map(m => atender(m, ctx)))).filter(Boolean);
  if (!respuestas.length) return res.status(202).end();
  res.setHeader("Content-Type", "application/json");
  return res.status(200).send(JSON.stringify(Array.isArray(cuerpo) ? respuestas : respuestas[0]));
}
