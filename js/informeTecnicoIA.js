// Informes técnicos (Banco), etapa 2: Vizor lee los antecedentes de la
// carpeta y la IA devuelve los datos y textos del IT ITAU.
//
// - PDF: se mandan tal cual (la IA lee texto, tablas y planos).
// - Excel: se pasan a texto (CSV por hoja) aquí mismo, con SheetJS.
// - Word (.docx) y PowerPoint (.pptx): se saca el texto aquí mismo.
// - .doc antiguo, imágenes y comprimidos: no se pueden leer → quedan como
//   "no leídos" y se avisa.
// El modelo de estilo (textos de un IT anterior) sale del IT modelo que subió
// la persona, nunca del código de la app.

import { leerZip } from './zipArchivos.js';
import { signIn } from './googleDrive.js';
import { tipoPorId, esArchivoBasura } from './informeTecnicoDocs.js';

const IT_URL = 'https://vizor-reports-ai-avance.flsepulvedaj.workers.dev/ia';

/** Tope de PDF por lectura (la IA acepta ~32 MB por pedido, y el base64 pesa un tercio más). */
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_CHARS_HOJA = 60000;
const MAX_CHARS_ARCHIVO = 150000;

/** Orden en que se priorizan los documentos si no caben todos. */
const PRIORIDAD = ['solicitud', 'permiso', 'modificacion', 'eett', 'presupuesto', 'lista', 'flujo', 'contrato', 'planos',
  'tasacion', 'reduccion', 'cip', 'ceec', 'programa', 'presentacion'];

// ---------------------------------------------------------------------------
// Instrucciones y formato de salida de la IA (viajan con cada pedido: el
// Worker solo pone la llave y reenvía).

/**
 * Modelos para leer los antecedentes. Precio en US$ por millón de tokens
 * (entrada / salida); Haiku cobra más sobre 100 mil tokens de entrada.
 */
export const MODELOS_IT = {
  economico: { id: 'claude-haiku-5-5', nombre: 'Económica (Haiku)', aprox: 'menos de 1 dólar', maxTokens: 128000, effort: 'medium', fallbacks: false },
  completo: { id: 'claude-opus-5-5', nombre: 'Completa (Opus)', aprox: 'unos 2 a 3 dólares', maxTokens: 96000, effort: 'high', fallbacks: true },
};

/** Costo aproximado en US$ de una lectura, según los tokens que informó la IA. */
export function costoLectura(modeloId, uso) {
  const base = costoTokens(modeloId, uso);
  // Cada búsqueda en internet que hace la IA cuesta US$ 0,01.
  return base === null ? null : base + (uso.server_tool_use?.web_search_requests || 0) * 0.01;
}

function costoTokens(modeloId, uso) {
  if (!uso) return null;
  const entrada = (uso.input_tokens || 0) + (uso.cache_creation_input_tokens || 0) + (uso.cache_read_input_tokens || 0);
  const salida = uso.output_tokens || 0;
  if (/haiku-5-5/.test(modeloId || '')) {
    const grande = entrada > 100000;
    return (entrada * (grande ? 0.5 : 0.1) + salida * (grande ? 2.5 : 0.5)) / 1e6;
  }
  if (/opus-5-5/.test(modeloId || '')) return (entrada * 4 + salida * 20) / 1e6;
  if (/sonnet-5-5/.test(modeloId || '')) return (entrada * 2 + salida * 10) / 1e6;
  return null;
}

