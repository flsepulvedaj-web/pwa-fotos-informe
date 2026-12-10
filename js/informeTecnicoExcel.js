// Informes técnicos (Banco) — arma el Excel del IT ITAU a partir de un IT
// anterior que sube la persona como "modelo" (por ejemplo el IT260059 de
// Edificio Andes). El modelo NO vive en la app (la app es pública y el IT
// trae datos del cliente): se guarda solo en este equipo.
//
// Qué hace:
//  1. Saca del modelo los textos de cada sección, para que la IA escriba con
//     el mismo estilo y largo.
//  2. Borra los datos del proyecto anterior: identificación, permiso,
//     superficies, cronograma, textos, imágenes (quedan como "imagen
//     pendiente") y las hojas con datos del cliente (PPTO, GG, VENTA,
//     ESTC Y BODEGA, FLUJO). Las fórmulas, formatos y gráficos se mantienen.
//  3. Escribe los datos y textos nuevos, y deja el libro marcado para que
//     Excel recalcule todo al abrirlo.
//
// Se trabaja directo sobre el XML del .xlsx (SheetJS pierde formatos e
// imágenes al escribir).

import { leerZip, escribirZip } from './zipArchivos.js';

const HOJA_IT = 'IT ITAU';
/** Hojas que se llenan con lo que entrega el cliente: se vacían (se llenan en la etapa de costos). */
const HOJAS_CLIENTE = ['PPTO', 'GG', 'VENTA', 'ESTC Y BODEGA', 'FLUJO'];

/** Textos del IT: clave → celda. El orden es el del informe. */
export const TEXTOS_IT = [
  { clave: 'descripcion_proyecto', celda: 'A33', titulo: 'Descripción del proyecto' },
  { clave: 'descripcion_sector', celda: 'A88', titulo: 'Descripción del sector' },
  { clave: 'obs_mix_precios', celda: 'A145', titulo: 'Observaciones mix y precios' },
  { clave: 'obs_superficies', celda: 'A176', titulo: 'Observaciones superficies' },
  { clave: 'obs_cuantias', celda: 'A205', titulo: 'Observaciones cuantías' },
  { clave: 'obs_costos_comparativos', celda: 'A226', titulo: 'Observaciones costos comparativos' },
  { clave: 'eett_obra_gruesa', celda: 'A235', titulo: 'EETT: obra gruesa' },
  { clave: 'eett_terminaciones', celda: 'A246', titulo: 'EETT: terminaciones' },
  { clave: 'eett_instalaciones', celda: 'A258', titulo: 'EETT: instalaciones' },
  { clave: 'eett_obras_exteriores', celda: 'A270', titulo: 'EETT: obras exteriores' },
  { clave: 'eett_urbanizacion', celda: 'A280', titulo: 'EETT: urbanización' },
  { clave: 'eett_observaciones', celda: 'A293', titulo: 'EETT: observaciones' },
  { clave: 'obs_cronograma', celda: 'A366', titulo: 'Observaciones cronograma' },
  { clave: 'obs_costos', celda: 'A443', titulo: 'Observaciones cuadro de costos' },
  { clave: 'com_terreno', celda: 'A457', titulo: 'Comentario: terreno y ubicación' },
  { clave: 'com_proyecto', celda: 'A465', titulo: 'Comentario: proyecto' },
  { clave: 'com_cdc', celda: 'A474', titulo: 'Comentario: costo directo de construcción' },
  { clave: 'com_costo_indirecto', celda: 'A484', titulo: 'Comentario: costo indirecto' },
  { clave: 'com_precio_venta', celda: 'A491', titulo: 'Comentario: precio de venta' },
  { clave: 'com_rentabilidad', celda: 'A499', titulo: 'Comentario: rentabilidad' },
  { clave: 'com_sensibilizacion', celda: 'A508', titulo: 'Comentario: sensibilización' },
  { clave: 'conclusion', celda: 'A518', titulo: 'Conclusión del evaluador' },
];

