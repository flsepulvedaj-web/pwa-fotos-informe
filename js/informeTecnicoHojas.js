// Informes técnicos (Banco), etapa 3: hojas de apoyo del IT.
//
// El IT ITAU saca sus cuadros (mix y precios, cuantías, cuadro de costos,
// costos indirectos) de las hojas VENTA, PPTO y EV ECONOMICA con fórmulas.
// Esas hojas son, en buena parte, copias de los Excel del cliente (lista de
// precios, itemizado del presupuesto, gastos generales, curva) más un resumen
// con fórmulas abajo. Aquí:
//  - se copian las tablas del cliente desde sus Excel (la IA dice en qué hoja,
//    filas y columnas están; los números salen del Excel, no de la IA),
//  - se escriben los resúmenes que la IA saca de los documentos,
//  - y se dejan intactas las fórmulas del resumen, para que el IT se llene.
// Lo que es criterio del evaluador (precios de mercado, reclasificaciones
// finas) queda con el valor del cliente y se avisa en "pendientes".

// ---------------------------------------------------------------------------
// Editor de una hoja (XML de SpreadsheetML), por filas y celdas.

const escaparXml = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

export function colANumero(col) {
  let n = 0;
  for (const ch of col) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
export function numeroACol(n) {
  let s = '';
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/**
 * Mueve las referencias relativas de una fórmula (para expandir fórmulas
 * compartidas). No toca textos entre comillas ni nombres de funciones.
 */
export function desplazarFormula(formula, dFilas, dCols) {
  return formula.split(/("(?:[^"]|"")*"|'(?:[^']|'')*')/).map((parte, i) => {
    if (i % 2 === 1) return parte; // literal o nombre de hoja entre comillas
    return parte.replace(/(?<![A-Za-z0-9_.])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\d(A-Za-z_])/g, (todo, fc, col, ff, fila) => {
      const nc = fc ? col : numeroACol(colANumero(col) + dCols);
      const nf = ff ? fila : String(Number(fila) + dFilas);
      return `${fc}${nc}${ff}${nf}`;
    });
  }).join('');
}

export class EditorHoja {
  constructor(xml) {
    const m = /<sheetData\b[^>]*?(\/>|>([\s\S]*?)<\/sheetData>)/.exec(xml);
    if (!m) throw new Error('Hoja sin datos');
    this.antes = xml.slice(0, m.index);
    this.despues = xml.slice(m.index + m[0].length);
    this.filas = new Map(); // fila → { attrs, celdas: Map(col → { attrs, interior }) }
    for (const f of (m[2] || '').matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const n = Number(/\br="(\d+)"/.exec(f[1])[1]);
      const celdas = new Map();
      for (const c of (f[2] || '').matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        celdas.set(c[1], { attrs: c[2], interior: c[3] ?? null });
      }
      this.filas.set(n, { attrs: f[1].replace(/\s+r="\d+"/, '').replace(/\s+spans="[^"]*"/, ''), celdas });
    }
  }

  celda(ref) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    return this.filas.get(Number(m[2]))?.celdas.get(m[1]) || null;
  }

  esFormula(ref) { const c = this.celda(ref); return !!(c?.interior && /<f[\s>/]/.test(c.interior)); }

  /** Escribe un valor (número o texto) manteniendo el formato; vacío = celda en blanco. Pisa fórmulas. */
  poner(ref, valor) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    const n = Number(m[2]);
    if (!this.filas.has(n)) this.filas.set(n, { attrs: '', celdas: new Map() });
    const fila = this.filas.get(n);
    const previa = fila.celdas.get(m[1]);
    const estilo = previa ? (/\bs="(\d+)"/.exec(previa.attrs) || [])[0] || '' : '';
    const attrs = estilo ? ` ${estilo}` : '';
    if (valor === null || valor === undefined || valor === '' || (typeof valor === 'number' && !Number.isFinite(valor))) {
      fila.celdas.set(m[1], { attrs, interior: null });
    } else if (typeof valor === 'number') {
      fila.celdas.set(m[1], { attrs, interior: `<v>${valor}</v>` });
    } else {
      fila.celdas.set(m[1], { attrs: `${attrs} t="inlineStr"`, interior: `<is><t xml:space="preserve">${escaparXml(valor)}</t></is>` });
    }
  }

  /** Texto de la fórmula de una celda (sin "="), o null. */
  textoFormula(ref) {
    const m = /<f[^>]*>([\s\S]*?)<\/f>/.exec(this.celda(ref)?.interior || '');
    if (!m) return null;
    return m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }

  /** Escribe una fórmula (sin "="). */
  formula(ref, f) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    const n = Number(m[2]);
    if (!this.filas.has(n)) this.filas.set(n, { attrs: '', celdas: new Map() });
    const fila = this.filas.get(n);
    const previa = fila.celdas.get(m[1]);
    const estilo = previa ? (/\bs="(\d+)"/.exec(previa.attrs) || [])[0] || '' : '';
    fila.celdas.set(m[1], { attrs: estilo ? ` ${estilo}` : '', interior: `<f>${escaparXml(f)}</f>` });
  }

  /** Deja en blanco (con su formato) todas las celdas de un rango de filas y columnas. */
  limpiar(fila1, fila2, col1 = 'A', col2 = 'XFD') {
    const c1 = colANumero(col1); const c2 = colANumero(col2);
    for (const [n, fila] of this.filas) {
      if (n < fila1 || n > fila2) continue;
      for (const [col, c] of fila.celdas) {
        const k = colANumero(col);
        if (k < c1 || k > c2) continue;
        const estilo = (/\bs="(\d+)"/.exec(c.attrs) || [])[0] || '';
        fila.celdas.set(col, { attrs: estilo ? ` ${estilo}` : '', interior: null });
      }
    }
  }

  /** Borra todo el contenido de la hoja (también formatos de celda) y las celdas combinadas. */
  vaciarTodo() {
    this.filas = new Map();
    this.despues = this.despues
      .replace(/<mergeCells\b[\s\S]*?<\/mergeCells>/, '')
      .replace(/<conditionalFormatting\b[\s\S]*?<\/conditionalFormatting>/g, '');
  }

  /** Convierte las fórmulas compartidas en fórmulas normales (para poder borrar celdas sin romper otras). */
  expandirCompartidas() {
    const maestras = new Map();
    for (const [n, fila] of this.filas) {
      for (const [col, c] of fila.celdas) {
        const m = c.interior && /<f\b([^>]*\bt="shared"[^>]*)>([\s\S]*?)<\/f>/.exec(c.interior);
        if (m) maestras.set((/\bsi="(\d+)"/.exec(m[1]) || [])[1], { fila: n, col: colANumero(col), formula: m[2] });
      }
    }
    for (const [n, fila] of this.filas) {
      for (const [col, c] of fila.celdas) {
        if (!c.interior || !/\bt="shared"/.test(c.interior)) continue;
        c.interior = c.interior.replace(/<f\b([^>]*)(?:\/>|>([\s\S]*?)<\/f>)/, (todo, attrs, texto) => {
          if (texto) return `<f>${texto}</f>`; // maestra
          const si = (/\bsi="(\d+)"/.exec(attrs) || [])[1];
          const ma = maestras.get(si);
          if (!ma) return todo;
          return `<f>${desplazarFormula(ma.formula, n - ma.fila, colANumero(col) - ma.col)}</f>`;
        });
      }
    }
  }

  /** Quita los resultados guardados de las fórmulas (Excel recalcula al abrir). */
  quitarResultados() {
    for (const fila of this.filas.values()) {
      for (const c of fila.celdas.values()) {
        if (!c.interior || !/<f[\s>/]/.test(c.interior)) continue;
        c.interior = c.interior.replace(/<v(?:\s[^>]*)?>[\s\S]*?<\/v>/, '').replace(/<is>[\s\S]*?<\/is>/, '');
        c.attrs = c.attrs.replace(/\s+t="[^"]*"/, '');
      }
    }
  }

  /** Cambia texto en todas las fórmulas de la hoja (p. ej. rangos). */
  reemplazarEnFormulas(re, reemplazo) {
    for (const fila of this.filas.values()) {
      for (const c of fila.celdas.values()) {
        if (c.interior && /<f[\s>]/.test(c.interior)) {
          c.interior = c.interior.replace(/(<f\b[^>]*>)([\s\S]*?)(<\/f>)/, (_, a, f, z) => a + f.replace(re, reemplazo) + z);
        }
      }
    }
  }

  aXml() {
    const filas = [...this.filas.entries()].sort((a, b) => a[0] - b[0]).map(([n, fila]) => {
      const celdas = [...fila.celdas.entries()].sort((a, b) => colANumero(a[0]) - colANumero(b[0]))
        .map(([col, c]) => (c.interior === null ? `<c r="${col}${n}"${c.attrs}/>` : `<c r="${col}${n}"${c.attrs}>${c.interior}</c>`)).join('');
      return `<row r="${n}"${fila.attrs}>${celdas}</row>`;
    }).join('');
    return `${this.antes}<sheetData>${filas}</sheetData>${this.despues}`;
  }
}