const IT_SYSTEM = `Eres evaluador técnico de proyectos inmobiliarios en Chile y trabajas en LEN Ingeniería. Preparas el borrador del Informe Técnico (IT) que el banco Itaú pide para financiar un proyecto: lees los antecedentes que entregó la inmobiliaria y llenas los datos, las tablas y los textos del formato "IT ITAU".

Reglas:
- Usa solo lo que dicen los documentos. Nunca inventes cifras, nombres, RUT, fechas ni marcas. Si un dato no está, deja el campo vacío ("") y anótalo en "faltantes" o en "dudas".
- Si dos documentos se contradicen (por ejemplo superficies del permiso vs. cuadro de superficies, o plazos del contrato vs. flujo), usa el más oficial (permiso de edificación > planos aprobados > contrato > presupuesto > presentación comercial), y deja la diferencia escrita en el texto que corresponda y en "dudas".
- Textos: español de Chile, formal y técnico, en tercera persona, igual que los textos de ejemplo del IT anterior que vienen en <ejemplos_de_estilo>. Imita su estructura, nivel de detalle y largo (sin pasarte de un 15% más largo que el ejemplo de la misma sección), pero con el contenido del proyecto nuevo. El ejemplo es de OTRO informe: úsalo SOLO como guía de estilo y redacción. Está prohibido sacar de él cualquier dato (nombres, direcciones, cifras, distancias, comercios, estaciones de metro, fechas, decretos, conclusiones): todo dato debe salir de los antecedentes de este proyecto; si un dato no está en los antecedentes, no lo pongas (o márcalo [COMPLETAR: …]). En los textos las cifras van en formato chileno, como en los ejemplos: punto de miles y coma decimal (4.006,55 m2; UF 103.393,33; 18,55%; Permiso de Edificación N°17.234).
- Textos que dependen del análisis propio del evaluador (cuantías comparadas con su referencia, comparación con costos de mercado): escribe solo lo que se puede afirmar con los datos del cliente y marca cada cifra o juicio que debe poner el evaluador con [COMPLETAR: qué falta]. No inventes valores del evaluador. Los comentarios del evaluador y la conclusión no se piden en esta etapa.
- Especificaciones técnicas: resume por partida con los materiales, marcas y sistemas concretos que dicen las EETT. En "eett_observaciones" anota inconsistencias, partidas que faltan, errores o fechas antiguas de las EETT y diferencias con el presupuesto.
- Campos de datos y tablas (todo lo que no es texto): números sin separador de miles y con punto decimal (4006.55), solo el número, sin unidades. Fechas dd/mm/aaaa.
- Identificación: "cliente" es la razón social de la inmobiliaria; "ejecutivo" y "banca" salen de la solicitud del banco; "clasificacion" es el tipo de unidad principal (DEPARTAMENTO, CASA, OFICINA, etc.); "region" en sigla (RM, V, VIII, etc.). "sistema_estructural_principal" y "..._secundario": solo el sistema en pocas palabras ("Hormigón armado", "Tabiquería"). "pisos", "unidades", "bodegas", "otros": solo el número.
- Cronograma: "avance_acumulado_pct" es el avance físico acumulado mensual del programa del cliente (flujo o carta Gantt), de 0 a 100, un valor por mes desde el mes 1, máximo 36. Si no hay programa mensual, deja la lista vacía.
- Los Excel vienen como texto, una fila por línea: "fila: COLUMNA=valor | COLUMNA=valor". En "tablas.hojas_cliente" indica dónde está cada tabla del cliente (nombre exacto del archivo y de la hoja, filas y letras de columna, tal como aparecen). Vizor copia esas tablas tal cual a las hojas de apoyo del IT, así que las filas y columnas deben ser exactas. En el presupuesto, "fila_inicio" es la primera partida (después de los títulos) y "fila_fin" la última partida, antes de los totales (costo directo, gastos generales, utilidades, IVA). En la lista de precios, las filas de las unidades (departamentos o casas); si la superficie útil y la terraza vienen juntas en una celda ("50,0 + 4"), pon esa columna en "col_sup_util" y deja "col_terraza" vacía. Si una tabla no existe, deja sus campos vacíos.
- Presupuesto: en "capitulos" clasifica cada capítulo (número de ítem de primer nivel, por ejemplo "1", "4") en OP obras preliminares (incluye socalzado, entibaciones y movimiento de tierras), OG obra gruesa, TE terminaciones, IN instalaciones, OE obras exteriores, UR urbanización u OTR otros. En "partidas_gg" pon los números de ítem que en la práctica son gastos generales de obra aunque estén en el costo directo (consumos, aseo permanente y final, grúa, montacargas, andamios, retiro de escombros y excedentes, seguros, oficina central, postventa). Cuantías: en "acero_items", "hormigon_items" y "moldaje_items" pon los números de ítem EXACTOS del presupuesto (columna de ítem, separados por coma, solo partidas con cantidad y total; por ejemplo "4.3.1" o "4.2.1, 4.2.2, 4.2.3") que suman el acero (kg), el hormigón estructural (m3, sin emplantillado) y los moldajes (m2); Vizor arma las fórmulas con esas filas. Pon además sus totales (kg, m3, m2 y UF) como respaldo.
- Venta: locales comerciales, estacionamientos y bodegas a la venta según la lista de precios (los departamentos o casas los copia Vizor desde la lista, por eso se pide dónde está). Si hay bodegas o locales con distinta superficie o precio, una línea por grupo.
- Económico: costos del resumen económico o flujo del cliente, en UF sin IVA: terreno, construcción (CDC con IVA del cliente), ITO, permisos y proyectos, administración, venta y marketing, otros gastos y gastos financieros. "terreno_tasacion_uf" es el valor del terreno según la tasación.
- Imágenes: indica de qué PDF y en qué página (contando desde 1) está el mejor render o imagen de la fachada del proyecto (una página, idealmente solo la imagen), las páginas con las plantas de las tipologías de la presentación comercial (por ejemplo "8-11", se ponen lado a lado), y hasta 6 plantas de arquitectura en orden desde el nivel más bajo al más alto (subterráneos, primer piso, pisos tipo, cubierta), con un título como "PLANTA SUBTERRÁNEO -1" o "PLANTA PISO 3 AL 7".
- "faltantes": documentos o datos que hay que pedir a la inmobiliaria para completar el IT (qué falta y para qué se necesita). "dudas": datos que pusiste pero que el evaluador debe verificar.`;