/** Datos sueltos: campo del resultado de la IA → celda. */
const DATOS_IT = {
  identificacion: {
    cliente: 'G9', rut_cliente: 'G10', constructora: 'G11', rut_constructora: 'G12', ejecutivo: 'G13', banca: 'G14',
    proyecto: 'AB9', direccion: 'AB10', comuna: 'AB11', region: 'AB12', rol: 'AB13', clasificacion: 'AB14',
  },
  permiso: { numero: 'H24', fecha: 'M24', acogido_a: 'V24' }, // la superficie aprobada (AK24) es fórmula
  superficies: {
    fuente: ['G158', 'G164'],
    terreno_bruto_m2: ['AJ160', 'AN173'], terreno_cedido_m2: 'AJ161',
    construida_total_m2: ['AJ166', 'AJ173'], comun_sobre_cota_m2: 'AJ167', bajo_cota_m2: 'AJ168',
    unidades: 'Y173', estacionamientos: 'AB173', bodegas: 'AF173', otros: 'AH173',
    sistema_estructural_principal: 'M183', sistema_estructural_secundario: 'M184', pisos: 'AF184',
  },
};
const CAMPOS_NUMERICOS = new Set(['superficie_aprobada_m2', 'terreno_bruto_m2', 'terreno_cedido_m2', 'construida_total_m2',
  'comun_sobre_cota_m2', 'bajo_cota_m2', 'unidades', 'estacionamientos', 'bodegas', 'otros', 'pisos']);
const CAMPOS_FECHA = new Set(['fecha']);

/** Cronograma: avance acumulado del cliente, meses 1-12 / 13-24 / 25-36. */
const FILAS_CRONOGRAMA = [308, 314, 320];
const COLS_CRONOGRAMA = ['M', 'O', 'Q', 'S', 'U', 'W', 'Y', 'AA', 'AC', 'AE', 'AG', 'AI'];

/** Celdas del modelo con datos del proyecto anterior que no se reemplazan con nada: quedan vacías. */
const CELDAS_A_VACIAR = [
  'E99', 'E100', 'E101', 'E102', // tipologías (se llenan con la hoja VENTA, etapa de costos)
  'AA381', // terreno según evaluador
  'S578', 'S616', 'S651', 'J699', 'AB728', 'H753', // títulos de las plantas
];

// ---------------------------------------------------------------------------
// Utilidades de XML de hojas

const dec = new TextDecoder();
const enc = new TextEncoder();
const texto = (zip, nombre) => (zip.has(nombre) ? dec.decode(zip.get(nombre)) : '');

const escaparXml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // caracteres de control que Excel no acepta
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
const desescaparXml = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&amp;/g, '&');

function colANumero(col) {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function partirRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  return { col: m[1], fila: Number(m[2]) };
}

function leerSharedStrings(xml) {
  const lista = [];
  for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const partes = [...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => desescaparXml(t[1]));
    lista.push(partes.join(''));
  }
  return lista;
}

