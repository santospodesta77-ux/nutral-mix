// src/casafe.js — lógica de la base de herbicidas CASAFE (sin React).
// La base llega de /api/casafe (vive en el Drive, no en el repo). Ver api/casafe.js para su forma.
// Todo lo que sale de acá son AVISOS: los datos son enunciativos y siempre manda el marbete SENASA.

const sinTildes = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "");
export const normC = s => sinTildes(s).toUpperCase().replace(/\s+/g, " ").trim();

// ── Producto del catálogo → principios activos CASAFE (ids) ──────────────
// Primero marcas sin el activo en el nombre, después el activo escrito en el nombre.
// Lo que el usuario asigna en Precios (precios.activos[producto]) pisa a esto.
const ALIAS_PA = [
  [/CONTROLMAX|ROUNDUP|TOUCHDOWN|SULFOSATO|PANZER|GLIFOSATO|GLYPHOSATE/, ["254"]],
  [/ENLIST|COLINA/, ["941"]],
  [/2[ ,.-]*4[ -]*DB|VENCEWEED/, ["4"]],
  [/VOLERIS|\bLV\b.*2[ ,.-]*4|2[ ,.-]*4.*\bLV\b|ETILH?EXIL/, ["992"]],
  [/2[ ,.-]*4[ -]*D.*(97|ESTER|ÉSTER)|HERBIFEN/, ["943"]],
  [/POWERSPRAY|POWERSRAY|2[ ,.-]*4[ -]*D(?!B)/, ["1010"]],
  [/ACURON UNO|BORJA(?! PACK)|BICICLOPIRONA/, ["922"]],
  [/ADENGO/, ["766"]],
  [/^(?!.*(\+|TIAMET|LUFEN|CLORANT|AMPLIGO|ENGEO|AGNEO|ARIETE|TIALOXIN)).*\bLAMBDA\b/, ["287"]],   // lambdacialotrina sola
  [/AXIAL/, ["623"]],
  [/BRUCIA|TOLPIRALATE/, ["972"]],
  [/CONVEY|TOPRAMEZONE/, ["661"]],
  [/EDDUS/, ["939"]],
  [/FIERCE/, ["974"]],
  [/FINESSE/, ["471"]],
  [/FLUMETSUL|ELEVATE|PREVISOR/, ["213"]],
  [/HEAT|SAF[LI]UFENACIL/, ["734"]],
  [/HUCK|LACTOFEN/, ["286"]],
  [/LAUDIS|TEMBOTRIONE/, ["996"]],
  [/LIGATE/, ["822"]],
  [/LONTREL|CLOPYRALID|CLOPIRALID/, ["104"]],
  [/PERCUTOR/, ["864"]],
  [/PIXXARO/, ["1000"]],
  [/SHARK|CARFENTRAZON/, ["87"]],
  [/STAGGER|PIRAFLUFEN/, ["589"]],
  [/TEXARO/, ["930"]],
  [/WINGER|PIROXASULF/, ["952"]],
  [/CLEARSOL DF|IMATRON|IMAZAPIR\b/, ["271"]],
  [/CLEARSOL/, ["756"]],
  [/MAYORAL/, ["270"]],
  [/MATENO/, ["1029"]],
  [/\bEQUIP\b/, ["244"]],
  [/HUSSAR/, ["902"]],
  [/PUMA/, ["938"]],
  [/LATIUM|CLETODIM/, ["100"]],
  [/BRODAL|PELICAN|TUKEN|DIFLUFEN|INSUAGRO/, ["160"]],
  [/MERLIN/, ["980"]],
  [/PRODIGIO|ACLONIFEN/, ["23"]],
  [/SENCOREX DUO/, ["912"]],
  [/SENCOREX|METRIBUZIN/, ["314"]],
  [/ATRAZINA|GESAPRIM|GOTEN/, ["36"]],
  [/TERBUTILAZINA|KORITSU|TERBYNE/, ["434"]],
  [/HARNESS|ACETOCLOR/, ["14"]],
  [/S[ -]*METOLACL|DUAL GOLD|STRIM|ESE LACLORO/, ["410"]],
  [/METOLACLOR/, ["572"]],
  [/DICAMBA|DURANOR|BANVEL/, ["144"]],
  [/FLUROXIPIR|STARANE/, ["222"]],
  [/FLUROCLORIDONA|FLUOROCLORIDONA|RAINBOW|TALIS|RACER/, ["221"]],
  [/FLUMIOXAZIN|SUMISOYA|NYAMBI|ESPUELA|GEMMIT|FLOWZIN|OXALIS|AGROXAZIN/, ["217"]],
  [/SULFENTRAZON|CAPAZ|SHUTDOWN|ENELAN|MILENIAL|AUTHORITY/, ["421"]],
  [/FOMESAFEN|ADOC|FLEX\b/, ["243"]],
  [/HALOXIFOP|GALANT/, ["261"]],
  [/GLUFOSINATO/, ["257"]],
  [/PARAQUAT|GRAMOXONE/, ["366"]],
  [/DIQUAT/, ["170"]],
  [/PICLORAM|TORDON/, ["373"]],
  [/TRIFLURALINA/, ["461"]],
  [/METSULFURON|\bALLY\b/, ["315"]],
  [/CLORIMURON|CLASSIC/, ["110"]],
  [/IMAZETAPIR|PIVOT|INITIOS/, ["275"]],
  [/DICLOSULAM|RIDOF|SPIDER/, ["151"]],
  [/MESOTRION|CALLISTO/, ["300"]],
  [/ISOXAFLUTOL/, ["283"]],
  [/BENTAZON|BASAGRAN/, ["51"]],
  [/NICOSULFURON/, ["350"]],
  [/PENDIMETALIN/, ["370"]],
  [/MCPA/, ["296"]],
  [/IMAZAPIC/, ["269"]],
  [/IMAZAMOX/, ["268"]],
  [/HALAUXIFEN/, ["1025"]],
  [/QUIZALOFOP/, ["406"]],
  [/FLUAZIFOP/, ["207"]],
  [/PROSULFURON/, ["398"]],
  [/TRIASULFURON/, ["450"]],
];
// Si no hay alias: por marca de CASAFE o por los activos escritos en el nombre (sirve para insecticidas y fungicidas)
let ixActual = null;
const memoAuto = new Map();
const PALABRAS_VACIAS = new Set(["PACK","GOLD","PLUS","SUPER","MAX","TOTAL","ULTRA","EXTRA","PREMIUM","FORTE","NEW","ADAMA","ESSENTIALS","FLO","DUO","TOP","PRO"]);
const clavesActivo = nombre => normC(nombre).split(" + ").map(a => a.replace(/^(SAL(ES)?|ESTER) /, "").split(/[ ,-]+/).find(w => w.length >= 5 && !/^(SALES?|ESTER|METIL|ETIL|SODIO|POTASIO|AMONIO|SODICA|MICRO)$/.test(w))).filter(Boolean);
function paAuto(nombre){
  const ix = ixActual; if(!ix) return [];
  const n = normC(nombre); if(memoAuto.has(n)) return memoAuto.get(n);
  let res = [];
  // 1) marca: el nombre comercial completo, o su primera palabra si es distintiva
  const marca = ix.db.marcas.find(m => { const mm = normC(m.m); const w = mm.split(" ")[0];
    return (mm.length >= 4 && n.includes(mm)) || (w.length >= 5 && !PALABRAS_VACIAS.has(w) && new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "")}\\b`).test(n)); });
  if(marca) res = [marca.pa];
  else {
    // 2) activos: el principio activo con más componentes que aparecen todos en el nombre
    let mejor = null;
    ix.db.pa.forEach(p => { const ks = clavesActivo(p.n); if(!ks.length || !ks.every(k => n.includes(k))) return;
      if(!mejor || ks.length > mejor.k) mejor = {id: p.id, k: ks.length}; });
    if(mejor) res = [mejor.id];
  }
  memoAuto.set(n, res); return res;
}
export const paSugerido = nombre => { const n = normC(nombre); const a = ALIAS_PA.find(([re]) => re.test(n)); if(a) return a[1];
  return /^COAD|CORRECTOR|SECUESTRANTE|ACEITE|SEMILLA|PROPI[OA]$/.test(n) ? [] : paAuto(nombre); };
// asignados: precios.activos ({producto: [ids]}); [] asignado = "no es herbicida / sin activo"
export const paDe = (nombre, asignados = {}) => {
  const k = Object.keys(asignados).find(x => normC(x) === normC(nombre));
  return k ? asignados[k] : paSugerido(nombre);
};

// ── Cultivos de la app → cultivos CASAFE ──────────────────────────────
const CV_APP_A_CASAFE = {
  MAIZ:["MAIZ"], SOJA:["SOJA"], GIRASOL:["GIRASOL"], SORGO:["SORGO"], MANI:["MANI"],
  TRIGO:["TRIGO","CEREALES DE INVIERNO"], CEBADA:["CEBADA","CEREALES DE INVIERNO"], AVENA:["AVENA","CEREALES DE INVIERNO"],
  CENTENO:["CENTENO","CEREALES DE INVIERNO"], VERDEO:["AVENA","CENTENO","CEREALES DE INVIERNO"],
  COBERTURA:["CENTENO","AVENA","CEREALES DE INVIERNO"], PASTURA:["PASTURAS","ALFALFA"], AGROPIRO:["PASTURAS"],
  ALFALFA:["ALFALFA"], MIJO:["MIJO"], COLZA:["COLZA"], CARINATA:["COLZA"],
};
export const cultivosCasafe = cv => { const b = normC(cv).replace(/\s+\d+$|\s+[TP]$/, "").split(/[- ]/)[0];
  return CV_APP_A_CASAFE[b] || (b ? [b] : []); };
export const esBarbecho = tipoTrat => /barbecho|presiembra/i.test(tipoTrat || "");

// ── Índices sobre la base ────────────────────────────────────────────
export function indexar(db){
  if(!db || !Array.isArray(db.pa)) return null;
  memoAuto.clear();
  const pa = new Map(db.pa.map(p => [p.id, p]));
  const recPorPa = new Map();
  db.rec.forEach(r => { if(!recPorPa.has(r.pa)) recPorPa.set(r.pa, []); recPorPa.get(r.pa).push(r); });
  const rotPorPa = new Map();
  db.rot.forEach(r => { if(!rotPorPa.has(r.pa)) rotPorPa.set(r.pa, []); rotPorPa.get(r.pa).push(r); });
  const compPorPa = new Map(db.comp.map(c => [c.pa, c]));
  const marcasPorPa = new Map();
  db.marcas.forEach(m => { if(!marcasPorPa.has(m.pa)) marcasPorPa.set(m.pa, []); marcasPorPa.get(m.pa).push(m); });
  const ix = {db, pa, recPorPa, rotPorPa, compPorPa, marcasPorPa, mz: db.mz, hrac: db.hrac || {}, oc: db.oc || []};
  ixActual = ix;
  return ix;
}
export const gruposHrac = (ix, ids) => [...new Set(ids.flatMap(id => ix.pa.get(id)?.h || []))].filter(g => g && g !== "0");
// Grupo de modo de acción para el registro: HRAC (herbicidas) o IRAC/FRAC (insecticidas/fungicidas)
export const grupoModoAccion = (ix, ids) => { const h = gruposHrac(ix, ids); if(h.length) return h.join("+");
  return [...new Set(ids.flatMap(id => { const p = ix.pa.get(id) || {}; const pre = (p.cat || []).includes("FUN") ? "FRAC" : "IRAC";
    return (p.gr || []).map(g => `${pre} ${String(g).replace(/^\s*(IRAC|FRAC)\s*/i, "")}`); }))].join(" + "); };
export const nombrePa = (ix, ids) => ids.map(id => ix.pa.get(id)?.n || `#${id}`).join(" / ");
const cap = s => { const t = String(s || "").toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
export const nombreLindo = (ix, ids) => ids.map(id => cap(ix.pa.get(id)?.n || id)).join(" + ");

// Recomendaciones de un activo para unos cultivos (y barbecho si corresponde)
export const recsDe = (ix, paId, cvs, conBarbecho) => (ix.recPorPa.get(paId) || [])
  .filter(r => cvs.includes(r.cv) || (conBarbecho && r.cv === "BARBECHO"));

// Pasa una dosis a la unidad del rango CASAFE (L↔cc, kg↔g); null si no se puede comparar
const aUnidad = (d, uProd, uRg) => {
  const u = String(uProd || "").toLowerCase();
  if(uRg === "L") return u === "l" ? d : u === "cc" || u === "ml" ? d / 1000 : null;
  if(uRg === "cc") return u === "l" ? d * 1000 : u === "cc" || u === "ml" ? d : null;
  if(uRg === "kg") return u === "kg" ? d : u === "g" ? d / 1000 : null;
  if(uRg === "g") return u === "kg" ? d * 1000 : u === "g" ? d : null;
  return null;
};
const fmt = n => Number(n).toLocaleString("es-AR", {maximumFractionDigits: 3});

// ── Validación de un tratamiento de la orden ────────────────────────────
// t: {cultivo, etiqueta, productos:[{n,d,u}]} · ctx: {asignados, catProducto(n), cultivosLotes:[cv...], historialHrac:{grupo:[campañas]}}
export function validarTratamiento(ix, t, ctx = {}){
  if(!ix || !t) return [];
  const out = [];
  const cvs = cultivosCasafe(t.cultivo);
  const barb = esBarbecho(t.etiqueta) || !t.cultivo;
  const herbicidas = (t.productos || []).filter(p => p.n && p.d > 0)
    .map(p => ({...p, cat: ctx.catProducto ? ctx.catProducto(p.n) : null}))
    .filter(p => !["COAD","FERT","SEM","LABOR"].includes(p.cat))
    .map(p => ({...p, ids: paDe(p.n, ctx.asignados)}))
    .filter(p => p.cat === "HER" || p.ids.length);
  herbicidas.forEach(p => {
    if(!p.ids.length){
      if(p.cat === "HER") out.push({nivel:"aviso", producto:p.n, tipo:"activo", texto:`${p.n}: no sé qué principio activo es. Asignalo en Precios → Herbicidas para que quede bien en el registro.`});
      return;
    }
    const nom = nombreLindo(ix, p.ids);
    // 1) registro para el cultivo
    if(cvs.length){
      const recs = p.ids.flatMap(id => recsDe(ix, id, cvs, barb));
      if(!recs.length) out.push({nivel:"alerta", producto:p.n, tipo:"registro",
        texto:`${nom} (${p.n}) no figura registrado para ${t.cultivo}${barb ? " ni para barbecho" : ""} en CASAFE.`});
      else {
        // 2) dosis dentro del rango CASAFE (de las recomendaciones con rango comparable)
        const rangos = recs.map(r => r.rg).filter(Boolean).map(([a, b, u]) => ({a, b, u, d: aUnidad(p.d, p.u, u)})).filter(x => x.d != null);
        if(rangos.length){
          const min = Math.min(...rangos.map(x => x.a)), max = Math.max(...rangos.map(x => x.b)), u = rangos[0].u, d = rangos[0].d;
          if(d > max * 1.1) out.push({nivel:"alerta", producto:p.n, tipo:"dosis", texto:`${nom}: ${fmt(d)} ${u}/ha está por encima del rango CASAFE para ${t.cultivo}${barb?"/barbecho":""} (${fmt(min)}–${fmt(max)} ${u}/ha). La concentración puede variar según la marca: verificá el marbete.`});
        }
      }
    }
    // 3) rotación: cultivos que vienen en el lote
    const siguientes = [...new Set((ctx.cultivosLotes || []).flatMap(cultivosCasafe))].filter(c => !cvs.includes(c) || barb);
    p.ids.forEach(id => (ix.rotPorPa.get(id) || [])
      .filter(r => r.tipo === "esperar / no sembrar" && r.dias && (siguientes.includes(r.cv)))
      .forEach(r => out.push({nivel:"alerta", producto:p.n, tipo:"rotacion",
        texto:`${nombreLindo(ix, [id])}: no sembrar ${r.cv} hasta ${r.dias >= 60 ? `${Math.round(r.dias / 30)} meses` : `${r.dias} días`} después de aplicar, y el lote tiene ${r.cv} en la rotación. «${r.txt.slice(0, 180)}${r.txt.length > 180 ? "…" : ""}»`})));
  });
  // 4) resistencia: el mismo grupo HRAC en las dos campañas anteriores del lote (esta sería la tercera seguida)
  const grupos = gruposHrac(ix, herbicidas.flatMap(p => p.ids));
  const previas = ctx.campanasPrevias || [];
  grupos.forEach(g => {
    const camp = (ctx.historialHrac || {})[g] || [];
    if(previas.length >= 2 && previas.every(c => camp.includes(c))) out.push({nivel:"aviso", tipo:"hrac",
      texto:`Grupo HRAC ${g} (${ix.hrac[g] || ""}): ya se usó en ${previas.join(" y ")} en este lote; sería la tercera campaña seguida. Rotá o sumá otro modo de acción para no seleccionar resistencia.`});
  });
  // dedupe por texto
  const vistos = new Set();
  return out.filter(x => !vistos.has(x.texto) && vistos.add(x.texto));
}

// ── Historial HRAC de un lote: {grupo: [campañas "25-26", …]} ─────────────
export const campanasAnteriores = (fechaISO, n = 2) => { const c = campanaDe(fechaISO); if(!c) return []; const a = 2000 + Number(c.slice(0, 2));
  return Array.from({length: n}, (_, i) => `${String(a - i - 1).slice(2)}-${String(a - i).slice(2)}`); };
export const campanaDe = fechaISO => { const [y, m] = String(fechaISO).split("-").map(Number); if(!y) return ""; const a = m >= 7 ? y : y - 1; return `${String(a).slice(2)}-${String(a + 1).slice(2)}`; };
export function historialHrac(ix, aplicaciones, asignados){
  const porGrupo = {};
  (aplicaciones || []).forEach(a => {
    const c = campanaDe(a.fecha);
    (a.items || a.productos || []).forEach(p => {
      const n = typeof p === "string" ? p : p.n;
      gruposHrac(ix, paDe(n, asignados)).forEach(g => { porGrupo[g] = porGrupo[g] || new Set(); porGrupo[g].add(c); });
    });
  });
  return Object.fromEntries(Object.entries(porGrupo).map(([g, s]) => [g, [...s].sort()]));
}

// ── Caldo: orden de carga e incompatibilidades ──────────────────────────
// Formulación de un producto: la de su marca en CASAFE si coincide el nombre, si no la más común del activo, si no por unidad.
export function formulacionDe(ix, nombre, ids, unidad){
  const n = normC(nombre);
  const marcas = ids.flatMap(id => ix.marcasPorPa.get(id) || []);
  const deMarca = marcas.find(m => n.includes(normC(m.m).split(" ")[0]) && normC(m.m).split(" ")[0].length > 3);
  if(deMarca) return deMarca.f;
  const cuenta = {}; marcas.forEach(m => { cuenta[m.f] = (cuenta[m.f] || 0) + 1; });
  const comun = Object.entries(cuenta).sort((a, b) => b[1] - a[1])[0]?.[0];
  if(comun) return comun;
  return String(unidad).toLowerCase() === "kg" ? "WG" : "";
}
const PASO_COAD = /CORRECTOR|SECUESTRANTE|ACONDICIONADOR|PH\b|ANTIESPUMA|SULFATO DE AMONIO|SULFASTER/;
const PASO_ACEITE = /ACEITE|METILADO|EXTREMO|SOLY|ABSOLUT|NANOMIC|ROCIO|TENSIOACTIVO|SURFACTANTE|COADY/;
export function ordenDeCarga(ix, productos, asignados){
  const pasos = ix.oc || [];
  const pasoDe = (f, nombre) => {
    const n = normC(nombre);
    if(PASO_COAD.test(n)) return 1;
    if(PASO_ACEITE.test(n)) return pasos.length ? pasos[pasos.length - 1].paso : 7;
    const p = pasos.find(x => (x.formulaciones || []).includes(f));
    if(p) return p.paso;
    return pasos.length ? Math.max(2, pasos.length - 2) : 5;
  };
  return productos.filter(p => p.n).map(p => { const ids = paDe(p.n, asignados); const f = formulacionDe(ix, p.n, ids, p.u);
    return {...p, ids, f, paso: pasoDe(f, p.n)}; }).sort((a, b) => a.paso - b.paso);
}
export function incompatibilidades(ix, productos, asignados){
  const out = [];
  const ids = [...new Set(productos.flatMap(p => paDe(p.n, asignados)))];
  // Sólo lo que aplica a ESTA mezcla: la advertencia nombra otro activo del caldo, o es general ("otros herbicidas", "ningún producto")
  const claves = id => clavesActivo(ix.pa.get(id)?.n || "");
  ids.forEach(id => { const c = ix.compPorPa.get(id); if(!c) return;
    const adv = String(c.adv || "").trim();
    const otros = ids.filter(x => x !== id);
    const advN = normC(adv);
    const nombraOtro = otros.some(x => claves(x).some(k => advN.includes(k)));
    const general = otros.length > 0 && /OTROS (HERBICIDAS|PRODUCTOS|AGROQUIMICOS)|NINGUN|CUALQUIER/.test(advN);
    if(adv && !/^no$/i.test(adv) && (nombraOtro || general)) out.push(`${nombreLindo(ix, [id])}: ${adv.slice(0, 220)}`);
    else if(/s[ií]/i.test(String(c.alc || ""))) out.push(`${nombreLindo(ix, [id])}: evitar mezclar con productos alcalinos.`);
  });
  return out;
}

// ── Malezas del monitoreo → malezas CASAFE ──────────────────────────────
// Nombres que usa el monitoreo de la app → géneros/especies científicas
const SINONIMOS_MALEZA = {
  "RAMA NEGRA":/CONYZA|ERIGERON/, "YUYO COLORADO":/AMARANTHUS/, "GRAMON":/CYNODON/, "SORGO DE ALEPO":/SORGHUM HALEPENSE/,
  "CAPIN":/ECHINOCHLOA/, "PATA DE GANSO":/ELEUSINE/, "CHLORIS":/CHLORIS/, "GRAMINEAS ANUALES":/ECHINOCHLOA|DIGITARIA|ELEUSINE|SETARIA|BRACHIARIA|URochloa|DIGITARIA/i,
  "CARDO RUSO":/SALSOLA/, "QUINOA":/CHENOPODIUM/, "BOWLESIA":/BOWLESIA/, "ORTIGA MANSA":/LAMIUM/,
  "NABO / MOSTACILLA":/BRASSICA|RAPHANUS|RAPISTRUM|SISYMBRIUM|HIRSCHFELDIA/, "NABO":/BRASSICA|RAPHANUS/, "MOSTACILLA":/RAPISTRUM|SISYMBRIUM|HIRSCHFELDIA/,
  "RAIGRAS":/LOLIUM/, "AVENA GUACHA":/AVENA FATUA|AVENA SPP|AVENA STERILIS/, "CEBADILLA":/BROMUS/, "VERDOLAGA":/PORTULACA/,
  "CHAMICO":/DATURA/, "MAIZ GUACHO":/ZEA MAYS/, "SOJA GUACHA":/GLYCINE MAX/, "GIRASOL GUACHO":/HELIANTHUS ANNUUS/, "MALVA":/ANODA|MALVA|SIDA|MALVASTRUM/, "PELUDILLA":/GAMOCHAETA|GNAPHALIUM/, "VIOLA":/VIOLA/,
  // plagas
  "ISOCA":/HELICOVERPA|RACHIPLUSIA|SPODOPTERA|ANTICARSIA|COLIAS|MOCIS|PSEUDALETIA|CHRYSODEIXIS|HELIOTHIS/, "COGOLLERO":/SPODOPTERA FRUGIPERDA/,
  "BOLILLERA":/HELICOVERPA|HELIOTHIS/, "ORUGA MILITAR":/SPODOPTERA|PSEUDALETIA|MYTHIMNA/, "GUSANO CORTADOR":/AGROTIS|PERIDROMA|PORPHYRINIA/,
  "GUSANO BLANCO":/DILOBODERUS|CYCLOCEPHALA/, "CHINCHE":/NEZARA|PIEZODORUS|DICHELOPS|EDESSA|EUSCHISTUS/, "TRIPS":/THRIPS|CALIOTHRIPS|FRANKLINIELLA/,
  "ARANUELA":/TETRANYCHUS/, "PULGON":/APHIS|SCHIZAPHIS|RHOPALOSIPHUM|SITOBION|METOPOLOPHIUM|ACYRTHOSIPHON|DIURAPHIS/, "TUCURA":/DICHROPLUS|SCHISTOCERCA|ORPHULELLA/,
  "BABOSA":/DEROCERAS|MILAX|LIMAX/,
  // enfermedades
  "MANCHA AMARILLA":/DRECHSLERA TRITICI|PYRENOPHORA TRITICI/, "MANCHA EN RED":/TERES/, "ROYA":/PUCCINIA|PHAKOPSORA/, "TIZON":/EXSEROHILUM|HELMINTHOSPORIUM|BIPOLARIS|ALTERNARIA/,
  "ESCLEROTINIA":/SCLEROTINIA/, "MILDIU":/PLASMOPARA|PERONOSPORA/, "CARBON":/USTILAGO|SPORISORIUM|TILLETIA/, "RAMULARIA":/RAMULARIA/,
  "CERCOSPORA":/CERCOSPORA/, "PHOMA":/PHOMA/,
};
// Índices de mz (malezas CASAFE) que corresponden a un nombre escrito en el monitoreo
export function malezasCasafe(ix, nombre){
  const k = normC(nombre).replace(/\s*\(.*\)\s*/g, "");
  if(!k) return [];
  const re = SINONIMOS_MALEZA[k];
  const out = [];
  ix.mz.forEach(([comun, cient], i) => {
    const c = normC(comun), s = normC(cient);
    if((re && re.test(s)) || c === k || (k.length >= 5 && (c.includes(k) || s.includes(k)))) out.push(i);
  });
  return out;
}
export const malezasDeMonitoreo = texto => String(texto || "").split(/[,;]+/).map(s => s.trim()).filter(Boolean);

// ── Recomendador: activos registrados para un cultivo que controlan las malezas ─────────
// momento: "BL" | "BC" | "PS" | "PRE" | "POST" (del tipo de tratamiento).
// aptitud(nombreActivo, cultivo, momento) → "1" | "0" | "A" | null  (matriz RESTRICCIONES de la app).
// gruposReceta: grupos HRAC que ya están en la receta.
// Devuelve [{paId, n, h, cubre, recs, rot, dosis, alternativas:[…], motivo?}] — los descartados van en .descartados
const GRAMINEAS_CV = new Set(["MAIZ","SORGO","TRIGO","CEBADA","AVENA","CENTENO","CEREALES DE INVIERNO","ARROZ","MIJO"]);
const MOM_PRE_SIEMBRA = /pre-?\s*siembra|presiembra|pre-?\s*emerg|preemerg|barbecho|antes de (la )?siembra|previo a la siembra|v0\b/i;
export function recomendar(ix, {cultivo, barbecho, momento, malezas, cultivosLotes, cat = "HER", aptitud, gruposReceta = []}){
  const cvCult = cultivosCasafe(cultivo);
  const mom = momento || (barbecho ? "BC" : "");
  const enPresiembra = barbecho && cvCult.length && (mom === "PS" || mom === "PRE");
  // Qué filas de CASAFE valen: barbecho, y si es presiembra/preemergencia del cultivo, también las del cultivo que dicen pre-siembra/pre-emergencia
  const valeRec = r => {
    if(barbecho && r.cv === "BARBECHO") return true;
    if(!cvCult.includes(r.cv)) return false;
    if(!barbecho) return true;
    return enPresiembra && MOM_PRE_SIEMBRA.test(r.mom || "");
  };
  const objetivos = malezas.map(m => ({m, idx: new Set(malezasCasafe(ix, m))})).filter(o => o.idx.size);
  const porPa = new Map();
  ix.db.rec.forEach(r => {
    if(!valeRec(r) || (r.cat && r.cat !== cat)) return;
    const cubre = objetivos.filter(o => r.mz.some(i => o.idx.has(i))).map(o => o.m);
    if(!cubre.length && objetivos.length) return;
    const e = porPa.get(r.pa) || {paId: r.pa, cubre: new Set(), recs: []};
    cubre.forEach(c => e.cubre.add(c)); e.recs.push({...r, _cubre: cubre}); porPa.set(r.pa, e);
  });
  // Cultivos que vienen después: los del lote y, si es barbecho/presiembra, el que se va a sembrar
  const siguientes = [...new Set([...(cultivosLotes || []).flatMap(cultivosCasafe), ...(barbecho ? cvCult : [])])].filter(c => barbecho || !cvCult.includes(c));
  const descartados = [];
  const lista = [...porPa.values()].map(e => {
    const p = ix.pa.get(e.paId) || {};
    const h = [...new Set((p.h || []).filter(g => g !== "0"))];
    const rot = (ix.rotPorPa.get(e.paId) || []).filter(r => r.tipo === "esperar / no sembrar" && r.dias && siguientes.includes(r.cv));
    const resiste = cat === "HER" ? [...e.cubre].filter(m => { const r = RESISTENCIAS_AR[normC(m)] || []; return h.length && h.every(g => r.includes(g)); }) : [];
    const cubre = [...e.cubre].filter(m => !resiste.includes(m));
    // Dosis: la fila que cubre más objetivos (y, a igualdad, la de dosis más alta = la maleza más difícil)
    const pref = r => (r.cv === "BARBECHO" && barbecho ? 1 : 0);
    const mejor = [...e.recs].sort((a, b) => b._cubre.length - a._cubre.length || ((b.rg?.[1] || 0) - (a.rg?.[1] || 0)) || pref(b) - pref(a))[0];
    // Dosis por objetivo: rango de las filas que lo nombran (misma concentración), así gramón no queda con la dosis de anuales
    const dosisObj = cubre.map(m => ({m, d: rangoDosis(e.recs.filter(r => r._cubre.includes(m)))})).filter(x => x.d);
    const out = {...e, cubre, resiste, n: p.n, h, gr: p.gr || [], mo: p.mo || [], rot, dosis: mejor?.dosis, dosisObj, recMejor: mejor, avisos: []};
    if(cat !== "HER" || !cvCult.length) return out;
    // 1) Matriz de la app (cultivo × momento)
    const ap = aptitud && mom ? aptitud(p.n || "", cultivo, mom) : null;
    if(ap === "0"){ out.motivo = `no va en ${cultivo} en este momento (${mom})`; descartados.push(out); return null; }
    if(ap === "A") out.avisos.push(`En ${cultivo} depende del intervalo a siembra: verificar marbete.`);
    // 2) Graminicida (HRAC 1) antes de sembrar o sobre una gramínea, sin registro para ese cultivo → no
    const registradoEnCultivo = (ix.recPorPa.get(e.paId) || []).some(r => cvCult.includes(r.cv));
    if(h.includes("1") && cvCult.some(c => GRAMINEAS_CV.has(c)) && !registradoEnCultivo && mom !== "BL"){
      out.motivo = `graminicida: mata ${cultivo} si queda residuo; no va en ${MOM_TXT[mom] || "este momento"} de ${cultivo}`;
      descartados.push(out); return null;
    }
    // 3) Presiembra/preemergencia: un residual de barbecho que no está registrado en el cultivo que se siembra no va
    //    (p. ej. clorimurón o sulfometurón antes de maíz). Quedan los quemantes sin residualidad y lo que la matriz habilita.
    const sinResidual = h.length > 0 && h.every(g => ["9", "10", "22", "4"].includes(g));
    if((mom === "PS" || mom === "PRE") && !registradoEnCultivo && !sinResidual && ap !== "1" && ap !== "A"){
      out.motivo = `no está registrado en ${cultivo} y deja residuo en el suelo: no hay dato de que se pueda sembrar ${cultivo} encima`;
      descartados.push(out); return null;
    }
    // 4) Restricción de siembra del propio cultivo a sembrar (presiembra/barbecho corto): queda afuera
    const rotCultivo = barbecho ? rot.filter(r => cvCult.includes(r.cv)) : [];
    if(rotCultivo.length && (mom === "PS" || mom === "PRE" || mom === "BC")){
      const r = rotCultivo.sort((a, b) => b.dias - a.dias)[0];
      out.motivo = `hay que esperar ${r.dias >= 60 ? `${Math.round(r.dias / 30)} meses` : `${r.dias} días`} para sembrar ${r.cv}`;
      descartados.push(out); return null;
    }
    return out;
  }).filter(Boolean).filter(e => e.cubre.length || !objetivos.length);
  // Orden: cubre más · no repite un grupo que ya está en la receta · sin restricciones · nombre
  const repiteReceta = e => e.h.length > 0 && e.h.every(g => gruposReceta.includes(g));
  lista.sort((a, b) => b.cubre.length - a.cubre.length || repiteReceta(a) - repiteReceta(b) || a.rot.length - b.rot.length || String(a.n).localeCompare(String(b.n)));
  // Un activo por grupo HRAC con los mismos objetivos: los otros quedan como alternativas
  const final = [], porClave = new Map();
  lista.forEach(e => {
    e.repiteReceta = repiteReceta(e);
    const clave = cat === "HER" && e.h.length ? `${e.h.slice().sort().join("+")}|${e.cubre.slice().sort().join(",")}` : `pa:${e.paId}`;
    const lider = porClave.get(clave);
    if(lider){ lider.alternativas.push(e); return; }
    e.alternativas = []; porClave.set(clave, e); final.push(e);
  });
  final.descartados = descartados;
  return final;
}
// "PC 24%: 1200 cm3/ha", "PC 24%: 1000 - 1400 cm3/ha" … → "PC 24%: 1000–1400 cm3/ha" (la concentración más citada)
function rangoDosis(rows){
  if(!rows.length) return "";
  const grupos = new Map();
  rows.forEach(r => { const t = String(r.dosis || "");
    const pc = (t.match(/PC\s*([\d.,]+\s*%)/i) || [])[1] || "";
    const m = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:(?:-|–|a)\s*(\d+(?:[.,]\d+)?))?\s*(cm3|cc|ml|l|lts?|g|kg|grs?)\s*\/?\s*(?:ha|hect)/gi)][0];
    if(!m) return;
    const n = x => Number(String(x).replace(",", "."));
    const u = m[3].toLowerCase().replace(/^(lts?|l)$/, "l").replace(/^(cc|ml)$/, "cm3").replace(/^grs?$/, "g");
    const k = `${pc}|${u}`; const g = grupos.get(k) || {pc, u, a: Infinity, b: 0, c: 0};
    g.a = Math.min(g.a, n(m[1])); g.b = Math.max(g.b, n(m[2] || m[1])); g.c++; grupos.set(k, g); });
  const g = [...grupos.values()].sort((x, y) => y.c - x.c)[0];
  if(!g) return String(rows[0].dosis || "").split("\n")[0].slice(0, 70);
  const f = v => Number(v).toLocaleString("es-AR", {maximumFractionDigits: 3});
  return `${g.pc ? `PC ${g.pc}: ` : ""}${g.a === g.b ? f(g.a) : `${f(g.a)}–${f(g.b)}`} ${g.u}/ha`;
}
const MOM_TXT = {BL:"barbecho largo", BC:"barbecho corto", PS:"presiembra", PRE:"preemergencia", POST:"postemergencia"};
export const sinMalezasReconocidas = (ix, malezas) => malezas.filter(m => !malezasCasafe(ix, m).length);