const T = { type: 'string' };
export const objeto = (campos) => ({ type: 'object', additionalProperties: false, required: campos, properties: Object.fromEntries(campos.map((c) => [c, T])) });
export const lista = (campos) => ({ type: 'array', items: objeto(campos) });
const TEXTOS_CLAVES = ['descripcion_proyecto', 'descripcion_sector', 'obs_mix_precios', 'obs_superficies', 'obs_cuantias', 'obs_costos_comparativos',
  'eett_obra_gruesa', 'eett_terminaciones', 'eett_instalaciones', 'eett_obras_exteriores', 'eett_urbanizacion', 'eett_observaciones',
  'obs_cronograma', 'obs_costos'];
// Los comentarios del evaluador (terreno, proyecto, CDC, costo indirecto, precio de venta, rentabilidad,
// sensibilización) y la conclusión NO se escriben aquí: dependen del cuadro comparativo de costos y del
// análisis del evaluador, que se hacen después.
export const conCampos = (props) => ({ type: 'object', additionalProperties: false, required: Object.keys(props), properties: props });

/** Ejemplo vacío de la estructura (para las instrucciones): textos "" y listas con un elemento de muestra. */
function esqueleto(s) {
  if (s.type === 'object') return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, esqueleto(v)]));
  if (s.type === 'array') return [esqueleto(s.items)];
  return '';
}

/** Deja la respuesta con exactamente la estructura esperada: completa lo que falte y pasa todo a texto. */
function completarSegunEsquema(v, s) {
  if (s.type === 'object') {
    const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    return Object.fromEntries(Object.entries(s.properties).map(([k, sub]) => [k, completarSegunEsquema(o[k], sub)]));
  }
  if (s.type === 'array') return Array.isArray(v) ? v.map((x) => completarSegunEsquema(x, s.items)) : [];
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : String(v);
}

