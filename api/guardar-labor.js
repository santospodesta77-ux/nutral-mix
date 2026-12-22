// api/guardar-labor.js
// Vercel Serverless Function — recibe una orden de labor desde la app
// y la escribe en la hoja "registro" de la planilla LABORES S-MIX 26-27.
//
// La hoja "registro" es una tabla plana. Columnas (empezando en A):
// A fecha | B productor | C campo | D lote | E campo lote | F productos |
// G dosis | H ha | I total | J precio | K $us totales | L cultivo | M orden | N dosis (FIJA / VARIABLE, siembra y fertilización)
// O principio activo (CASAFE) | P grupo HRAC — sólo en las filas de herbicidas, para el control de rotación y resistencia
//
// M orden: id de la orden de la app. Si la misma orden se guarda otra vez (corregida),
// sus filas se reescriben en el mismo lugar en vez de agregarse de nuevo.
//
// ESTRATEGIA ROBUSTA: en vez de usar append (que puede caer descolocado si
// hay datos dispersos en la hoja), leemos la columna A para encontrar la
// última fila real de la tabla y escribimos con update en posición explícita.

import { google } from "googleapis";
import { claveOk } from "./_clave.js";
import { leerUsuarios } from "./_acceso.js";

const PLANILLA_LABORES = "1JpAA6bCl_uhizVO4jOVBEs34RRlNuAVHKr8kSFRm5ro";
const HOJA = "registro";

const PRECIO_LABOR = {
  "PULVERIZADA TERRESTRE": 6.3,
  "PULVERIZADA AEREA": 6.3,
  "INCORPORADA": 31,
  "VOLEADA": 10,
  "PARATIL": 65,
  "RASTRA": 45,
  "ROLOS": 31.25,
  "SIEMBRA": 48,
  "Mz PP": 60, "Sj PP": 60, "Gr PP": 58, "Sj 2da": 55,
  "Mz Fert": 55, "Gr Fert": 55, "Sj FERT": 60, "Fina fert": 57,
};

const fmtNum = (n, dec = 2) =>
  (n == null || isNaN(n)) ? "" : Number(n).toFixed(dec).replace(".", ",");

function getAuth() {
  const creds = JSON.parse(process.env.GOOGLE_CREDENTIALS);
  return new google.auth.JWT(creds.client_email, null, creds.private_key, [
    "https://www.googleapis.com/auth/spreadsheets",
  ]);
}

// ── Mantenimiento del registro (sólo con la clave de administrador o la del conector) ──
//   GET  ?registro=1                         → { filas: [[A..P], …] } (fila 1 = encabezado)
//   POST {accion:"repreciar", cambios:[{fila, producto, precio, costo}]}
//        → corrige J (precio) y K ($us totales) de esas filas, sólo si la columna F sigue siendo ese producto
async function claveMantenimiento(req) {
  const clave = String(req.headers["x-clave"] || "").trim();
  if (!clave) return false;
  if (process.env.APP_CLAVE && clave === process.env.APP_CLAVE) return true;
  return (await leerUsuarios()).some(u => u.activo && u.clave === clave && u.tipo === "conector");
}

async function mantenimiento(req, res, sheets) {
  if (!(await claveMantenimiento(req))) return res.status(403).json({ error: "Hace falta la clave de administrador o del conector." });
  const r = await sheets.spreadsheets.values.get({ spreadsheetId: PLANILLA_LABORES, range: `${HOJA}!A1:P20000` });
  const filas = r.data.values || [];
  if (req.method === "GET") return res.status(200).json({ filas });
  const cambios = Array.isArray(req.body?.cambios) ? req.body.cambios : [];
  const datos = [], saltados = [];
  for (const c of cambios) {
    const f = Number(c.fila);
    const actual = String(filas[f - 1]?.[5] ?? "").trim();
    if (!(f >= 2) || actual !== String(c.producto).trim() || !(Number(c.precio) >= 0)) { saltados.push({ fila: f, esperado: c.producto, actual }); continue; }
    datos.push({ range: `${HOJA}!J${f}:K${f}`, values: [[fmtNum(Number(c.precio), 3).replace(/0$/, ""), fmtNum(Number(c.costo), 1)]] });
  }
  for (let i = 0; i < datos.length; i += 500)
    await sheets.spreadsheets.values.batchUpdate({ spreadsheetId: PLANILLA_LABORES, requestBody: { valueInputOption: "USER_ENTERED", data: datos.slice(i, i + 500) } });
  return res.status(200).json({ ok: true, aplicados: datos.length, saltados });
}