// ---------------------------------------------------------------------------
// Lectura de los Excel del cliente (SheetJS)

/** Número desde un texto "4.006,55", "4006.55", "1.047,57 UF". Vacío → null. */
export function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = (/-?\d[\d.,]*/.exec(String(v ?? '')) || [''])[0].replace(/[.,]$/, '');
  if (!s) return null;
  if (s.includes('.') && s.includes(',')) s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  else if (s.includes(',')) s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

const limpiarCol = (c) => String(c || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
const filaNum = (f) => { const n = num(f); return n && n > 0 ? Math.round(n) : null; };

/** Busca la hoja que dijo la IA (nombre de archivo y hoja, con tolerancia a diferencias menores). */
export function buscarHoja(libros, ref) {
  if (!ref?.hoja && !ref?.archivo) return null;
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  const entradas = Object.entries(libros || {});
  const libro = entradas.find(([n]) => norm(n) === norm(ref.archivo))
    || entradas.find(([n]) => norm(n).includes(norm(ref.archivo)) || norm(ref.archivo).includes(norm(n)))
    || (ref.archivo ? null : entradas.find(([, l]) => l.SheetNames.some((h) => norm(h) === norm(ref.hoja))));
  if (!libro) return null;
  const wb = libro[1];
  const hoja = wb.SheetNames.find((h) => norm(h) === norm(ref.hoja)) || (ref.hoja ? null : wb.SheetNames[0]);
  return hoja ? wb.Sheets[hoja] : null;
}

function valorDe(ws, col, fila) {
  if (!ws || !col || !fila) return null;
  const c = ws[`${col}${fila}`];
  if (!c || c.v === undefined || c.v === null) return null;
  return c.v;
}
const textoDe = (ws, col, fila) => { const v = valorDe(ws, col, fila); return v === null ? '' : (v instanceof Date ? v.toLocaleDateString('es-CL', { timeZone: 'UTC' }) : String(v).trim()); };
const fechaSerial = (d) => (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(1899, 11, 30)) / 86400000;

/** Copia una hoja del cliente tal cual (solo valores) en una hoja del IT vacía. */
export function pegarHoja(editor, ws) {
  editor.vaciarTodo();
  if (!ws || !ws['!ref']) return 0;
  const XLSX = globalThis.XLSX || globalThis.window?.XLSX;
  const r = XLSX.utils.decode_range(ws['!ref']);
  let n = 0;
  for (let R = r.s.r; R <= Math.min(r.e.r, 3000); R += 1) {
    for (let C = r.s.c; C <= Math.min(r.e.c, 60); C += 1) {
      const ref = XLSX.utils.encode_cell({ r: R, c: C });
      const c = ws[ref];
      if (!c || c.v === undefined || c.v === null || c.v === '') continue;
      editor.poner(ref, c.v instanceof Date ? fechaSerial(c.v) : typeof c.v === 'boolean' ? String(c.v) : c.v);
      n += 1;
    }
  }
  return n;
}

// ---------------------------------------------------------------------------
// VENTA: lista de precios → mix por tipología (filas 108-111), locales
// (115-117), estacionamientos (122) y bodegas (125-129).

const FILAS_TIPO = [108, 109, 110, 111];
const FILAS_LOCAL = [115, 116, 117];
const FILAS_BODEGA = [125, 126, 127, 128, 129];
const COLS_RESUMEN = ['E', 'F', 'G', 'H', 'I', 'J', 'K', 'M', 'N', 'P', 'Q', 'R', 'S', 'T', 'V'];

const fmt1 = (n) => (n === null || n === undefined ? '' : Number(n).toLocaleString('es-CL', { maximumFractionDigits: 2 }));
const redondear = (n, d = 2) => (n === null || n === undefined ? null : Math.round(n * 10 ** d) / 10 ** d);

/** Lee las unidades de la lista de precios del cliente con el mapa de columnas que dio la IA. */
export function leerUnidades(ws, mapa) {
  if (!ws || !mapa) return [];
  const f1 = filaNum(mapa.fila_inicio); const f2 = filaNum(mapa.fila_fin);
  if (!f1 || !f2) return [];
  const col = (k) => limpiarCol(mapa[k]);
  const unidades = [];
  for (let f = f1; f <= Math.min(f2, f1 + 3000); f += 1) {
    const unidad = textoDe(ws, col('col_unidad'), f);
    const precio = num(valorDe(ws, col('col_precio'), f));
    const tipologia = textoDe(ws, col('col_tipologia'), f).replace(/\s+/g, ' ');
    if (!unidad || !precio || !tipologia) continue;
    if (/estac|bodega/i.test(tipologia)) continue;
    let util = valorDe(ws, col('col_sup_util'), f);
    let terraza = num(valorDe(ws, col('col_terraza'), f));
    if (typeof util === 'string' && util.includes('+')) {
      const [a, b] = util.split('+');
      util = num(a); if (terraza === null) terraza = num(b);
    } else util = num(util);
    const total = num(valorDe(ws, col('col_sup_total'), f)) ?? ((util ?? 0) + (terraza ?? 0) || null);
    unidades.push({
      piso: textoDe(ws, col('col_piso'), f), unidad, util, terraza: terraza ?? 0, total, tipologia, precio,
      orientacion: textoDe(ws, col('col_orientacion'), f),
    });
  }
  return unidades;
}

function filaEnCero(ed, fila) {
  ed.poner(`B${fila}`, '');
  for (const c of COLS_RESUMEN) ed.poner(`${c}${fila}`, 0);
}

/**
 * Llena la hoja VENTA. Devuelve { tipologias: [{etiqueta, programa}], avisos: [] }.
 * @param {EditorHoja} ed
 */
export function llenarVenta(ed, { unidades, venta }) {
  const avisos = [];
  ed.expandirCompartidas();
  ed.quitarResultados();
  ed.limpiar(1, 100);
  // Muestras de mercado (etapa 4): se borran los datos del proyecto anterior, quedan las fórmulas.
  ed.limpiar(143, 260);

  const deptos = unidades.filter((u) => !/local|comercial/i.test(u.tipologia));
  const localesLista = unidades.filter((u) => /local|comercial/i.test(u.tipologia));

  // Tipologías: hasta 4 filas en el resumen; si hay más, las de menos unidades se juntan en la cuarta.
  const grupos = new Map();
  for (const u of deptos) {
    const g = grupos.get(u.tipologia) || { etiqueta: u.tipologia, n: 0, sup: 0, precio: 0 };
    g.n += 1; g.sup += u.total || 0; g.precio += u.precio;
    grupos.set(u.tipologia, g);
  }
  let tipos = [...grupos.values()];
  if (tipos.length > 4) {
    tipos.sort((a, b) => b.n - a.n);
    const resto = tipos.slice(3);
    const etiqueta = `Otras (${resto.map((t) => t.etiqueta).join(', ')})`;
    for (const u of deptos) if (resto.some((t) => t.etiqueta === u.tipologia)) u.tipologia = etiqueta;
    tipos = [...tipos.slice(0, 3), resto.reduce((a, t) => ({ etiqueta, n: a.n + t.n, sup: a.sup + t.sup, precio: a.precio + t.precio }), { etiqueta, n: 0, sup: 0, precio: 0 })];
    avisos.push(`Hay más de 4 tipologías; en el IT se juntaron ${resto.map((t) => t.etiqueta).join(', ')} en una sola fila.`);
  }
  tipos.sort((a, b) => a.sup / a.n - b.sup / b.n);

  // Lista de unidades: desde la fila 3 (como el IT modelo); si no caben antes de la fila 86, desde la 300.
  const inicio = deptos.length <= 83 ? 3 : 300;
  deptos.forEach((u, i) => {
    const f = inicio + i;
    ed.poner(`A${f}`, u.piso);
    ed.poner(`B${f}`, i + 1);
    ed.poner(`C${f}`, u.unidad);
    ed.poner(`D${f}`, u.util !== null ? `${fmt1(u.util)} + ${fmt1(u.terraza)}` : '');
    ed.poner(`E${f}`, redondear(u.total));
    ed.poner(`G${f}`, u.tipologia);
    ed.poner(`H${f}`, u.precio);
    ed.poner(`I${f}`, u.total ? redondear(u.precio / u.total, 2) : '');
    ed.poner(`J${f}`, u.orientacion);
  });
  ed.poner('B1', 'PISO'); ed.poner('C1', 'UNIDAD'); ed.poner('D1', 'M2 ÚTIL + TERRAZA'); ed.poner('E1', 'M2');
  ed.poner('G1', 'TIPOLOGÍA'); ed.poner('H1', 'PRECIO'); ed.poner('I1', 'UF/M2'); ed.poner('J1', 'ORIENTACIÓN');
  const fin = inicio + Math.max(deptos.length, 1) - 1;
  if (inicio !== 3 || fin !== 85) {
    // Las fórmulas del resumen cuentan las filas 3 a 85 de la lista.
    ed.reemplazarEnFormulas(/\$([A-Z]+)\$[23]:\$([A-Z]+)\$85\b/g, `$$$1$$${inicio}:$$$2$$${Math.max(fin, inicio)}`);
  }
  const filaTotal = inicio === 3 ? 87 : fin + 2;
  ed.poner(`B${filaTotal}`, 'Total deptos');
  ed.poner(`C${filaTotal}`, deptos.length);
  ed.poner(`E${filaTotal}`, redondear(deptos.reduce((s, u) => s + (u.total || 0), 0)));
  ed.poner(`H${filaTotal}`, deptos.reduce((s, u) => s + u.precio, 0));

  // Resumen por tipología. La columna V es el UF/m2 del evaluador (sale de las
  // muestras de mercado, etapa 4): queda vacía hasta que el evaluador la defina.
  const tipologias = [];
  FILAS_TIPO.forEach((fila, i) => {
    const t = tipos[i];
    if (!t) { filaEnCero(ed, fila); ed.poner(`D${fila}`, ''); return; }
    const programa = /estudio/i.test(t.etiqueta) ? 'ESTUDIO' : t.etiqueta.replace(/\s*\+\s*/g, ' ').toUpperCase();
    ed.poner(`B${fila}`, t.etiqueta);
    ed.poner(`D${fila}`, programa);
    ed.poner(`V${fila}`, '');
    tipologias.push({ etiqueta: t.etiqueta, programa });
  });
  if (!deptos.length) avisos.push('No se pudo leer la lista de precios del cliente: el mix de la hoja VENTA quedó vacío.');

  // Locales (hasta 3 filas)
  let locales = (venta?.locales || []).map((l) => ({ nombre: l.nombre || 'Local', cantidad: num(l.cantidad) || 1, sup: num(l.sup_m2), precio: num(l.precio_uf) }))
    .filter((l) => l.precio);
  if (!locales.length) locales = localesLista.map((u) => ({ nombre: `Local ${u.unidad}`, cantidad: 1, sup: u.total, precio: u.precio }));
  if (locales.length > 3) {
    const resto = locales.slice(2);
    const n = resto.reduce((s, l) => s + l.cantidad, 0);
    locales = [...locales.slice(0, 2), { nombre: 'Otros locales', cantidad: n, sup: resto.reduce((s, l) => s + (l.sup || 0) * l.cantidad, 0) / n, precio: resto.reduce((s, l) => s + l.precio * l.cantidad, 0) / n }];
  }
  llenarGrupo(ed, FILAS_LOCAL, 118, locales);

  // Estacionamientos (fila 122)
  const e = venta?.estacionamientos || {};
  const nEst = num(e.cantidad) || 0;
  if (nEst > 0) {
    ed.poner('E122', nEst);
    ed.poner('F122', num(e.sup_m2) || 12.5);
    ed.poner('G122', num(e.precio_uf) || 0);
    ed.poner('V122', '');
  } else {
    filaEnCero(ed, 122);
    for (const c of ['E', 'F', 'G', 'J', 'M', 'P', 'R', 'T']) ed.poner(`${c}123`, 0);
  }

  // Bodegas (hasta 5 filas)
  let bodegas = (venta?.bodegas || []).map((b) => ({ nombre: b.nombre || 'Bodegas', cantidad: num(b.cantidad) || 1, sup: num(b.sup_m2), precio: num(b.precio_uf) }))
    .filter((b) => b.precio);
  if (bodegas.length > 5) {
    const resto = bodegas.slice(4);
    const n = resto.reduce((s, b) => s + b.cantidad, 0);
    bodegas = [...bodegas.slice(0, 4), { nombre: 'Otras bodegas', cantidad: n, sup: resto.reduce((s, b) => s + (b.sup || 0) * b.cantidad, 0) / n, precio: resto.reduce((s, b) => s + b.precio * b.cantidad, 0) / n }];
  }
  llenarGrupo(ed, FILAS_BODEGA, 130, bodegas, 'Bodegas');

  // Columnas del evaluador (P a U) en 0 mientras la columna V (precio del evaluador) esté vacía:
  // así el IT no muestra números sin sentido antes del análisis de mercado.
  for (const fila of [...FILAS_TIPO, ...FILAS_LOCAL, 122, ...FILAS_BODEGA]) {
    for (const c of ['P', 'Q', 'R', 'S', 'T', 'U']) {
      const f = ed.textoFormula(`${c}${fila}`);
      if (f && !f.startsWith(`IF($V${fila}=""`)) ed.formula(`${c}${fila}`, `IF($V${fila}="",0,${f})`);
    }
  }

  return { tipologias, avisos, unidades: deptos.length };
}

/** Filas de unidades secundarias (locales, bodegas): nombre, cantidad, superficie y precio; las sobrantes en cero. */
function llenarGrupo(ed, filas, filaTotal, items, nombreBase) {
  filas.forEach((fila, i) => {
    const it = items[i];
    if (!it) { filaEnCero(ed, fila); return; }
    ed.poner(`B${fila}`, nombreBase && !/bodega/i.test(it.nombre) ? `${nombreBase} ${it.nombre}` : it.nombre);
    ed.poner(`E${fila}`, it.cantidad);
    ed.poner(`F${fila}`, redondear(it.sup) ?? 0);
    ed.poner(`G${fila}`, it.precio);
    // Columna V = precio del evaluador: vacía hasta el análisis de mercado.
    ed.poner(`V${fila}`, '');
  });
  if (!items.length) for (const c of ['F', 'G', 'M', 'P', 'R']) ed.poner(`${c}${filaTotal}`, 0);
}

// ---------------------------------------------------------------------------
// PPTO: itemizado del cliente (filas 7-417) con su clasificación por partida,
// totales (418-424), cuantías (S11:X23) y el resumen con fórmulas (431+).

const CATEGORIAS = new Set(['OP', 'OG', 'TE', 'IN', 'OE', 'UR', 'OTR1', 'OTR2']);

/** "4.3.1." / " 4.3.1 " → "4.3.1" para comparar ítems del presupuesto. */
function normItem(t) { return String(t || '').trim().replace(/\.+$/, ''); }

export function llenarPpto(ed, { ws, mapa, ppto, superficie, unidades, uf }) {
  const avisos = [];
  ed.expandirCompartidas();
  ed.quitarResultados();
  ed.limpiar(1, 424, 'A', 'R');

  const cap = new Map();
  for (const c of ppto?.capitulos || []) {
    let cat = String(c.categoria || '').toUpperCase().trim();
    if (cat === 'OTR') cat = 'OTR1';
    if (CATEGORIAS.has(cat)) cap.set(String(c.item || '').trim().replace(/\.$/, ''), cat);
  }
  const gg = new Set((ppto?.partidas_gg || []).map((p) => String(p).trim().replace(/\.$/, '')));

  ed.poner('B2', 'Itemizado de Presupuesto');
  ed.poner('B3', ppto?.fecha ? `Fecha: ${ppto.fecha}` : '');
  ['Item', 'Descripción de Partidas', 'Unidad', 'Cantidad', 'PU (UF)', 'Total (UF)'].forEach((t, i) => ed.poner(`${'BCDEFG'[i]}6`, t));
  ed.poner('M6', 'CL'); ed.poner('N6', 'EV'); ed.poner('P6', 'INCIDENCIA');

  // Filas del cliente
  const col = (k) => limpiarCol(mapa?.[k]);
  const f1 = filaNum(mapa?.fila_inicio); const f2 = filaNum(mapa?.fila_fin);
  const filas = [];
  if (ws && f1 && f2) {
    for (let f = f1; f <= Math.min(f2, f1 + 5000); f += 1) {
      const item = textoDe(ws, col('col_item'), f);
      const desc = textoDe(ws, col('col_descripcion'), f);
      if (!item && !desc) continue;
      filas.push({
        item, desc, unidad: textoDe(ws, col('col_unidad'), f),
        cantidad: valorDe(ws, col('col_cantidad'), f), pu: num(valorDe(ws, col('col_pu'), f)), total: num(valorDe(ws, col('col_total'), f)),
      });
    }
  }
  let usar = filas;
  const espacio = 417 - 7 + 1;
  if (usar.length > espacio) usar = filas.filter((r) => r.total || !/\./.test(r.item));
  if (usar.length > espacio) {
    usar = usar.slice(0, espacio);
    avisos.push('El presupuesto del cliente tiene más partidas de las que caben en la hoja PPTO; se copiaron las primeras.');
  }
  let sumaCd = 0;
  let sinCategoria = 0;
  const filaDeItem = new Map();
  const hojas = [];
  usar.forEach((r, i) => {
    const f = 7 + i;
    if (r.item) filaDeItem.set(normItem(r.item), f);
    ed.poner(`B${f}`, r.item);
    ed.poner(`C${f}`, r.desc);
    ed.poner(`D${f}`, r.unidad);
    ed.poner(`E${f}`, typeof r.cantidad === 'number' ? r.cantidad : (r.cantidad ?? ''));
    ed.poner(`F${f}`, r.pu ?? '');
    ed.poner(`G${f}`, r.total ?? '');
    const esPartida = r.item && /\d/.test(r.item) && r.total && !/^(sub)?total/i.test(r.desc);
    const esHoja = esPartida && !usar.slice(i + 1).some((o) => o.item.startsWith(`${r.item}.`) && o.total);
    if (!esHoja) return;
    const capitulo = r.item.split('.')[0].trim();
    const cat = cap.get(capitulo);
    const nItem = r.item.replace(/\.$/, '');
    hojas.push({ fila: f, item: nItem, desc: r.desc, unidad: r.unidad, total: r.total, gg: gg.has(nItem) });
    if (!cat) { sinCategoria += 1; return; }
    ed.poner(`M${f}`, cat);
    ed.poner(`N${f}`, gg.has(nItem) ? 'GG' : cat);
    if (gg.has(nItem)) ed.poner(`A${f}`, 'GG');
    sumaCd += r.total;
  });
  if (!usar.length) avisos.push('No se pudo copiar el itemizado del presupuesto (hoja PPTO): el cuadro de costos queda con los totales informados.');
  if (sinCategoria) avisos.push(`${sinCategoria} partidas del presupuesto quedaron sin clasificar (columna M de PPTO).`);

  // Totales del presupuesto del cliente
  const cd = num(ppto?.costo_directo_uf) ?? (sumaCd || null);
  const ggUf = num(ppto?.gastos_generales_uf);
  const utPct = num(ppto?.utilidades_pct);
  const utUf = num(ppto?.utilidades_uf) ?? (cd && utPct !== null ? cd * utPct / 100 : null);
  const ivaPct = num(ppto?.iva_pct);
  const neto = num(ppto?.total_neto_uf) ?? (cd !== null ? cd + (ggUf || 0) + (utUf || 0) : null);
  const ivaUf = num(ppto?.iva_uf) ?? (neto !== null && ivaPct !== null ? neto * ivaPct / 100 : null);
  const total = num(ppto?.total_uf) ?? (neto !== null ? neto + (ivaUf || 0) : null);
  if (cd && sumaCd && Math.abs(cd - sumaCd) / cd > 0.005) {
    avisos.push(`La suma de las partidas clasificadas (UF ${fmt1(redondear(sumaCd))}) no calza con el costo directo del presupuesto (UF ${fmt1(cd)}): revisar la clasificación en la hoja PPTO.`);
  }
  ed.poner('C418', 'TOTAL COSTO DIRECTO'); ed.poner('G418', cd ?? '');
  ed.poner('A419', 'GGG'); ed.poner('C419', '     GASTOS GENERALES'); ed.poner('D419', '%');
  ed.poner('E419', cd && ggUf !== null ? ggUf / cd : ''); ed.poner('G419', ggUf ?? ''); ed.poner('M419', 'GGG'); ed.poner('N419', 'GGG');
  ed.poner('C420', '     UTILIDADES'); ed.poner('D420', '%'); ed.poner('E420', utPct !== null ? utPct / 100 : '');
  ed.poner('G420', utUf ?? ''); ed.poner('M420', 'UT'); ed.poner('N420', 'UT');
  ed.poner('C421', 'TOTAL NETO'); ed.poner('G421', neto ?? '');
  ed.poner('C423', 'IVA ESTIMADO PROYECTO'); ed.poner('D423', '%'); ed.poner('E423', ivaPct !== null ? ivaPct / 100 : ''); ed.poner('G423', ivaUf ?? '');
  ed.poner('C424', 'TOTAL'); ed.poner('G424', total ?? '');
  if (cd) {
    usar.forEach((r, i) => { if (r.total && !/^(sub)?total/i.test(r.desc)) ed.poner(`P${7 + i}`, r.total / cd); });
  }

  // Superficie del cuadro (D459) y cuantías (S11:X23)
  if (superficie) ed.poner('D459', superficie);
  // Cuantías: acero, hormigón y moldaje con fórmulas a las filas del presupuesto (para poder revisarlas);
  // luego las 3 partidas más incidentes que siguen. La columna W (precio del evaluador) y los links
  // quedan vacíos: los pone el evaluador.
  const q = ppto?.cuantias || {};
  const usadas = new Set();
  const estructura = [['13', 'ACERO', 'acero_items', 'acero_kg', 'acero_uf'], ['15', 'HORMIGÓN', 'hormigon_items', 'hormigon_m3', 'hormigon_uf'],
    ['17', 'MOLDAJE', 'moldaje_items', 'moldaje_m2', 'moldaje_uf']];
  for (const [fila, nombre, clave, cant, totalUf] of estructura) {
    const filasPpto = String(q[clave] || '').split(/[,;\s]+/).map(normItem).filter(Boolean)
      .map((it) => filaDeItem.get(it)).filter(Boolean);
    ed.poner(`S${fila}`, nombre);
    if (filasPpto.length) {
      filasPpto.forEach((f) => usadas.add(f));
      ed.formula(`T${fila}`, filasPpto.map((f) => `E${f}`).join('+'));
      ed.formula(`V${fila}`, filasPpto.map((f) => `G${f}`).join('+'));
    } else {
      ed.poner(`T${fila}`, num(q[cant]) ?? '');
      ed.poner(`V${fila}`, num(q[totalUf]) ?? '');
      avisos.push(`Cuantía de ${nombre.toLowerCase()}: no se identificaron sus partidas en el presupuesto; quedó el valor informado, sin fórmula (hoja PPTO).`);
    }
  }
  const esEstructura = (d) => /enfierr|acero|hormig|moldaje/i.test(d || '');
  const incidentes = hojas.filter((h) => !h.gg && !usadas.has(h.fila) && !esEstructura(h.desc) && h.total > 0)
    .sort((a, b) => b.total - a.total).slice(0, 3);
  const unidadesCuantias = [];
  ['19', '21', '23'].forEach((fila, i) => {
    const h = incidentes[i];
    if (!h) { for (const c of 'STV') ed.poner(`${c}${fila}`, ''); unidadesCuantias.push(''); return; }
    ed.poner(`S${fila}`, String(h.desc || '').trim().toLocaleUpperCase('es-CL').slice(0, 30));
    // Partidas globales: se miden por departamento (como en los IT de LEN), ligadas al N° de unidades del IT.
    const global = /^(gl|glb|global|vpf|un\.?\s*gl)$/i.test(String(h.unidad || '').trim()) || !String(h.unidad || '').trim();
    if (global) {
      ed.formula(`T${fila}`, `'IT ITAU'!K118`);
      unidadesCuantias.push('Un');
    } else {
      ed.formula(`T${fila}`, `E${h.fila}`);
      unidadesCuantias.push(String(h.unidad || '').trim());
    }
    ed.formula(`V${fila}`, `G${h.fila}`);
  });
  for (const fila of ['13', '15', '17', '19', '21', '23']) { ed.poner(`W${fila}`, ''); ed.poner(`X${fila}`, ''); }
  if (uf) ed.poner('W6', uf);
  return { avisos, unidadesCuantias };
}

// ---------------------------------------------------------------------------
// EV ECONOMICA: resumen económico del cliente (columna O).

export function llenarEconomico(ed, eco, construccionPpto) {
  ed.quitarResultados();
  ed.limpiar(1, 60, 'A', 'Z');
  const filas = [
    [8, 'TERRENO', num(eco?.terreno_cliente_uf)],
    [10, 'CONSTRUCCIÓN', num(eco?.construccion_uf) ?? construccionPpto ?? null],
    [11, 'ITO EXTERNO', num(eco?.ito_uf)],
    [16, 'PERMISOS - PROYECTOS', num(eco?.permisos_proyectos_uf)],
    [19, 'ADMINISTRACIÓN', num(eco?.administracion_uf)],
    [23, 'VENTA Y MARKETING', num(eco?.venta_marketing_uf)],
    [28, 'OTROS GASTOS', num(eco?.otros_uf)],
    [31, 'GASTOS FINANCIEROS', num(eco?.gastos_financieros_uf)],
  ];
  for (const [f, nombre, v] of filas) { ed.poner(`O${f}`, v ?? 0); ed.poner(`P${f}`, nombre); }
  ed.formula('O33', 'SUM(O8:O31)');
  return filas.some(([, , v]) => v !== null);
}