const IT_SCHEMA = conCampos({
  identificacion: objeto(['cliente', 'rut_cliente', 'proyecto', 'direccion', 'constructora', 'rut_constructora', 'comuna', 'region', 'ejecutivo', 'banca', 'rol', 'clasificacion']),
  permiso: objeto(['numero', 'fecha', 'acogido_a', 'superficie_aprobada_m2']),
  superficies: objeto(['fuente', 'terreno_bruto_m2', 'terreno_cedido_m2', 'construida_total_m2', 'comun_sobre_cota_m2', 'bajo_cota_m2',
    'unidades', 'estacionamientos', 'bodegas', 'otros', 'pisos', 'sistema_estructural_principal', 'sistema_estructural_secundario']),
  cronograma: conCampos({ plazo_meses: T, avance_acumulado_pct: { type: 'array', items: T } }),
  tablas: conCampos({
    hojas_cliente: conCampos({
      presupuesto: objeto(['archivo', 'hoja', 'fila_inicio', 'fila_fin', 'col_item', 'col_descripcion', 'col_unidad', 'col_cantidad', 'col_pu', 'col_total']),
      lista_precios: objeto(['archivo', 'hoja', 'fila_inicio', 'fila_fin', 'col_unidad', 'col_piso', 'col_sup_util', 'col_terraza', 'col_sup_total', 'col_tipologia', 'col_precio', 'col_orientacion']),
      gastos_generales: objeto(['archivo', 'hoja']),
      estacionamientos_bodegas: objeto(['archivo', 'hoja']),
      curva_avance: objeto(['archivo', 'hoja']),
    }),
    presupuesto: conCampos({
      fecha: T,
      capitulos: lista(['item', 'categoria']),
      partidas_gg: { type: 'array', items: T },
      costo_directo_uf: T, gastos_generales_uf: T, utilidades_pct: T, utilidades_uf: T, total_neto_uf: T, iva_pct: T, iva_uf: T, total_uf: T,
      cuantias: objeto(['acero_items', 'hormigon_items', 'moldaje_items', 'acero_kg', 'acero_uf', 'hormigon_m3', 'hormigon_uf', 'moldaje_m2', 'moldaje_uf']),
    }),
    venta: conCampos({
      locales: lista(['nombre', 'cantidad', 'sup_m2', 'precio_uf']),
      estacionamientos: objeto(['cantidad', 'sup_m2', 'precio_uf']),
      bodegas: lista(['nombre', 'cantidad', 'sup_m2', 'precio_uf']),
    }),
    economico: objeto(['terreno_cliente_uf', 'terreno_tasacion_uf', 'construccion_uf', 'ito_uf', 'permisos_proyectos_uf', 'administracion_uf',
      'venta_marketing_uf', 'otros_uf', 'gastos_financieros_uf']),
  }),
  imagenes: conCampos({
    render: objeto(['archivo', 'pagina']),
    tipologias: objeto(['archivo', 'pagina']),
    plantas: lista(['archivo', 'pagina', 'titulo']),
  }),
  textos: objeto(TEXTOS_CLAVES),
  faltantes: lista(['que', 'para_que']),
  dudas: { type: 'array', items: T },
});

const ext = (nombre) => (/\.([a-z0-9]+)$/i.exec(nombre || '') || [])[1]?.toLowerCase() || '';

function desescapar(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
}

function recortar(texto, max) {
  return texto.length > max ? `${texto.slice(0, max)}\n[… recortado: el archivo sigue]` : texto;
}

async function textoDeExcel(blob) {
  const XLSX = window.XLSX;
  if (!XLSX) throw new Error('falta el lector de Excel');
  const libro = XLSX.read(await blob.arrayBuffer(), { type: 'array', cellDates: true });
  const partes = [];
  for (const nombre of libro.SheetNames) {
    const hoja = libro.Sheets[nombre];
    if (!hoja || !hoja['!ref']) continue;
    // Una línea por fila, con su número y la letra de cada columna: así la IA
    // puede decir exactamente dónde está cada tabla (Vizor la copia al IT).
    const rango = XLSX.utils.decode_range(hoja['!ref']);
    const lineas = [];
    for (let R = rango.s.r; R <= rango.e.r; R += 1) {
      const celdas = [];
      for (let C = rango.s.c; C <= rango.e.c; C += 1) {
        const c = hoja[XLSX.utils.encode_cell({ r: R, c: C })];
        if (!c || c.v === undefined || c.v === null || c.v === '') continue;
        let v;
        if (c.v instanceof Date) v = c.v.toLocaleDateString('es-CL', { timeZone: 'UTC' });
        else if (typeof c.v === 'number') v = String(Math.round(c.v * 10000) / 10000);
        else v = String(c.v).replace(/\s+/g, ' ').trim();
        if (v) celdas.push(`${XLSX.utils.encode_col(C)}=${v}`);
      }
      if (celdas.length) lineas.push(`${R + 1}: ${celdas.join(' | ')}`);
    }
    if (lineas.length) partes.push(`### Hoja: ${nombre}\n${recortar(lineas.join('\n'), MAX_CHARS_HOJA)}`);
  }
  return recortar(partes.join('\n\n'), MAX_CHARS_ARCHIVO);
}

async function textoDeDocx(blob) {
  const zip = await leerZip(await blob.arrayBuffer());
  const xml = new TextDecoder().decode(zip.get('word/document.xml') || new Uint8Array());
  const texto = xml
    .replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:tc>/g, ' | ').replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return recortar(desescapar(texto).replace(/\n{3,}/g, '\n\n').trim(), MAX_CHARS_ARCHIVO);
}

async function textoDePptx(blob) {
  const zip = await leerZip(await blob.arrayBuffer());
  const laminas = [...zip.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml/.exec(a)[1]) - Number(/(\d+)\.xml/.exec(b)[1]));
  const partes = laminas.map((n, i) => {
    const xml = new TextDecoder().decode(zip.get(n));
    const t = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => desescapar(m[1])).join(' ');
    return `Lámina ${i + 1}: ${t}`;
  });
  return recortar(partes.join('\n'), MAX_CHARS_ARCHIVO);
}

function aBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Prepara los archivos de la carpeta para la IA.
 * @returns {{ documentos: object[], omitidos: string[] }} omitidos = "archivo: motivo"
 */
export async function prepararDocumentos(archivos, alAvanzar = () => {}) {
  const usables = archivos
    .filter((a) => a.blob && !esArchivoBasura(a.nombre) && a.tipo !== 'otro')
    .sort((a, b) => {
      const pa = PRIORIDAD.indexOf(a.tipo); const pb = PRIORIDAD.indexOf(b.tipo);
      return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb) || a.nombre.localeCompare(b.nombre);
    });
  const documentos = [];
  const omitidos = [];
  let pesoPdf = 0;
  // Un .doc que también viene como .docx o PDF (mismo nombre) no se reclama.
  const base = (n) => n.replace(/\.[a-z0-9]+$/i, '').toLowerCase();
  const otrasVersiones = new Set(usables.filter((a) => /\.(docx|pdf)$/i.test(a.nombre)).map((a) => base(a.nombre)));
  for (const [i, a] of usables.entries()) {
    if (ext(a.nombre) === 'doc' && otrasVersiones.has(base(a.nombre))) continue;
    alAvanzar(`Preparando ${i + 1} de ${usables.length}: ${a.nombre}`);
    const tipo = tipoPorId(a.tipo).nombre;
    const e = ext(a.nombre);
    try {
      if (e === 'pdf') {
        if (pesoPdf + a.blob.size > MAX_PDF_BYTES) { omitidos.push(`${a.nombre}: no cupo (los PDF pesan demasiado en total)`); continue; }
        pesoPdf += a.blob.size;
        documentos.push({ nombre: a.nombre, tipo, pdf: aBase64(await a.blob.arrayBuffer()) });
      } else if (['xlsx', 'xlsm', 'xls', 'csv'].includes(e)) {
        documentos.push({ nombre: a.nombre, tipo, texto: await textoDeExcel(a.blob) });
      } else if (e === 'docx') {
        documentos.push({ nombre: a.nombre, tipo, texto: await textoDeDocx(a.blob) });
      } else if (e === 'pptx') {
        documentos.push({ nombre: a.nombre, tipo, texto: await textoDePptx(a.blob) });
      } else if (e === 'txt') {
        documentos.push({ nombre: a.nombre, tipo, texto: recortar(await a.blob.text(), MAX_CHARS_ARCHIVO) });
      } else if (e === 'doc') {
        omitidos.push(`${a.nombre}: Word antiguo (.doc), hay que guardarlo como .docx o PDF`);
      } else {
        omitidos.push(`${a.nombre}: formato que Vizor no lee (.${e || '?'})`);
      }
    } catch (err) {
      console.error('No se pudo leer', a.nombre, err);
      omitidos.push(`${a.nombre}: no se pudo abrir (${err.message || err})`);
    }
  }
  return { documentos, omitidos };
}

/**
 * Contenido del mensaje para la IA: los documentos, los textos de ejemplo del
 * IT modelo y los datos del encargo. El servidor lo reenvía tal cual (no lo abre).
 */
function armarContenido({ informe, documentos, omitidos, ejemplos, faltanEnCarpeta }) {
  const contenido = documentos.map((d) => {
    const title = `${d.nombre}${d.tipo ? ` (${d.tipo})` : ''}`;
    return d.pdf
      ? { type: 'document', title, source: { type: 'base64', media_type: 'application/pdf', data: d.pdf } }
      : { type: 'document', title, source: { type: 'text', media_type: 'text/plain', data: d.texto || '(vacío)' } };
  });
  const textoEjemplos = (ejemplos || []).filter((e) => TEXTOS_CLAVES.includes(e.clave))
    .map((e) => `<ejemplo seccion="${e.clave}" titulo="${e.titulo}">\n${e.texto}\n</ejemplo>`).join('\n');
  const datos = [
    `N° de informe: ${informe.numero || 'por definir'}`,
    `Nombre del proyecto según la carpeta: ${informe.nombre || 'por definir'}`,
    `Fecha del informe: ${new Date().toLocaleDateString('es-CL')}`,
    omitidos.length ? `Archivos de la carpeta que NO se pudieron leer (considéralos al listar faltantes): ${omitidos.join('; ')}` : '',
    faltanEnCarpeta.length ? `Documentos obligatorios que no vienen en la carpeta: ${faltanEnCarpeta.join('; ')}` : '',
  ].filter(Boolean).join('\n');
  contenido.push({ type: 'text', text: `<ejemplos_de_estilo>\n${textoEjemplos || '(sin ejemplos)'}\n</ejemplos_de_estilo>` });
  contenido.push({ type: 'text', text: `<datos_del_encargo>\n${datos}\n</datos_del_encargo>\n\nLee todos los antecedentes y prepara los datos, tablas y textos del IT en el formato indicado.` });
  return contenido;
}

