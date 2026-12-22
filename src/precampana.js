// Análisis pre-campaña 2026/27 por lote.
// Sale de la hoja "registro" de la planilla LABORES S-MIX 26-27 (vía /api/guardar-labor?precampana=1)
// y de los monitoreos de la app (plantas logradas / semillas sembradas → coeficiente de logro).
//
// Por lote junta:
//   - gasto acumulado en U$S y U$S/ha, separado en labores, semilla, fertilizante y fitosanitarios;
//   - los insumos usados, con la dosis promedio por ha del lote y lo que cuesta cada uno;
//   - la siembra: fecha, híbrido o variedad, densidad;
//   - el coeficiente de logro: plantas logradas ÷ semillas sembradas, del último monitoreo con recuento.
//
// U$S/ha = gasto asignado al lote ÷ hectáreas del lote en el mapa (igual que la planilla MARGENES).
// Una fila de la planilla que nombra varios lotes ("2,4 y 5") se reparte entre ellos según sus hectáreas.

// Las pulverizaciones (fitosanitarios y su labor) cuentan desde el 1 de julio: lo anterior es de la campaña 25/26.
// Siembras y fertilizaciones de la fina 2026 hechas antes (ej. centeno de mayo) sí cuentan.
export const DESDE_PULVERIZACIONES = "2026-07-01";

export const SEMILLAS_POR_BOLSA_PC = { MAIZ: 80000, GIRASOL: 180000, SORGO: 200000 };

const ES_LABOR = /^(PULVERIZADA|INCORPORADA|VOLEADA|PARATIL|RASTRA|ROLOS|SIEMBRA|FINA FERT|MZ PP|SJ PP|GR PP|SJ 2DA|MZ FERT|GR FERT|SJ FERT|COSECHA|FLETE|DESMALEZ)/i;
const ES_FERT = /UREA|\bMAP\b|\bDAP\b|NITRO|NUTRI|SAUSOR|SOLMIX|\bUAN\b|FOSFAT|SULFATO|TIOSULF|SJ NUTRIEN|MICROESSENTIALS|\bSPS\b|\bSPT\b|YESO/i;
const ES_SEMILLA = /PROPI[AO]\b|SEMILLA|^DK ?\d|^DM ?\d|^SYN\b|^SUN ?\d|SUPRA|^SORGO|^ADV ?\d|^NS ?\d|^AX ?\d|^P\d{4}|^LT ?\d|^NK ?\d|^KS ?\d|^ACA ?\d|PARAISO|AGUARA/i;
const ES_INSECTICIDA = /FIPRONIL|AMPLIGO|CORAGEN|CLORANTRANILIPROL|LAMBDA|KARATE|CIPERMETRINA|CLORPIRIFOS|IMIDACLOPRID|TIAMETOXAM|BIFENTRIN|ABAMECTINA|LUFENURON|NOVALURON|SPINETORAM|ACEFATO|BELT|INTREPID/i;
const ES_FUNGICIDA = /AZOXI|PROTIOCONAZOL|TEBUCONAZOL|PIRACLOSTROBIN|TRIFLOXI|EPOXICONAZOL|CIPROCONAZOL|MANCOZEB|FLUXAPIROXAD|ORQUESTA|MIRAVIS|AMISTAR|CRIPTON|ELATUS|SPHERE/i;

export const CATEGORIAS_PC = {
  labor:  { txt: "Labores",        color: "#5D4037" },
  semilla:{ txt: "Semilla",        color: "#7A4E12" },
  fert:   { txt: "Fertilizante",   color: "#0D47A1" },
  fito:   { txt: "Fitosanitarios", color: "#2E7D32" },
};

export function categoriaPC(f, catDe = () => null) {
  if (f.esLabor || ES_LABOR.test(f.producto)) return "labor";
  const cat = catDe(f.producto);
  if (cat === "FERT" || ES_FERT.test(f.producto)) return "fert";
  if (cat === "SEM" || ES_SEMILLA.test(f.producto)) return "semilla";
  return "fito";
}
export const subtipoFito = n => ES_INSECTICIDA.test(n) ? "insecticida" : ES_FUNGICIDA.test(n) ? "fungicida" : "herbicida / coadyuvante";

const especieSemilla = (n, cultivo) => {
  const t = String(n || "").toUpperCase();
  if (/^DK|^AX|^P\d{4}|^LT|^NK|^KS|MAIZ|SUPRA/.test(t) && !/SORGO/.test(t)) return "MAIZ";
  if (/^SYN|^SUN|^ADV|GIRASOL|PARAISO|AGUARA|^ACA/.test(t)) return "GIRASOL";
  if (/SORGO/.test(t)) return "SORGO";
  const c = String(cultivo || "").toUpperCase();
  if (/PROPI|^DM|^NS|SOJA|TRIGO|CEBADA|CENTENO|AVENA/.test(t)) return "GRANEL";
  return SEMILLAS_POR_BOLSA_PC[c.replace(/\s*\d+$/, "")] ? c.replace(/\s*\d+$/, "") : "GRANEL";
};

