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
import { leerUsuarios, acceso } from "./_acceso.js";
import Anthropic from "@anthropic-ai/sdk";
import { google } from "googleapis";
import * as CF from "../src/casafe.js";
import CAMPOS from "./_campos.js";   // lo genera scripts/exportar-campos.mjs en cada build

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

// Hoja "registro" de la planilla de labores: una fila por labor y una por producto, con precio y costo (U$S)
const PLANILLA_LABORES = "1JpAA6bCl_uhizVO4jOVBEs34RRlNuAVHKr8kSFRm5ro";
let registroCache = null;
async function leerRegistro() {
  if (registroCache && Date.now() - registroCache.t < 2 * 60e3) return registroCache.filas;
  const creds = JSON.parse(process.env.GOOGLE_CREDENTIALS);
  const auth = new google.auth.JWT(creds.client_email, null, creds.private_key, ["https://www.googleapis.com/auth/spreadsheets.readonly"]);
  const r = await google.sheets({ version: "v4", auth }).spreadsheets.values.get({ spreadsheetId: PLANILLA_LABORES, range: "registro!A2:N20000" });
  const n = v => { const t = String(v ?? "").trim(); if (!t) return null; const x = Number(t.replace(/\./g, "").replace(",", ".")); return isNaN(x) ? null : x; };
  const fecha = v => { const m = String(v || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
  const filas = (r.data.values || []).filter(f => f[0] && f[5]).map(f => ({ fecha: fecha(f[0]), productor: String(f[1] || "").trim(), campo: String(f[2] || "").trim(),
    lote: String(f[3] || "").trim().replace(/,0$/, ""), producto: String(f[5] || "").trim(), dosis: n(f[6]), ha: n(f[7]), total: n(f[8]), precio: n(f[9]), costo: n(f[10]),
    cultivo: String(f[11] || "").trim(), esLabor: !String(f[6] || "").trim() }));
  registroCache = { t: Date.now(), filas };
  return filas;
}
const usd = x => (x == null ? "—" : `U$S ${Number(x).toLocaleString("es-AR", { maximumFractionDigits: x < 100 ? 2 : 0 })}`);

const HERRAMIENTAS = [
  {
    name: "campos_y_lotes", title: "Campos y lotes",
    description: "Lista los campos de S-MIX con sus lotes, hectáreas y el cultivo planificado de cada lote. Con 'campo' muestra sólo ese.",
    inputSchema: S({ campo: txt("Nombre del campo (opcional), ej. 'La Ilusión' o 'Tres Hermanas'") }),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const d = await datosApp(ctx.host).catch(() => null);
      const lista = (a.campo ? [buscarCampo(a.campo)] : CAMPOS).filter(c => ctx.puedeCampo(c.id));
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
    async run(a, ctx) {
      const campo = a.campo ? buscarCampo(a.campo) : null, lote = campo && a.lote ? buscarLote(campo, a.lote) : null;
      let ms = ((await llamar(monitoreoApi)).monitoreos || []).filter(m => ctx.puedeCampo(m.campo));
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
    description: "Historial de un lote: cultivos y rindes por campaña, análisis de suelo, y las labores registradas (pulverizaciones, siembras, fertilizaciones) con productos y dosis. Para precios y costos usá la herramienta costos.",
    inputSchema: S({ campo: txt("Campo"), lote: txt("Lote"), desde: txt("Labores desde AAAA-MM-DD (por defecto, último año)") }, ["campo", "lote"]),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const campo = buscarCampo(a.campo), lote = buscarLote(campo, a.lote), k = claveLote(campo, lote);
      if (!ctx.puedeCampo(campo.id)) throw new ErrorUsuario(`No tenés acceso a ${campo.nombre}.`);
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
    name: "costos", title: "Costos de labores e insumos",
    description: "Costos (U$S) de la planilla de registro de labores: cada labor con sus productos, dosis, cantidad, precio y costo, y totales (labores, insumos, U$S/ha). Filtrá por campo, lote, productor, fechas o producto. Usala para cualquier pregunta de cuánto se gastó.",
    inputSchema: S({ campo: txt("Campo (opcional)"), lote: txt("Lote (opcional, requiere campo)"), productor: txt("Productor (opcional), ej. HAYDEE, ENRIQUE, MATEAN SAS"),
      desde: txt("Desde AAAA-MM-DD (por defecto, inicio de la campaña: 1 de julio)"), hasta: txt("Hasta AAAA-MM-DD (opcional)"),
      producto: txt("Sólo este producto o los que contengan este texto (opcional), ej. glifosato, POWERSPRAY"),
      detalle: { type: "boolean", description: "true = listar cada labor con sus productos; false = sólo totales y ranking (por defecto true si hay lote)" } }),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const campo = a.campo ? buscarCampo(a.campo) : null, lote = campo && a.lote ? buscarLote(campo, a.lote) : null;
      if (campo && !ctx.puedeCampo(campo.id)) throw new ErrorUsuario(`No tenés acceso a ${campo.nombre}.`);
      const h = hoy(), inicio = `${Number(h.slice(5, 7)) >= 7 ? h.slice(0, 4) : Number(h.slice(0, 4)) - 1}-07-01`;
      const desde = a.desde || inicio, hasta = a.hasta || "9999";
      const normL = x => norm(x).replace(/^LOTE /, "").replace(/ /g, "");
      const prodTxt = a.producto ? norm(a.producto) : "";
      let fs = (await leerRegistro()).filter(f => f.fecha >= desde && f.fecha <= hasta && ctx.puedeCampo(f.campo)
        && (!campo || f.campo === campo.id) && (!lote || normL(f.lote) === normL(lote.label) || normL(f.lote) === normL(lote.id))
        && (!a.productor || norm(f.productor).includes(norm(a.productor))));
      if (prodTxt) fs = fs.filter(f => !f.esLabor && norm(f.producto).includes(prodTxt));
      if (!fs.length) return `Sin labores en el registro con esos filtros (desde ${fechaLinda(desde)}).`;
      const lab = fs.filter(f => f.esLabor), ins = fs.filter(f => !f.esLabor);
      const suma = xs => xs.reduce((s, f) => s + (f.costo || 0), 0);
      const sinPrecio = ins.filter(f => !f.precio);
      // ha: las de las filas de labor de cada lote y fecha (no se suman las de los productos)
      const ha = [...new Map(lab.map(f => [`${f.fecha}|${f.campo}|${f.lote}`, f.ha || 0])).values()];
      const haLotes = [...new Map(fs.map(f => [`${f.campo}|${f.lote}`, f.ha || 0])).values()].reduce((s, x) => s + x, 0);
      const out = [`Registro de labores${campo ? ` — ${campo.nombre}${lote ? ` lote ${lote.label}` : ""}` : ""}${a.productor ? ` — ${a.productor}` : ""}${prodTxt ? ` — ${a.producto}` : ""} (${fechaLinda(desde)}${a.hasta ? ` al ${fechaLinda(a.hasta)}` : " a hoy"})`,
        `Total: ${usd(suma(fs))} = labores ${usd(suma(lab))} + insumos ${usd(suma(ins))}${haLotes ? ` · ${haLotes} ha de lotes con labores · ${usd(suma(fs) / haLotes)}/ha` : ""}`];
      if (sinPrecio.length) out.push(`Ojo: ${sinPrecio.length} filas de insumos sin precio en la planilla (${[...new Set(sinPrecio.map(f => f.producto))].slice(0, 5).join(", ")}).`);
      const detalle = a.detalle ?? !!lote;
      if (detalle) {
        const grupos = new Map();
        fs.forEach(f => { const k = `${f.fecha}|${f.campo}|${f.lote}`; (grupos.get(k) || grupos.set(k, []).get(k)).push(f); });
        [...grupos.entries()].sort((x, y) => y[0].localeCompare(x[0])).slice(0, 40).forEach(([k, xs]) => {
          const l = xs.find(f => f.esLabor), [fe, c, lo] = k.split("|");
          out.push(`• ${fechaLinda(fe)} ${CAMPOS.find(x => x.id === c)?.nombre || c} ${lo}${l ? ` — ${l.producto} ${l.ha || "?"} ha (${usd(l.costo)})` : ""}${xs[0].cultivo ? ` [${xs[0].cultivo}]` : ""} — total ${usd(suma(xs))}`);
          xs.filter(f => !f.esLabor).forEach(f => out.push(`   - ${f.producto}: ${f.dosis ?? "?"}/ha, ${f.total ?? "?"} total × ${usd(f.precio)} = ${usd(f.costo)}`));
        });
        if (grupos.size > 40) out.push(`(y ${grupos.size - 40} labores más: pedí con filtros para ver el resto)`);
      } else {
        const porProd = new Map(); ins.forEach(f => { const e = porProd.get(f.producto) || { costo: 0, total: 0 }; e.costo += f.costo || 0; e.total += f.total || 0; porProd.set(f.producto, e); });
        out.push("Insumos que más pesan: " + [...porProd.entries()].sort((x, y) => y[1].costo - x[1].costo).slice(0, 10).map(([n, e]) => `${n} ${usd(e.costo)} (${Math.round(e.total).toLocaleString("es-AR")})`).join(" · "));
        if (!campo) {
          const porCampo = new Map(); fs.forEach(f => porCampo.set(f.campo, (porCampo.get(f.campo) || 0) + (f.costo || 0)));
          out.push("Por campo: " + [...porCampo.entries()].sort((x, y) => y[1] - x[1]).map(([c, v]) => `${CAMPOS.find(x => x.id === c)?.nombre || c} ${usd(v)}`).join(" · "));
        }
      }
      return out.join("\n");
    },
  },
  {
    name: "lluvias", title: "Lluvias",
    description: "Lluvias registradas por campo (mm). Sirve, por ejemplo, para saber si un residual se activó.",
    inputSchema: S({ campo: txt("Campo (opcional)"), dias: { type: "integer", minimum: 1, maximum: 365, description: "Últimos N días (por defecto 30)" } }),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const campo = a.campo ? buscarCampo(a.campo) : null;
      const desde = new Date(Date.now() - (a.dias || 30) * 864e5).toISOString().slice(0, 10);
      const ll = ((await llamar(lluviasApi)).lluvias || []).filter(l => l.fecha >= desde && (!campo || l.campo === campo.id) && ctx.puedeCampo(l.campo));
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

// ── Chat de la app ("💬 Preguntas"): Claude con las mismas herramientas ──
// POST /api/mcp?chat=1  {historial:[{rol:"usuario"|"claude", texto}], pregunta}  (clave de la app en x-clave)
// → {texto, herramientas:[nombres usados]}. Requiere ANTHROPIC_API_KEY en Vercel.
const MODELO_CHAT = "claude-opus-5-5";
const SISTEMA_CHAT = `${INSTRUCCIONES}
- Estás dentro de la app S-MIX, en la sección Preguntas. Te pueden escribir o hablar (dictado por voz).
- Respondé en texto simple, sin tablas ni markdown pesado: frases cortas y listas con guiones si hace falta, que se puedan leer en voz alta.
- Usá las herramientas para buscar los datos; no inventes números. Si algo no está en los datos, decilo.
- Antes de cargar un monitoreo, resumí lo que vas a guardar y esperá que el usuario confirme en el próximo mensaje.`;
let clienteClaude = null;

// Límite simple por IP (en memoria de cada instancia): evita que alguien gaste la clave de la API en loop
const pedidosPorIp = new Map();
function limitado(req) {
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "?").split(",")[0].trim();
  const ahora = Date.now(), lista = (pedidosPorIp.get(ip) || []).filter(t => ahora - t < 10 * 60e3);
  lista.push(ahora); pedidosPorIp.set(ip, lista);
  return lista.length > 40;   // más de 40 preguntas en 10 minutos
}

async function chat(req, res) {
  const quien = await acceso(req, res);
  if (!quien) return;
  if (limitado(req)) return res.status(429).json({ error: "Demasiadas preguntas seguidas: esperá unos minutos." });
  if (quien.rol === "conector") return res.status(403).json({ error: "Esa clave es sólo para el conector." });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(501).json({ error: "Falta configurar ANTHROPIC_API_KEY en Vercel para usar Preguntas." });
  clienteClaude = clienteClaude || new Anthropic();
  const { historial = [], pregunta = "", voz = false } = req.body || {};
  if (!String(pregunta).trim()) return res.status(400).json({ error: "Falta la pregunta." });
  const campos = quien.rol === "admin" ? ["*"] : (quien.campos || []);
  const ctx = { campos, soloLectura: quien.rol !== "admin", host: req.headers["x-forwarded-host"] || req.headers.host,
    puedeCampo: c => campos.includes("*") || campos.includes(String(c).toUpperCase()) };
  const herramientas = HERRAMIENTAS.filter(h => !(ctx.soloLectura && h.annotations?.readOnlyHint === false));
  const tools = herramientas.map(h => ({ name: h.name, description: h.description, input_schema: h.inputSchema }));
  const hoyTxt = `Hoy es ${fechaLinda(hoy())}.${voz ? " MODO VOZ: la respuesta se va a escuchar en voz alta mientras maneja o recorre: contestá en 2 a 4 frases cortas, sin listas largas ni símbolos; redondeá los números y ofrecé el detalle si lo quiere." : ""}${ctx.soloLectura ? " Este usuario es de sólo lectura: no puede cargar monitoreos." : ""}${campos.includes("*") ? "" : ` Sólo puede ver estos campos: ${campos.join(", ")}.`}`;
  // Historial: sólo texto (las últimas 12 intervenciones) + la pregunta nueva
  const messages = historial.slice(-12).filter(m => String(m.texto || "").trim())
    .map(m => ({ role: m.rol === "claude" ? "assistant" : "user", content: String(m.texto).slice(0, 4000) }));
  while (messages.length && messages[0].role !== "user") messages.shift();
  messages.push({ role: "user", content: String(pregunta).slice(0, 4000) });
  const usadas = [];
  try {
    for (let vuelta = 0; vuelta < 8; vuelta++) {
      const r = await clienteClaude.beta.messages.create({
        model: MODELO_CHAT, max_tokens: 16000,
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
        output_config: { effort: "low" },
        system: [{ type: "text", text: SISTEMA_CHAT, cache_control: { type: "ephemeral" } }, { type: "text", text: hoyTxt }],
        tools, messages,
      });
      if (r.stop_reason === "refusal") return res.status(200).json({ texto: "No puedo responder eso.", herramientas: usadas });
      if (r.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: r.content }); continue; }
      const llamadas = r.content.filter(b => b.type === "tool_use");
      if (r.stop_reason !== "tool_use" || !llamadas.length) {
        const texto = r.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
        return res.status(200).json({ texto: texto || (r.stop_reason === "max_tokens" ? "La respuesta quedó cortada." : "Sin respuesta."), herramientas: usadas });
      }
      messages.push({ role: "assistant", content: r.content });
      const resultados = await Promise.all(llamadas.map(async b => {
        const h = herramientas.find(x => x.name === b.name);
        usadas.push(b.name);
        try {
          if (!h) throw new ErrorUsuario(`No existe la herramienta ${b.name}.`);
          return { type: "tool_result", tool_use_id: b.id, content: await h.run(b.input || {}, ctx) };
        } catch (e) {
          if (!(e instanceof ErrorUsuario)) console.error(e);
          return { type: "tool_result", tool_use_id: b.id, content: e instanceof ErrorUsuario ? e.message : `No se pudo: ${e.message || e}`, is_error: true };
        }
      }));
      messages.push({ role: "user", content: resultados });
    }
    return res.status(200).json({ texto: "Necesité demasiados pasos para responder: probá con una pregunta más puntual.", herramientas: usadas });
  } catch (e) {
    console.error(e);
    if (e instanceof Anthropic.AuthenticationError) return res.status(502).json({ error: "La clave ANTHROPIC_API_KEY no es válida." });
    if (e instanceof Anthropic.RateLimitError) return res.status(429).json({ error: "Demasiadas preguntas seguidas: esperá un momento." });
    if (e instanceof Anthropic.APIError) return res.status(502).json({ error: `Error de Claude (${e.status}): ${e.message}` });
    return res.status(500).json({ error: e.message || String(e) });
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, GET, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-clave, Mcp-Session-Id, Mcp-Protocol-Version");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.query?.chat) {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    return chat(req, res);
  }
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