/** Busca una celda en el XML de la hoja. Devuelve { inicio, fin, xml } o null. */
function buscarCelda(hoja, ref) {
  const re = new RegExp(`<c r="${ref}"(?=[\\s/>])[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
  const m = re.exec(hoja);
  return m ? { inicio: m.index, fin: m.index + m[0].length, xml: m[0] } : null;
}

/** Texto (o número) visible de una celda, resolviendo strings compartidos. */
function valorCelda(hoja, ref, sst) {
  const c = buscarCelda(hoja, ref);
  if (!c) return '';
  const tipo = (/ t="([^"]+)"/.exec(c.xml.slice(0, c.xml.indexOf('>') + 1)) || [])[1];
  if (tipo === 'inlineStr') {
    return [...c.xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => desescaparXml(t[1])).join('');
  }
  const v = (/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(c.xml) || [])[1];
  if (v == null) return '';
  if (tipo === 's') return sst[Number(v)] ?? '';
  return desescaparXml(v);
}

function armarCelda(ref, estilo, valor) {
  const s = estilo ? ` s="${estilo}"` : '';
  if (valor === null || valor === undefined || valor === '') return `<c r="${ref}"${s}/>`;
  if (typeof valor === 'number' && Number.isFinite(valor)) return `<c r="${ref}"${s}><v>${valor}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escaparXml(valor)}</t></is></c>`;
}

/** Escribe (o vacía, con valor vacío) una celda, manteniendo su formato. Crea la celda o la fila si no existen. */
function ponerCelda(hoja, ref, valor) {
  const c = buscarCelda(hoja, ref);
  if (c) {
    if (/<f[\s>/]/.test(c.xml)) return hoja; // nunca se pisan fórmulas
    const estilo = (/ s="(\d+)"/.exec(c.xml.slice(0, c.xml.indexOf('>') + 1)) || [])[1];
    return hoja.slice(0, c.inicio) + armarCelda(ref, estilo, valor) + hoja.slice(c.fin);
  }
  if (valor === null || valor === undefined || valor === '') return hoja;
  const { col, fila } = partirRef(ref);
  const nueva = armarCelda(ref, null, valor);
  const reFila = new RegExp(`<row r="${fila}"(?=[\\s>/])[^>]*?(?:/>|>([\\s\\S]*?)</row>)`);
  const mf = reFila.exec(hoja);
  if (mf) {
    const filaXml = mf[0];
    if (filaXml.endsWith('/>')) {
      const reemplazo = `${filaXml.slice(0, -2)}>${nueva}</row>`;
      return hoja.slice(0, mf.index) + reemplazo + hoja.slice(mf.index + filaXml.length);
    }
    // insertar en orden de columna
    const n = colANumero(col);
    let pos = filaXml.lastIndexOf('</row>');
    for (const mc of filaXml.matchAll(/<c r="([A-Z]+)\d+"/g)) {
      if (colANumero(mc[1]) > n) { pos = mc.index; break; }
    }
    const reemplazo = filaXml.slice(0, pos) + nueva + filaXml.slice(pos);
    return hoja.slice(0, mf.index) + reemplazo + hoja.slice(mf.index + filaXml.length);
  }
  // la fila no existe: crearla en orden
  let pos = hoja.indexOf('</sheetData>');
  for (const mr of hoja.matchAll(/<row r="(\d+)"/g)) {
    if (Number(mr[1]) > fila) { pos = mr.index; break; }
  }
  return `${hoja.slice(0, pos)}<row r="${fila}">${nueva}</row>${hoja.slice(pos)}`;
}

/**
 * Borra valores de la hoja. Las fórmulas se mantienen (sin el resultado guardado:
 * Excel las recalcula al abrir). Con soloFormulas=true no toca los valores escritos a mano.
 */
function vaciarHoja(hoja, { soloFormulas = false } = {}) {
  return hoja.replace(/<c r="([A-Z]+\d+)"([^>]*?)(\/>|>([\s\S]*?)<\/c>)/g, (todo, ref, attrs, _cierre, interior) => {
    if (interior === undefined) return todo;
    const attrsSinTipo = attrs.replace(/\s+t="[^"]*"/, '');
    const formula = /<f[\s>/]/.test(interior) ? interior.replace(/<v(?:\s[^>]*)?>[\s\S]*?<\/v>/, '').replace(/<is>[\s\S]*?<\/is>/, '') : null;
    if (formula !== null) return `<c r="${ref}"${attrsSinTipo}>${formula}</c>`;
    if (soloFormulas) return todo;
    return `<c r="${ref}"${attrsSinTipo}/>`;
  });
}

/** Mapa nombre de hoja → ruta del XML dentro del zip. */
function rutasDeHojas(zip) {
  const libro = texto(zip, 'xl/workbook.xml');
  const rels = texto(zip, 'xl/_rels/workbook.xml.rels');
  const destino = {};
  for (const m of rels.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = (/Id="([^"]+)"/.exec(m[0]) || [])[1];
    const tgt = (/Target="([^"]+)"/.exec(m[0]) || [])[1];
    if (id && tgt) destino[id] = tgt.startsWith('/') ? tgt.slice(1) : `xl/${tgt}`;
  }
  const hojas = {};
  for (const m of libro.matchAll(/<sheet\s[^>]*>/g)) {
    const nombre = desescaparXml((/name="([^"]+)"/.exec(m[0]) || [])[1] || '');
    const id = (/r:id="([^"]+)"/.exec(m[0]) || [])[1];
    if (nombre && destino[id]) hojas[nombre] = destino[id];
  }
  return hojas;
}

// ---------------------------------------------------------------------------
// API

/** Lee un IT modelo. Devuelve los textos de ejemplo por sección (para la IA) y avisa si no parece un IT ITAU. */
export async function leerModeloIT(buffer) {
  const zip = await leerZip(buffer);
  const hojas = rutasDeHojas(zip);
  if (!hojas[HOJA_IT]) throw new Error(`El archivo no tiene la hoja "${HOJA_IT}". Sube un IT ITAU terminado como modelo.`);
  const sst = leerSharedStrings(texto(zip, 'xl/sharedStrings.xml'));
  const hoja = texto(zip, hojas[HOJA_IT]);
  const ejemplos = TEXTOS_IT
    .map((t) => ({ clave: t.clave, titulo: t.titulo, texto: String(valorCelda(hoja, t.celda, sst)).trim() }))
    .filter((e) => e.texto.length > 20);
  return { ejemplos, numero: String(valorCelda(hoja, 'E3', sst)), proyecto: String(valorCelda(hoja, 'AB9', sst)) };
}

/** Número a partir de un texto como "4.006,55", "4006.55" o "70". Vacío o inválido → null. */
export function aNumero(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  // solo el primer número: "3 (105 m2)" → 3; "7 + 2 subterráneos" → 7
  let s = (/-?\d[\d.,]*/.exec(String(v ?? '')) || [''])[0].replace(/[.,]$/, '');
  if (!s) return null;
  if (s.includes('.') && s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); // "17.234" → 17234
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Fecha "dd/mm/aaaa" o "aaaa-mm-dd" → número de serie de Excel. Si no se entiende, devuelve el texto tal cual. */
export function aFechaExcel(v) {
  const s = String(v ?? '').trim();
  let d; let m; let a;
  let r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (r) [, d, m, a] = r;
  else if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) [, a, m, d] = r;
  if (!a) return s || null;
  return (Date.UTC(Number(a), Number(m) - 1, Number(d)) - Date.UTC(1899, 11, 30)) / 86400000;
}

/**
 * Arma el IT: limpia el modelo y escribe los datos nuevos.
 * @param {ArrayBuffer} modelo  el .xlsx del IT modelo
 * @param {object} resultado    lo que devolvió la IA (identificacion, permiso, superficies, cronograma, textos)
 * @param {object} extra        { numero, fecha: Date, uf: number|null, imagenPendiente: (ruta, bytes) => Promise<Uint8Array|null> }
 * @returns {Promise<Uint8Array>} el .xlsx listo
 */
export async function armarExcelIT(modelo, resultado, extra = {}) {
  const zip = await leerZip(modelo);
  const hojas = rutasDeHojas(zip);
  const rutaIT = hojas[HOJA_IT];
  if (!rutaIT) throw new Error(`El modelo no tiene la hoja "${HOJA_IT}".`);

  // 1) Hojas con datos del cliente: vacías (fórmulas intactas). Resto: sin resultados guardados.
  for (const [nombre, ruta] of Object.entries(hojas)) {
    if (!zip.has(ruta)) continue;
    const vaciarTodo = HOJAS_CLIENTE.includes(nombre);
    zip.set(ruta, enc.encode(vaciarHoja(texto(zip, ruta), { soloFormulas: !vaciarTodo })));
  }

  // 2) Hoja IT: datos y textos
  let hoja = texto(zip, rutaIT);
  const poner = (ref, valor) => { hoja = ponerCelda(hoja, ref, valor); };

  poner('E3', extra.numero || '');
  const f = extra.fecha || new Date();
  poner('E4', (Date.UTC(f.getFullYear(), f.getMonth(), f.getDate()) - Date.UTC(1899, 11, 30)) / 86400000);
  poner('E5', extra.uf ?? '');
  poner('AA184', extra.uf ?? '');

  // Identificación en mayúsculas, como en los IT de LEN; el proyecto con sus unidades: "EDIFICIO X (70 DPTOS)".
  const ident = { ...(resultado?.identificacion || {}) };
  for (const k of Object.keys(ident)) ident[k] = String(ident[k] ?? '').trim().toLocaleUpperCase('es-CL');
  const nUnidades = aNumero(resultado?.superficies?.unidades);
  const sigla = /DEPART/.test(ident.clasificacion || '') ? 'DPTOS' : /CASA/.test(ident.clasificacion || '') ? 'CASAS' : /OFICINA/.test(ident.clasificacion || '') ? 'OFICINAS' : '';
  if (ident.proyecto && nUnidades && sigla && !ident.proyecto.includes('(')) ident.proyecto = `${ident.proyecto} (${nUnidades} ${sigla})`;

  for (const [grupo, campos] of Object.entries(DATOS_IT)) {
    const datos = grupo === 'identificacion' ? ident : resultado?.[grupo] || {};
    for (const [campo, celdas] of Object.entries(campos)) {
      let valor = datos[campo] ?? '';
      if (CAMPOS_NUMERICOS.has(campo)) valor = aNumero(valor) ?? '';
      else if (CAMPOS_FECHA.has(campo)) valor = aFechaExcel(valor) ?? '';
      else if (grupo === 'permiso' && campo === 'numero') valor = aNumero(valor) ?? valor;
      for (const ref of [].concat(celdas)) poner(ref, valor);
    }
  }

  const avance = Array.isArray(resultado?.cronograma?.avance_acumulado_pct) ? resultado.cronograma.avance_acumulado_pct : [];
  FILAS_CRONOGRAMA.forEach((fila, bloque) => {
    COLS_CRONOGRAMA.forEach((col, i) => {
      const pct = aNumero(avance[bloque * 12 + i]);
      poner(`${col}${fila}`, pct === null ? '' : Math.round(pct * 10) / 1000);
    });
  });

  for (const ref of CELDAS_A_VACIAR) poner(ref, '');
  for (const t of TEXTOS_IT) poner(t.celda, String(resultado?.textos?.[t.clave] || '').trim());
  zip.set(rutaIT, enc.encode(hoja));

  // 3) Strings compartidos: solo los que se siguen usando (así no viajan textos del proyecto anterior).
  rehacerSharedStrings(zip, Object.values(hojas));

  // 4) Recalcular todo al abrir; sin cadena de cálculo vieja.
  let libro = texto(zip, 'xl/workbook.xml');
  if (/<calcPr\b/.test(libro)) {
    libro = libro.replace(/<calcPr\b([^>]*?)\s*(\/?)>/, (_, attrs, cierre) => `<calcPr${attrs.replace(/\s+fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${cierre ? '/' : ''}>`);
  } else {
    libro = libro.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>');
  }
  // ruta de la carpeta donde se guardó el modelo (trae el nombre del proyecto anterior)
  libro = libro.replace(/<mc:AlternateContent\b[^>]*>(?:(?!<\/mc:AlternateContent>)[\s\S])*?absPath[\s\S]*?<\/mc:AlternateContent>/, '');
  zip.set('xl/workbook.xml', enc.encode(libro));
  if (zip.has('xl/calcChain.xml')) {
    zip.delete('xl/calcChain.xml');
    zip.set('xl/_rels/workbook.xml.rels', enc.encode(texto(zip, 'xl/_rels/workbook.xml.rels').replace(/<Relationship\s[^>]*calcChain[^>]*\/>/, '')));
    zip.set('[Content_Types].xml', enc.encode(texto(zip, '[Content_Types].xml').replace(/<Override\s[^>]*calcChain[^>]*\/>/, '')));
  }

  // 5) Imágenes del proyecto anterior → "imagen pendiente"
  if (extra.imagenPendiente) {
    for (const ruta of [...zip.keys()].filter((r) => /^xl\/media\/.+\.(png|jpe?g)$/i.test(r))) {
      const nueva = await extra.imagenPendiente(ruta, zip.get(ruta));
      if (nueva) zip.set(ruta, nueva);
    }
  }

  return escribirZip(zip);
}

function rehacerSharedStrings(zip, rutasHojas) {
  const xml = texto(zip, 'xl/sharedStrings.xml');
  if (!xml) return;
  const items = [...xml.matchAll(/<si>[\s\S]*?<\/si>/g)].map((m) => m[0]);
  const nuevoIndice = new Map();
  const usados = [];
  let total = 0;
  for (const ruta of rutasHojas) {
    if (!zip.has(ruta)) continue;
    const hoja = texto(zip, ruta).replace(/(<c r="[A-Z]+\d+"[^>]*?\st="s"[^>]*>)\s*<v>(\d+)<\/v>/g, (_, cab, i) => {
      const viejo = Number(i);
      if (!nuevoIndice.has(viejo)) { nuevoIndice.set(viejo, usados.length); usados.push(items[viejo] || '<si><t></t></si>'); }
      total += 1;
      return `${cab}<v>${nuevoIndice.get(viejo)}</v>`;
    });
    zip.set(ruta, enc.encode(hoja));
  }
  const cabecera = (/<sst\b[^>]*>/.exec(xml) || ['<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'])[0]
    .replace(/\s+count="\d+"/, '').replace(/\s+uniqueCount="\d+"/, '').replace(/>$/, ` count="${total}" uniqueCount="${usados.length}">`);
  const inicio = xml.slice(0, xml.indexOf('<sst'));
  zip.set('xl/sharedStrings.xml', enc.encode(`${inicio}${cabecera}${usados.join('')}</sst>`));
}

/** Imagen gris con el texto "Imagen pendiente", del mismo formato que la original (para el navegador). */
export async function imagenPendienteNavegador(ruta) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 800; canvas.height = 500;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#eeeeee'; ctx.fillRect(0, 0, 800, 500);
  ctx.fillStyle = '#888888'; ctx.font = 'bold 40px sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('Imagen pendiente', 400, 260);
  const tipo = /\.jpe?g$/i.test(ruta) ? 'image/jpeg' : 'image/png';
  const blob = await new Promise((ok) => canvas.toBlob(ok, tipo, 0.8));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

export const _paraPruebas = { vaciarHoja, ponerCelda, rehacerSharedStrings, rutasDeHojas };