// filas: [{fecha:"AAAA-MM-DD", productor, campo, lote, producto, dosis, ha, total, precio, costo, cultivo, esLabor}]
// lote: {id, ha}
// apunta(ref, lote): ¿la referencia de la planilla nombra este lote? (ver apuntaPC)
// parte(fila): fracción del costo de la fila que le toca a este lote (1 si la fila es sólo de este lote)
// monitoreos: los de la app, de este lote, más nuevos primero ({fecha, plantasHa, sembradasHa, logro, cultivo})
// Nombre del cultivo tal como lo agrupa el análisis: "VICIA CON TRITICALE" = "VICIA Y TRITICALE", "MAIZ 2" = "MAIZ"
export const cultivoPC = c => String(c || "").toUpperCase().replace(/\s+CON\s+/g, " Y ").replace(/\s*\b(2|2DA|T)\s*$/, "").replace(/\s+/g, " ").trim() || "SIN CULTIVO";
const ES_FINA = /^(CEBADA|TRIGO|AVENA|CENTENO|VICIA|VERDEO|COBERTURA|TRITICALE|CENTENO)/;

// Suma un conjunto de filas: gasto por rubro, insumos y labores. ha = las del lote en el mapa.
function resumir(rows, { ha, parte, catDe }) {
  const cat = { labor: 0, semilla: 0, fert: 0, fito: 0 };
  const insumos = new Map(), labores = new Map(), sinPrecio = new Set(), haDistintas = new Set();
  let total = 0;
  rows.forEach(f => {
    // Si la planilla le pone al lote más ha que el mapa, vale el U$S/ha de la fila sobre las ha del mapa
    const sobra = parte(f) === 1 && f.ha && ha && f.ha > ha * 1.15;
    const p = parte(f) * (sobra ? ha / f.ha : 1);
    const costo = (f.costo || 0) * p;
    const c = categoriaPC(f, catDe);
    cat[c] += costo; total += costo;
    if (sobra) haDistintas.add(f.ha);
    if (c === "labor") {
      const e = labores.get(f.producto) || { n: f.producto, veces: 0, costo: 0, fechas: [] };
      e.veces++; e.costo += costo; e.fechas.push(f.fecha); labores.set(f.producto, e);
    } else {
      const e = insumos.get(f.producto) || { n: f.producto, cat: c, cantidad: 0, costo: 0, veces: 0, fechas: [], precio: null, sub: c === "fito" ? subtipoFito(f.producto) : "" };
      e.cantidad += (f.total != null ? f.total : (f.dosis || 0) * (f.ha || 0)) * p;
      e.costo += costo; e.veces++; e.fechas.push(f.fecha);
      if (f.precio) e.precio = f.precio;
      insumos.set(f.producto, e);
      if (!f.precio && !f.costo) sinPrecio.add(f.producto);
    }
  });
  const ordenar = xs => [...xs.values()].sort((a, b) => b.costo - a.costo);
  return {
    total, usdHa: ha ? total / ha : null, cat,
    insumos: ordenar(insumos).map(e => ({ ...e, dosisHa: ha ? e.cantidad / ha : null, usdHa: ha ? e.costo / ha : null, fechas: [...new Set(e.fechas)].sort() })),
    labores: ordenar(labores).map(e => ({ ...e, usdHa: ha ? e.costo / ha : null, fechas: [...new Set(e.fechas)].sort() })),
    sinPrecio: [...sinPrecio], haDistintas: [...haDistintas], filas: rows.length,
  };
}