// ── Técnica de aplicación (caudal, presión, pastillas, gota) ─────────────
// Reglas generales de buenas prácticas (orientativas) + lo que dice el marbete en CASAFE (pa.ap)
const PERFILES = {
  contacto:    {nombre:"contacto",         caudal:[100,150], gota:"fina a media (150–250 µm)",  g:1, impactos:50, pastilla:"abanico plano estándar o doble abanico", presion:[3,4]},
  fungicida:   {nombre:"fungicida",        caudal:[100,150], gota:"fina a media (150–250 µm)",  g:1, impactos:50, pastilla:"cono hueco o doble abanico",             presion:[4,6]},
  insecticida: {nombre:"insecticida",      caudal:[80,120],  gota:"fina a media (150–250 µm)",  g:1, impactos:40, pastilla:"cono hueco o doble abanico",             presion:[3,5]},
  graminicida: {nombre:"graminicida",      caudal:[80,120],  gota:"media (200–300 µm)",         g:2, impactos:30, pastilla:"abanico plano antideriva",               presion:[3,4]},
  sistemico:   {nombre:"sistémico",        caudal:[70,100],  gota:"media (250–350 µm)",         g:2, impactos:30, pastilla:"abanico plano antideriva",               presion:[3,5]},
  residual:    {nombre:"residual (suelo)", caudal:[80,120],  gota:"media a gruesa (300–400 µm)",g:3, impactos:20, pastilla:"antideriva o inducción de aire",         presion:[3,5]},
  hormonal:    {nombre:"hormonal",         caudal:[70,100],  gota:"gruesa (más de 350 µm)",     g:3, impactos:20, pastilla:"inducción de aire",                      presion:[4,6]},
};
export function tiposDeActivo(p){
  if(!p) return [];
  const ac = (p.ac || []).join(" ").toLowerCase(), h = p.h || [], uso = String(p.uso || "").toLowerCase(), cat = p.cat || [];
  if(cat.includes("FUN")) return ["fungicida"];
  if(cat.includes("INS") || cat.includes("ACA")) return ["insecticida"];
  const t = [];
  if(h.includes("4")) t.push("hormonal");
  if(h.includes("1")) t.push("graminicida");
  if((/contacto/.test(ac) && !/sist[eé]mic/.test(ac)) || h.includes("22") || h.includes("10")) t.push("contacto");
  if(/residual/.test(ac) || /pre-?emerg/.test(uso)) t.push("residual");
  if(!t.length || (/sist[eé]mic/.test(ac) && !t.includes("hormonal") && !t.includes("graminicida"))) t.push("sistemico");
  return [...new Set(t)];
}
const n_ = s => Number(String(s).replace(",", "."));
const terrestre = f => !/a[eé]re|avi[oó]n|mochila|manual|banda|surco|chorro|drench|inmersi|riego|goteo|tronco|plantines/i.test(f);
// Frases de otros cultivos (hortícolas, frutales, industriales): sus volúmenes no sirven para extensivos
const otroCultivo = f => /papa|cebolla|zanahoria|ajo|tomate|hort[ií]col|frutal|carozo|pepita|vid|vides|c[ií]trico|ca[nñ]a|tabaco|arroz|man[ií]\b|algod[oó]n|forestal|vivero|invernadero|c[eé]sped|parque|v[ií]as|industrial/i.test(f);
// Números que el marbete da en sus frases de técnica
export function numerosMarbete(p){
  const ap = p?.ap || {}, out = {};
  (ap.caudal || []).filter(f => terrestre(f) && !otroCultivo(f)).forEach(f => {
    let m = f.match(/(\d{2,3})\s*(?:-|–|a|y)\s*(\d{2,3})\s*(?:l|lts|litros)\b/i);
    let r = m ? [n_(m[1]), n_(m[2])] : null;
    if(!r){ m = f.match(/(?:no (?:menor|inferior)(?:es)?|m[ií]nimo|superior|al menos)[^\d]{0,30}(\d{2,3})\s*(?:l|lts|litros)\b/i); if(m) r = [n_(m[1]), null]; }
    if(!r){ m = f.match(/(\d{2,3})\s*(?:l|lts|litros)\s*(?:\/\s*ha|de agua|de caldo)/i); if(m) r = [n_(m[1]), n_(m[1])]; }
    if(r && r[0] >= 30 && r[0] <= 400 && (!out.caudal || r[0] > out.caudal[0])) { out.caudal = r; out.caudalMinimo = /no (menor|inferior)|m[ií]nimo|al menos|superior/i.test(f); }
  });
  [...(ap.gota || []), ...(ap.caudal || [])].filter(terrestre).forEach(f => {
    let m = f.match(/(\d{2,3})\s*(?:-|–|a)?\s*(\d{2,3})?\s*gotas\s*(?:\/|por)\s*cm/i);
    if(m && (!out.impactos || n_(m[1]) > out.impactos)) out.impactos = n_(m[1]);
    m = f.match(/(\d{2,3})\s*(?:-|–|a)\s*(\d{2,3})\s*micr/i); if(m) out.micrones = [n_(m[1]), n_(m[2])];
    m = f.match(/(\d{2,3})\s*(?:-|–|a)?\s*(\d{2,3})?\s*(?:lbs?|libras)\s*(?:\/|por)\s*pulg/i);
    if(m){ const a = n_(m[1]) * 0.069, b = n_(m[2] || m[1]) * 0.069; out.presion = [Math.round(a * 10) / 10, Math.round(b * 10) / 10]; }
    m = f.match(/(\d(?:[.,]\d)?)\s*(?:-|–|a)\s*(\d(?:[.,]\d)?)\s*bar\b/i); if(m) out.presion = [n_(m[1]), n_(m[2])];
    m = f.match(/abanico plano|cono hueco|cono lleno|inducci[oó]n de aire|antideriva|doble abanico/i); if(m) out.pastilla = m[0].toLowerCase();
  });
  (ap.clima || []).forEach(f => { const m = f.match(/vientos?[^.]{0,40}?(?:superiores|mayores|m[aá]s de|>)\s*(?:a\s*)?(?:los\s*)?(\d{1,2})\s*km/i);
    if(m && (!out.viento || n_(m[1]) < out.viento)) out.viento = n_(m[1]); });
  return out;
}
const PASO_COAD_RE = /CORRECTOR|SECUESTRANTE|ACONDICIONADOR|SULFATO DE AMONIO|SULFASTER|PH\b/;
export function recomendarEquipo(ix, productos, asignados){
  const activos = [];
  productos.filter(p => p.n).forEach(p => paDe(p.n, asignados).forEach(id => { const pa = ix.pa.get(id); if(pa && !activos.some(a => a.id === id)) activos.push({id, pa, prod: p.n, tipos: tiposDeActivo(pa), num: numerosMarbete(pa)}); }));
  if(!activos.length) return null;
  const tipos = [...new Set(activos.flatMap(a => a.tipos))];
  const perf = tipos.map(t => PERFILES[t]).filter(Boolean);
  const notas = [];
  // Caudal: buenas prácticas para extensivos según el tipo más exigente de la mezcla.
  // Lo del marbete va como referencia; sólo sube el caudal un mínimo explícito razonable (hasta 150 L/ha).
  let caudal = [Math.max(...perf.map(p => p.caudal[0])), Math.max(...perf.map(p => p.caudal[1]))];
  activos.forEach(a => { const c = a.num.caudal; if(!c) return;
    notas.push(`${nombreLindo(ix, [a.id])}: el marbete menciona ${c[1] && c[1] !== c[0] ? `${c[0]}–${c[1]}` : `${a.num.caudalMinimo ? "mínimo " : ""}${c[0]}`} L/ha.`);
    if(a.num.caudalMinimo && c[0] <= 150 && c[0] > caudal[0]) caudal = [c[0], Math.max(caudal[1], c[0])]; });
  // Gota/pastilla: si hay hormonales manda la deriva; si hay contacto/fungicida manda la cobertura
  const finos = tipos.some(t => PERFILES[t]?.g === 1), gruesos = tipos.includes("hormonal");
  let base;
  if(finos && gruesos){ base = {...PERFILES.sistemico, gota:"media (250–300 µm)", pastilla:"doble abanico con inducción de aire (bajo calibre)", presion:[4,5]};
    notas.push("La mezcla junta un producto que necesita cobertura (gota fina) con un hormonal (gota gruesa por deriva): usar gota media con pastilla antideriva y subir el caudal; mejor separar las aplicaciones si hay cultivos sensibles cerca."); }
  else if(gruesos) base = PERFILES.hormonal;
  else base = [...perf].sort((a, b) => a.g - b.g)[0];
  const impactos = Math.max(...perf.map(p => p.impactos), ...activos.map(a => a.num.impactos || 0));
  activos.forEach(a => { if(a.num.presion) notas.push(`${nombreLindo(ix, [a.id])}: el marbete indica ${a.num.presion[0] === a.num.presion[1] ? a.num.presion[0] : `${a.num.presion[0]}–${a.num.presion[1]}`} bar${a.num.pastilla ? ` con ${a.num.pastilla}` : ""}.`); });
  const viento = Math.min(gruesos ? 10 : 15, ...activos.map(a => a.num.viento || 99));
  return {
    tipos: tipos.map(t => PERFILES[t]?.nombre || t), caudal, gota: base.gota, pastilla: base.pastilla,
    presion: base.presion, impactos, viento, notas,
    caudalSugerido: caudal[0], // el mínimo recomendado
  };
}

