// api/yo.js
// Vercel Serverless Function — dice con qué acceso entra la app: administrador o encargado de campo
// (y en ese caso su nombre y sus campos). La app lo usa para mostrar la versión completa o la reducida.
// Al administrador le pasa también la lista de accesos (sin las claves), para el "Ver como…".
//
// Además (sólo administrador) maneja el botón "Actualizar datos" de la app, que corre el pipeline
// (repo smix-datos-pipeline, workflow actualizar-datos.yml) sin esperar a la corrida programada:
//   GET  ?pipeline=1                         → { corrida: {estado, resultado, inicio, fin, url} | null }
//   POST {accion:"actualizar-datos", forzar} → lanza la corrida
// Requiere la env GITHUB_TOKEN_PIPELINE: token de GitHub con permiso "Actions: read and write" sobre smix-datos-pipeline.
// (Va acá y no en un archivo aparte porque el plan de Vercel admite 12 funciones.)
import { acceso, leerUsuarios } from "./_acceso.js";

const PIPELINE = "santospodesta77-ux/smix-datos-pipeline";
const WORKFLOW = "actualizar-datos.yml";

async function github(ruta, opciones = {}) {
  const token = process.env.GITHUB_TOKEN_PIPELINE;
  if (!token) throw Object.assign(new Error("Falta configurar GITHUB_TOKEN_PIPELINE en Vercel (token de GitHub con permiso Actions sobre smix-datos-pipeline)."), { status: 501 });
  const r = await fetch(`https://api.github.com/repos/${PIPELINE}${ruta}`, { ...opciones, signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "s-mix-app", ...(opciones.headers || {}) } });
  if (!r.ok) {
    const txt = await r.text();
    const ayuda = r.status === 401 ? " (el token está vencido o es incorrecto)" : r.status === 403 || r.status === 404 ? " (el token no tiene permiso de Actions sobre smix-datos-pipeline)" : "";
    throw Object.assign(new Error(`GitHub respondió ${r.status}${ayuda}: ${txt.slice(0, 200)}`), { status: 502 });
  }
  return r.status === 204 ? null : r.json();
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-clave");
  if (req.method === "OPTIONS") return res.status(200).end();
  const quien = await acceso(req, res);
  if (!quien) return;

  const pipeline = req.method === "POST" || req.query?.pipeline;
  if (pipeline) {
    if (quien.rol !== "admin") return res.status(403).json({ error: "Sólo el administrador puede actualizar los datos." });
    try {
      if (req.method === "POST") {
        if ((req.body || {}).accion !== "actualizar-datos") return res.status(400).json({ error: "Acción desconocida." });
        // ¿ya hay una corrida en marcha? No se lanza otra encima
        const enCurso = (await github(`/actions/workflows/${WORKFLOW}/runs?per_page=5`)).workflow_runs?.find(r => r.status !== "completed");
        if (!enCurso) await github(`/actions/workflows/${WORKFLOW}/dispatches`, { method: "POST",
          body: JSON.stringify({ ref: "main", inputs: { forzar: !!req.body.forzar } }) });
        return res.status(200).json({ ok: true, yaCorria: !!enCurso });
      }
      const run = (await github(`/actions/workflows/${WORKFLOW}/runs?per_page=1`)).workflow_runs?.[0];
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ corrida: run ? { id: run.id, estado: run.status, resultado: run.conclusion, inicio: run.run_started_at || run.created_at,
        fin: run.status === "completed" ? run.updated_at : null, url: run.html_url, manual: run.event === "workflow_dispatch" } : null });
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message });
    }
  }

  if (quien.rol !== "admin") return res.status(200).json(quien);
  const usuarios = (await leerUsuarios()).filter(u => u.activo && u.rol !== "conector").map(u => ({ nombre: u.nombre, campos: u.campos, rol: u.rol }));
  return res.status(200).json({ ...quien, usuarios });
}