export function analizarLote({ filas, campoId, lote, apunta, parte = () => 1, monitoreos = [], catDe }) {
  const mias = filas.filter(f => f.campo === campoId && apunta(f.lote, lote)
    && !(f.fecha < DESDE_PULVERIZACIONES && (/^PULVERIZADA/i.test(f.producto) || categoriaPC(f, catDe) === "fito")));
  const ha = Number(lote.ha) || Math.max(0, ...mias.map(f => f.ha || 0)) || 0;
  const opts = { ha, parte, catDe };

  // Siembras: la fila de semilla de cada cultivo; la última si hubo resiembra
  const siembras = [];
  mias.filter(f => categoriaPC(f, catDe) === "semilla").sort((a, b) => b.fecha.localeCompare(a.fecha)).forEach(f => {
    const cv = cultivoPC(f.cultivo);
    if (siembras.some(s => s.cultivo === cv)) return;
    const porBolsa = SEMILLAS_POR_BOLSA_PC[especieSemilla(f.producto, cv)] || null;
    siembras.push({ cultivo: cv, fecha: f.fecha, material: f.producto, dosis: f.dosis,
      unidad: porBolsa ? "bolsas/ha" : "kg/ha", sembradasHa: porBolsa && f.dosis ? Math.round(f.dosis * porBolsa) : null });
  });
  mias.filter(f => /^SIEMBRA/i.test(f.producto)).forEach(f => {   // fila SIEMBRA sin la semilla cargada
    const cv = cultivoPC(f.cultivo);
    if (!siembras.some(s => s.cultivo === cv)) siembras.push({ cultivo: cv, fecha: f.fecha, material: "", dosis: null, unidad: "", sembradasHa: null, sinSemilla: true });
  });
  siembras.sort((a, b) => a.fecha.localeCompare(b.fecha));

  // Coeficiente de logro de un cultivo: último monitoreo con plantas contadas de ese cultivo
  const logroDe = cv => {
    const m = monitoreos.find(x => Number(x.plantasHa) > 0 && (!cv || cultivoPC(x.cultivo) === cv));
    if (!m) return null;
    const s = siembras.find(x => x.cultivo === cultivoPC(m.cultivo)) || (cv ? null : siembras[siembras.length - 1]);
    const sembradas = Number(m.sembradasHa) || s?.sembradasHa || null;
    return { fecha: m.fecha, plantasHa: Number(m.plantasHa), sembradasHa: sembradas,
      coef: sembradas ? Number(m.plantasHa) / sembradas : null, deMonitoreo: !!Number(m.sembradasHa) };
  };

  // Doble cultivo: cada cultivo con su propio gasto, según la columna "cultivo" de la planilla.
  // Va primero la fina (o el de primera) y después el de segunda.
  const grupos = new Map();
  mias.forEach(f => { const cv = cultivoPC(f.cultivo); (grupos.get(cv) || grupos.set(cv, []).get(cv)).push(f); });
  const cultivos = [...grupos.entries()].map(([cv, rows]) => {
    const s = siembras.find(x => x.cultivo === cv) || null;
    return { cultivo: cv, ...resumir(rows, opts), siembra: s, logro: logroDe(cv),
      desde: s?.fecha || rows.map(f => f.fecha).sort()[0] };
  }).sort((a, b) => (ES_FINA.test(b.cultivo) - ES_FINA.test(a.cultivo)) || String(a.desde).localeCompare(String(b.desde)));
  const porCultivo = Object.fromEntries(cultivos.map(c => [c.cultivo, c.total]));

  return {
    ha, ...resumir(mias, opts), porCultivo, cultivos,
    productores: [...new Set(mias.map(f => f.productor).filter(Boolean))],
    siembras, logro: logroDe(null), ultimaFecha: mias.map(f => f.fecha).sort().pop() || null,
  };
}
// Matcheo de la planilla con los lotes del mapa, sobre el de la app (refApuntaALote):
//  - prueba con el id y con el nombre del lote ("L2" es el lote 2 de La María Oliva);
//  - partes de un lote cuentan para el lote: "1 cabecera", "26 sin cabecera", "10 sector 2", "9 parcela 3", "7 franja maiz";
//  - si no, la referencia como comienzo del nombre: "10" → 10E y 10O (se reparte por ha), "13C" → 13CH.
const sinParte = r => String(r || "").replace(/\b(sin\s+)?cabecera\b/ig, " ").replace(/\bsector\s*\d+/ig, " ").replace(/\bparcela\s*\d+/ig, " ")
  .replace(/\bfranja\s+[a-z].*$/i, " ").replace(/\s+/g, " ").trim();
const limpio = r => String(r || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
export function apuntaPC(base, lotesDelCampo) {
  const directo = (ref, l) => base(ref, l.id) || (l.label != null && base(ref, l.label));
  return (ref, l) => {
    if (directo(ref, l)) return true;
    const r2 = sinParte(ref);
    if (r2 && r2 !== String(ref).trim() && directo(r2, l)) return true;
    // ¿algún lote del campo la toma directo? entonces no es de este por prefijo
    const r = r2 || ref;
    if (lotesDelCampo.some(x => directo(r, x))) return false;
    const pre = limpio(r);
    return !!pre && /^\d/.test(pre) && limpio(l.id).startsWith(pre) && limpio(l.id) !== pre;
  };
}
const baseCvPC = c => String(c || "").toUpperCase().replace(/\s*\d+$/, "").trim();