// ── Informe de eficiencia de la aplicación ───────────────────────────────
// Resistencias reportadas en Argentina (REM-AAPRESID), orientativo: maleza → grupos HRAC
export const RESISTENCIAS_AR = {
  "RAMA NEGRA":["9","2"], "YUYO COLORADO":["9","2","4"], "SORGO DE ALEPO":["9","1"], "RAIGRAS":["9","1","2"],
  "PATA DE GANSO":["9","1"], "CAPIN":["9"], "CHLORIS":["9"], "NABO":["9","2"], "NABO / MOSTACILLA":["9","2"], "AVENA GUACHA":["1"],
  // Guachos: no es resistencia sino tecnología del cultivo anterior (casi todo es RR; mucho maíz además es CL/IMI)
  "MAIZ GUACHO":["9"], "SOJA GUACHA":["9"], "GIRASOL GUACHO":["2"],
};
export const NOTA_RESISTENCIA = m => /GUACH/.test(normC(m)) ? "es tolerante (viene de un híbrido/variedad RR o CL)" : "hay resistencia reportada";
const CAMPO_MONIT = {HER:"malezas", INS:"plagas", FUN:"enfermedades"};
export function informeAplicacion(ix, t, ctx = {}){
  const prods = (t.productos || []).filter(p => p.n && p.d > 0);
  const activos = [];
  prods.forEach(p => paDe(p.n, ctx.asignados).forEach(id => { const pa = ix.pa.get(id); if(pa && !activos.some(a => a.id === id)) activos.push({id, pa, prod: p.n, tipos: tiposDeActivo(pa)}); }));
  if(!activos.length) return null;
  const barb = esBarbecho(t.etiqueta) || !t.cultivo;
  const cvs = [...(barb ? ["BARBECHO"] : []), ...cultivosCasafe(t.cultivo)];
  const grupos = [...new Set(activos.flatMap(a => a.pa.h || []))].filter(g => g && g !== "0");
  // Objetivos: lo anotado en el monitoreo, por categoría
  const objetivos = [];
  Object.entries(CAMPO_MONIT).forEach(([cat, campo]) => (ctx.monitoreo?.[campo] || []).forEach(m => {
    const idx = new Set(malezasCasafe(ix, m));
    const res = RESISTENCIAS_AR[normC(m)] || [];
    const efectivos = [], resistidos = [];
    activos.forEach(a => {
      const recs = (ix.recPorPa.get(a.id) || []).filter(r => cvs.includes(r.cv) && (!r.cat || r.cat === cat));
      if(!recs.some(r => r.mz.some(i => idx.has(i)))) return;
      const gs = cat === "HER" ? (a.pa.h || []).filter(g => g !== "0") : (a.pa.gr || []);
      const ok = cat === "HER" ? gs.filter(g => !res.includes(g)) : gs;
      if(ok.length || !gs.length) efectivos.push({n: nombreLindo(ix, [a.id]), g: ok.length ? ok : gs});
      else resistidos.push({n: nombreLindo(ix, [a.id]), g: gs});
    });
    const modos = new Set(efectivos.flatMap(e => e.g)).size || efectivos.length;
    objetivos.push({cat, m, reconocida: idx.size > 0, efectivos, resistidos, modos, res,
      estado: !idx.size ? "?" : modos >= 2 ? "doble" : modos === 1 ? "simple" : "sin"});
  }));
  const evaluables = objetivos.filter(o => o.reconocida);
  const puntaje = evaluables.length ? Math.round(evaluables.reduce((s, o) => s + Math.min(o.modos, 2) / 2, 0) / evaluables.length * 100) : null;
  // Residualidad e incorporación
  const residuales = activos.filter(a => a.tipos.includes("residual")).map(a => ({n: nombreLindo(ix, [a.id]), h: a.pa.h || [],
    incorp: [...(a.pa.ap?.incorp || []), ...(a.pa.ap?.lluvia || [])].filter(f => /incorpor|activ|lluvia|mm/i.test(f)).slice(0, 2)}));
  // Condiciones (marbete) y lluvia posterior
  const condiciones = [], lluvia = [];
  activos.forEach(a => { const nm = nombreLindo(ix, [a.id]);
    (a.pa.ap?.clima || []).filter(f => /viento|temperatura|humedad|roc[ií]o|inversi/i.test(f)).slice(0, 2).forEach(f => condiciones.push({n: nm, f}));
    (a.pa.ap?.lluvia || []).filter(f => /hora|minuto|inmediat/i.test(f)).slice(0, 1).forEach(f => lluvia.push({n: nm, f}));
  });
  // Advertencias agronómicas de la mezcla
  const adv = [];
  const tiene = g => activos.some(a => (a.pa.h || []).includes(g));
  if(tiene("1") && tiene("4")) adv.push("Graminicida (HRAC 1) junto con hormonal (HRAC 4): hay antagonismo y baja el control de gramíneas. Conviene subir la dosis de graminicida o separarlo unos 7 días.");
  if(tiene("9") && tiene("22")) adv.push("Glifosato con paraquat/diquat: el contacto quema rápido la hoja y corta la translocación del glifosato. Mejor en secuencia (primero sistémico, después contacto).");
  if((tiene("9") || tiene("10")) && !prods.some(p => PASO_COAD_RE.test(normC(p.n)))) adv.push("Glifosato/glufosinato sin corrector: con agua dura pierde eficacia. Medir dureza y pH (ideal 5–6) y usar secuestrante o sulfato de amonio.");
  if(tiene("4")) adv.push("Hormonal en la mezcla: cuidar la deriva hacia girasol, soja no tolerante, algodón, frutales y hortícolas linderos; no aplicar con inversión térmica.");
  if(barb && !residuales.length && tiene("9")) adv.push("Barbecho sin residual: controla lo nacido pero no frena nuevos nacimientos (rama negra, yuyo colorado). Evaluá sumar un residual.");
  const repetidos = grupos.filter(g => (ctx.historialHrac?.[g] || []).filter(c => (ctx.campanasPrevias || []).includes(c)).length >= 2);
  return {activos: activos.map(a => ({n: nombreLindo(ix, [a.id]), prod: a.prod, h: a.pa.h || [], gr: a.pa.gr || [], tipos: a.tipos, tiposN: a.tipos.map(x => PERFILES[x]?.nombre || x), mo: a.pa.mo || []})),
    grupos, objetivos, puntaje, residuales, condiciones, lluvia, adv, repetidos, barbecho: barb};
}
