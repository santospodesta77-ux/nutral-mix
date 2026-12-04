// api/casafe.js
// Vercel Serverless Function — Guía CASAFE (todas las categorías, versión compacta para la app).
//
// La base NO está en el repositorio (es público): vive en el Drive de Santos
// ("casafe_guia_smix_app.json", todas las categorías) compartido como lector con la cuenta de servicio.
// Se lee una vez y queda en memoria del servidor un rato.
//
// GET → la base: { v, meta, hrac, oc, pa, rec, mz, rot, comp, marcas }
//   pa: principios activos {id, n, h:[grupos HRAC], mo, cq, uso, car, fito, res}
//   rec: recomendaciones {id, pa, cv, var, dosis, rg:[min,max,u]|null, mom, car, mz:[índices de mz]}
//   mz: malezas [[nombre común, nombre científico], …]
//   rot: restricciones de rotación {pa, cv (cultivo siguiente), dias, plazos, tipo, txt}
//   comp: compatibilidad {pa, txt, adv, alc, jarra} · marcas {pa, m, emp, sen, f, c, cl, oc} · oc: orden de carga
//
// Datos al solo efecto enunciativo: validar siempre contra el marbete SENASA del producto.
import { google } from "googleapis";
import { claveOk } from "./_clave.js";

const ARCHIVO = process.env.DRIVE_CASAFE_FILE || "1NxmhnNJhjFT-9SEjoiR292Wl8SURX5CY";
const CACHE_MS = 30 * 60 * 1000;
let cache = null; // { t, datos }

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-clave");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (!(await claveOk(req, res))) return;
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  try {
    if (!cache || Date.now() - cache.t > CACHE_MS) {
      const creds = JSON.parse(process.env.GOOGLE_CREDENTIALS);
      const auth = new google.auth.JWT(creds.client_email, null, creds.private_key, ["https://www.googleapis.com/auth/drive.readonly"]);
      const drive = google.drive({ version: "v3", auth });
      const r = await drive.files.get({ fileId: ARCHIVO, alt: "media", supportsAllDrives: true }, { responseType: "text" });
      const datos = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
      cache = { t: Date.now(), datos };
    }
    res.setHeader("Cache-Control", "private, max-age=1800");
    return res.status(200).json(cache.datos);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: `No se pudo leer la base CASAFE: ${e.message || e}` });
  }
}