/** Lee el streaming de la IA (SSE de Anthropic) y devuelve el texto completo de la respuesta. */
async function leerStreaming(res, alAvanzar, escribiendo = 'Vizor está escribiendo el informe…') {
  const lector = res.body.getReader();
  const dec = new TextDecoder();
  let buffer = '';
  let texto = '';
  let motivoFin = null;
  let modelo = '';
  let uso = null;
  const bloques = [];
  const procesar = (evento) => {
    const linea = evento.split('\n').find((l) => l.startsWith('data:'));
    if (!linea) return;
    let d;
    try { d = JSON.parse(linea.slice(5).trim()); } catch { return; }
    if (d.type === 'message_start') { modelo = d.message?.model || ''; uso = d.message?.usage || null; }
    if (d.type === 'content_block_delta' && d.delta?.type === 'text_delta') {
      texto += d.delta.text;
      alAvanzar(`${escribiendo} (${Math.round(texto.length / 1000)} mil caracteres)`);
    }
    if (d.type === 'content_block_start') {
      bloques[d.index] = { ...d.content_block };
      if (d.content_block?.type === 'server_tool_use') alAvanzar('Vizor está buscando en internet…');
    }
    if (d.type === 'content_block_delta' && bloques[d.index]) acumularBloque(bloques[d.index], d.delta);
    if (d.type === 'content_block_stop' && bloques[d.index]?.jsonParcial !== undefined) {
      const b = bloques[d.index];
      try { b.input = JSON.parse(b.jsonParcial || '{}'); } catch { b.input = {}; }
      delete b.jsonParcial;
    }
    if (d.type === 'message_delta') {
      motivoFin = d.delta?.stop_reason || motivoFin;
      if (d.usage) uso = { ...(uso || {}), ...d.usage };
    }
    if (d.type === 'error') throw new Error(d.error?.message || 'La IA tuvo un error mientras escribía.');
  };
  for (;;) {
    const { value, done } = await lector.read();
    if (done) break;
    buffer += dec.decode(value, { stream: true });
    let corte;
    while ((corte = buffer.indexOf('\n\n')) >= 0) {
      procesar(buffer.slice(0, corte));
      buffer = buffer.slice(corte + 2);
    }
  }
  if (buffer.trim()) procesar(buffer);
  if (motivoFin === 'refusal') throw new Error('La IA no quiso procesar estos documentos.');
  if (motivoFin === 'max_tokens') {
    const salida = uso?.output_tokens ? ` (escribió ${Math.round(uso.output_tokens / 1000)} mil tokens)` : '';
    throw new Error(`La respuesta de la IA quedó demasiado larga y se cortó${salida}.`);
  }
  if (!texto && motivoFin !== 'pause_turn') throw new Error('La IA no devolvió nada. Prueba de nuevo.');
  return { texto, modelo, uso, motivoFin, bloques: bloques.filter(Boolean) };
}

/** Suma un pedazo del streaming a su bloque (texto, razonamiento, citas o datos de una búsqueda). */
function acumularBloque(b, delta) {
  if (delta?.type === 'text_delta') b.text = (b.text || '') + delta.text;
  else if (delta?.type === 'thinking_delta') b.thinking = (b.thinking || '') + delta.thinking;
  else if (delta?.type === 'signature_delta') b.signature = (b.signature || '') + delta.signature;
  else if (delta?.type === 'citations_delta') b.citations = [...(b.citations || []), delta.citation];
  else if (delta?.type === 'input_json_delta') b.jsonParcial = (b.jsonParcial || '') + delta.partial_json;
}

/**
 * Manda un pedido a la IA (por la ruta /ia del Worker) y espera la respuesta completa.
 * @param {object} cuerpo model, max_tokens y stream van primero: el Worker revisa ese orden.
 */