// ── Análisis pre-campaña (pestaña del lote en la app, src/precampana.js) ──
//   GET ?precampana=1 → { filas: [{fecha, productor, campo, lote, producto, dosis, ha, total, precio, costo, cultivo, esLabor}] }
// Lo ven el administrador y los accesos de solo lectura (claveOk). Va acá y no en un archivo nuevo de api/
// para no sumar otra función de Vercel.
let precampanaCache = null;
async function registroPrecampana() {
  if (precampanaCache && Date.now() - precampanaCache.t < 2 * 60e3) return precampanaCache.d;
  const sheets = google.sheets({ version: "v4", auth: getAuth() });
  const r = await sheets.spreadsheets.values.get({ spreadsheetId: PLANILLA_LABORES, range: `${HOJA}!A2:L20000` });
  const num = v => { const t = String(v ?? "").trim(); if (!t) return null; const x = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t); return isNaN(x) ? null : x; };
  const fecha = v => { const m = String(v || "").match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : ""; };
  const filas = (r.data.values || []).filter(f => f[0] && f[5] && fecha(f[0])).map(f => ({
    fecha: fecha(f[0]), productor: String(f[1] || "").trim(), campo: String(f[2] || "").trim().toUpperCase(),
    lote: String(f[3] || "").trim().replace(/,0+$/, ""), producto: String(f[5] || "").trim(),
    dosis: num(f[6]), ha: num(f[7]), total: num(f[8]), precio: num(f[9]), costo: num(f[10]),
    cultivo: String(f[11] || "").trim().toUpperCase(), esLabor: !String(f[6] || "").trim(),
  }));
  const d = { filas, leido: new Date().toISOString() };
  precampanaCache = { t: Date.now(), d };
  return d;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-clave");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.query?.registro || req.body?.accion === "repreciar") {
    try { return await mantenimiento(req, res, google.sheets({ version: "v4", auth: getAuth() })); }
    catch (e) { console.error(e); return res.status(500).json({ error: e.message || String(e) }); }
  }
  if (!(await claveOk(req, res))) return;
  if (req.method === "GET" && req.query?.precampana) {
    try { return res.status(200).json(await registroPrecampana()); }
    catch (e) { console.error(e); return res.status(500).json({ error: e.message || String(e) }); }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const orden = req.body;
    if (!orden || !orden.fecha || !orden.productor || !Array.isArray(orden.tratamientos)) {
      return res.status(400).json({ error: "Faltan datos: fecha, productor o tratamientos." });
    }

    const [y, m, d] = orden.fecha.split("-");
    const fechaAR = `${d}/${m}/${y}`;
    const tipo = orden.tipoLabor || "PULVERIZADA TERRESTRE";
    const precioLabor = PRECIO_LABOR[tipo] ?? 6.3;

    const idOrden = String(orden.id || "").replace(/[^\w-]/g, "").slice(0, 60);
    const filas = [];
    for (const trat of orden.tratamientos) {
      const cultivo = trat.cultivo || "";
      const productos = (trat.productos || []).filter(p => p.n && p.d > 0);
      if (productos.length === 0) continue;

      for (const lote of (trat.lotes || [])) {
        const campo = lote.campo;
        const loteId = lote.lote;
        const ha = Number(lote.ha) || 0;
        const campoLote = `${campo} ${loteId}`;
        // Siembra / fertilización: si el lote va con prescripción, la dosis de cada producto puede ser la promedio del lote
        const tipoDosis = typeof lote.variable === "boolean" ? (lote.variable ? "VARIABLE" : "FIJA") : "";
        const dosisDe = p => { const v = Number(lote.dosis?.[p.n]); return v > 0 ? v : p.d; };

        filas.push([
          fechaAR, orden.productor, campo, loteId, campoLote,
          tipo, "", fmtNum(ha, 1), "", fmtNum(precioLabor, 2),
          fmtNum(ha * precioLabor, 1), cultivo, idOrden, tipoDosis, "", "",
        ]);
        for (const p of productos) {
          const dosis = dosisDe(p);
          const total = dosis * ha;
          const costo = total * (p.p || 0);
          filas.push([
            fechaAR, orden.productor, campo, loteId, campoLote,
            p.n, fmtNum(dosis, 3), fmtNum(ha, 1), fmtNum(total, 2),
            fmtNum(p.p, 2), fmtNum(costo, 1), cultivo, idOrden, tipoDosis,
            String(p.pa || "").slice(0, 120), String(p.hrac || "").slice(0, 20),
          ]);
        }
      }
    }

    if (filas.length === 0) {
      return res.status(400).json({ error: "No hay tratamientos con productos y lotes para guardar." });
    }

    const auth = getAuth();
    const sheets = google.sheets({ version: "v4", auth });

    // 1) Columnas A y M: la última fila real de la tabla y las filas que ya tiene esta orden
    const [colA, colM] = await Promise.all([
      sheets.spreadsheets.values.get({ spreadsheetId: PLANILLA_LABORES, range: `${HOJA}!A:A` }),
      sheets.spreadsheets.values.get({ spreadsheetId: PLANILLA_LABORES, range: `${HOJA}!M:M` }),
    ]);
    const valoresA = colA.data.values || [];
    let ultimaFila = 0;
    for (let i = valoresA.length - 1; i >= 0; i--) {
      const celda = (valoresA[i] && valoresA[i][0] != null) ? String(valoresA[i][0]).trim() : "";
      if (celda !== "") { ultimaFila = i + 1; break; }
    }
    const previas = [];   // números de fila (1 = primera) donde ya está esta orden
    if (idOrden) (colM.data.values || []).forEach((v, i) => { if (i > 0 && String(v?.[0] || "").trim() === idOrden) previas.push(i + 1); });

    // 2) Si la orden ya estaba: se sacan sus filas viejas y las nuevas van en ese mismo lugar
    let filaInicio = ultimaFila + 1;
    const meta = await sheets.spreadsheets.get({ spreadsheetId: PLANILLA_LABORES, fields: "sheets(properties(sheetId,title,gridProperties(rowCount)))" });
    const hoja = meta.data.sheets.find(h => h.properties.title === HOJA).properties;
    const sheetId = hoja.sheetId;
    if (previas.length) {
      filaInicio = previas[0];
      const pedidos = previas.slice().sort((x, y) => y - x).map(f => ({
        deleteDimension: { range: { sheetId, dimension: "ROWS", startIndex: f - 1, endIndex: f } },
      }));
      pedidos.push({ insertDimension: { range: { sheetId, dimension: "ROWS", startIndex: filaInicio - 1, endIndex: filaInicio - 1 + filas.length }, inheritFromBefore: filaInicio > 2 } });
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: PLANILLA_LABORES, requestBody: { requests: pedidos } });
    }
    // Títulos de las columnas nuevas (M orden, N dosis fija/variable)
    if (idOrden) await sheets.spreadsheets.values.update({ spreadsheetId: PLANILLA_LABORES, range: `${HOJA}!M1:P1`, valueInputOption: "RAW", requestBody: { values: [["orden", "dosis", "principio activo", "HRAC"]] } });
    const filaFin = filaInicio + filas.length - 1;
    const rango = `${HOJA}!A${filaInicio}:P${filaFin}`;
    // La hoja tiene un máximo de filas: si no alcanzan, se agregan (con margen, para no hacerlo en cada guardado)
    const filasHoja = (hoja.gridProperties?.rowCount || 0) + (previas.length ? filas.length - previas.length : 0);
    if (filaFin > filasHoja) {
      await sheets.spreadsheets.batchUpdate({ spreadsheetId: PLANILLA_LABORES, requestBody: { requests: [
        { appendDimension: { sheetId, dimension: "ROWS", length: filaFin - filasHoja + 500 } },
      ] } });
    }

    // 3) Escribir con update en posición explícita
    await sheets.spreadsheets.values.update({
      spreadsheetId: PLANILLA_LABORES,
      range: rango,
      valueInputOption: "USER_ENTERED",
      requestBody: { values: filas },
    });

    return res.status(200).json({
      ok: true,
      filasEscritas: filas.length,
      filaInicio,
      reemplazadas: previas.length,
      mensaje: previas.length
        ? `Orden corregida: se reemplazaron sus ${previas.length} filas por ${filas.length} (desde la fila ${filaInicio}).`
        : `Se guardaron ${filas.length} filas en la planilla (desde la fila ${filaInicio}).`,
    });
  } catch (err) {
    console.error("Error guardando labor:", err);
    return res.status(500).json({ error: err.message || "Error interno" });
  }
}