export async function pedirIA(cuerpo, alAvanzar = () => {}, { espera = 'Vizor está leyendo los documentos…', escribiendo } = {}) {
  if (!navigator.onLine) throw new Error('Sin internet: esto lo hace la IA y necesita conexión.');
  const token = await signIn();
  const inicio = Date.now();
  let recibiendo = false;
  const reloj = setInterval(() => {
    const seg = Math.round((Date.now() - inicio) / 1000);
    alAvanzar(`${espera} (${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, '0')}). Puede tardar varios minutos.`);
  }, 1000);
  try {
    let res;
    try {
      res = await fetch(IT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(cuerpo),
      });
    } catch {
      throw new Error('No se pudo conectar con la IA. Revisa la conexión y prueba de nuevo.');
    }
    if (!res.ok) throw new Error(await motivoDelError(res));
    return await leerStreaming(res, (msg) => {
      if (!recibiendo) { clearInterval(reloj); recibiendo = true; }
      alAvanzar(msg);
    }, escribiendo);
  } finally {
    clearInterval(reloj);
  }
}

async function motivoDelError(res) {
  if (res.status === 404) return 'Falta actualizar el código de la IA en Cloudflare (falta la ruta /ia). Pide que peguen el worker.js nuevo y aprieten Deploy.';
  const cuerpo = await res.text().catch(() => '');
  let motivo = cuerpo;
  try {
    const j = JSON.parse(cuerpo);
    motivo = j.error || cuerpo;
    // El Worker manda en "detalle" la respuesta de Anthropic: se agrega su mensaje para saber la causa.
    let det = '';
    try { det = JSON.parse(j.detalle).error?.message || ''; } catch { det = j.detalle || ''; }
    if (det) motivo += ` Detalle: ${det}`;
  } catch { /* no era JSON */ }
  return motivo || `La IA no pudo responder (error ${res.status}).`;
}

/** Saca el objeto JSON de la respuesta y lo deja con la estructura del esquema. */
export function leerJsonIA(texto, esquema) {
  try {
    return completarSegunEsquema(JSON.parse(texto.slice(texto.indexOf('{'), texto.lastIndexOf('}') + 1)), esquema);
  } catch {
    throw new Error('La respuesta de la IA llegó incompleta o con otro formato. Prueba de nuevo.');
  }
}

/** Instrucción de formato para un esquema (se usa en vez del "format" estricto de la API). */
export function formatoJson(esquema) {
  return `Formato de la respuesta: responde SOLO con un objeto JSON válido (sin texto antes ni después y sin \`\`\`), con exactamente estas claves. Todos los valores son textos (usa "" si no hay dato); las listas pueden tener cero o más elementos con los mismos campos del ejemplo:
${JSON.stringify(esqueleto(esquema))}`;
}

/**
 * Manda los documentos a la IA y devuelve el resultado (datos, textos, faltantes, dudas).
 * @param {object} p { informe, documentos, omitidos, ejemplos, faltanEnCarpeta }
 */
export async function pedirInformeIA({ informe, documentos, omitidos, ejemplos, faltanEnCarpeta, tipo = 'completo' }, alAvanzar = () => {}) {
  const m = MODELOS_IT[tipo] || MODELOS_IT.completo;
  if (!documentos.length) throw new Error('No hay documentos que Vizor pueda leer en esta carpeta.');
  alAvanzar('Enviando los documentos…');
  const inicio = Date.now();
  const respuesta = await pedirIA({
    model: m.id,
    max_tokens: m.maxTokens,
    stream: true,
    ...(m.fallbacks ? { fallbacks: 'default' } : {}),
    // Sin "format" estricto: el esquema del IT es demasiado grande para la gramática de la API.
    // La estructura va en las instrucciones y la app completa lo que falte (completarSegunEsquema).
    system: `${IT_SYSTEM}\n\n${formatoJson(IT_SCHEMA)}`,
    output_config: { effort: m.effort },
    messages: [{ role: 'user', content: armarContenido({ informe, documentos, omitidos, ejemplos, faltanEnCarpeta }) }],
  }, alAvanzar);
  const resultado = leerJsonIA(respuesta.texto, IT_SCHEMA);
  return { resultado, modelo: respuesta.modelo, uso: respuesta.uso, segundos: Math.round((Date.now() - inicio) / 1000) };
}
