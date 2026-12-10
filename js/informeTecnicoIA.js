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

const IT_URL = 'https://vizor-reports-ai-avance.flsepulvedaj.workers.dev/informe-tecnico';

/** Tope de PDF por lectura (la IA acepta ~32 MB por pedido, y el base64 pesa un tercio más). */
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const MAX_CHARS_HOJA = 40000;
const MAX_CHARS_ARCHIVO = 150000;

/** Orden en que se priorizan los documentos si no caben todos. */
const PRIORIDAD = ['solicitud', 'permiso', 'modificacion', 'eett', 'presupuesto', 'lista', 'flujo', 'contrato', 'planos',
  'tasacion', 'reduccion', 'cip', 'ceec', 'programa', 'presentacion'];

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
    const csv = XLSX.utils.sheet_to_csv(hoja, { blankrows: false, dateNF: 'dd/mm/yyyy' })
      .split('\n').map((l) => l.replace(/,+$/, '')).filter((l) => l.replace(/,/g, '').trim()).join('\n');
    if (csv) partes.push(`### Hoja: ${nombre}\n${recortar(csv, MAX_CHARS_HOJA)}`);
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
  const textoEjemplos = (ejemplos || [])
    .map((e) => `<ejemplo seccion="${e.clave}" titulo="${e.titulo}">\n${e.texto}\n</ejemplo>`).join('\n');
  const datos = [
    `N° de informe: ${informe.numero || 'por definir'}`,
    `Nombre del proyecto según la carpeta: ${informe.nombre || 'por definir'}`,
    `Fecha del informe: ${new Date().toLocaleDateString('es-CL')}`,
    omitidos.length ? `Archivos de la carpeta que NO se pudieron leer (considéralos al listar faltantes): ${omitidos.join('; ')}` : '',
    faltanEnCarpeta.length ? `Documentos obligatorios que no vienen en la carpeta: ${faltanEnCarpeta.join('; ')}` : '',
  ].filter(Boolean).join('\n');
  contenido.push({ type: 'text', text: `<ejemplos_de_estilo>\n${textoEjemplos || '(sin ejemplos)'}\n</ejemplos_de_estilo>` });
  contenido.push({ type: 'text', text: `<datos_del_encargo>\n${datos}\n</datos_del_encargo>\n\n<indicaciones_de_formato>\n- En los TEXTOS escribe las cifras en formato chileno, como en los ejemplos: punto de miles y coma decimal (4.006,55 m2; UF 103.393,33; 29,2 m2; 18,55%; Permiso de Edificación N°17.234). Solo en los campos de datos (identificación, permiso, superficies y cronograma) van sin punto de miles y con punto decimal.\n- Largo de cada texto: parecido al del ejemplo de la misma sección, sin pasarse de un 15% más largo. Si hay mucho que decir, prioriza lo más relevante para el banco y deja el detalle en "dudas".\n- En "sistema_estructural_principal" y "sistema_estructural_secundario" pon solo el sistema en pocas palabras (por ejemplo "Hormigón armado", "Tabiquería"). En "pisos", "unidades", "bodegas", "otros" y demás cantidades pon solo el número.\n</indicaciones_de_formato>\n\nLee todos los antecedentes y prepara los datos y textos del IT en el formato indicado.` });
  return contenido;
}

/** Lee el streaming de la IA (SSE de Anthropic) y devuelve el texto completo de la respuesta. */
async function leerStreaming(res, alAvanzar) {
  const lector = res.body.getReader();
  const dec = new TextDecoder();
  let buffer = '';
  let texto = '';
  let motivoFin = null;
  let modelo = '';
  let uso = null;
  const procesar = (evento) => {
    const linea = evento.split('\n').find((l) => l.startsWith('data:'));
    if (!linea) return;
    let d;
    try { d = JSON.parse(linea.slice(5).trim()); } catch { return; }
    if (d.type === 'message_start') { modelo = d.message?.model || ''; uso = d.message?.usage || null; }
    if (d.type === 'content_block_delta' && d.delta?.type === 'text_delta') {
      texto += d.delta.text;
      alAvanzar(`Vizor está escribiendo el informe… (${Math.round(texto.length / 1000)} mil caracteres)`);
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
  if (motivoFin === 'max_tokens') throw new Error('La respuesta de la IA quedó demasiado larga y se cortó.');
  if (!texto) throw new Error('La IA no devolvió nada. Prueba de nuevo.');
  return { texto, modelo, uso };
}

/**
 * Manda los documentos a la IA y devuelve el resultado (datos, textos, faltantes, dudas).
 * @param {object} p { informe, documentos, omitidos, ejemplos, faltanEnCarpeta }
 */
export async function pedirInformeIA({ informe, documentos, omitidos, ejemplos, faltanEnCarpeta }, alAvanzar = () => {}) {
  if (!navigator.onLine) throw new Error('Sin internet: la lectura de documentos la hace la IA y necesita conexión.');
  if (!documentos.length) throw new Error('No hay documentos que Vizor pueda leer en esta carpeta.');
  const token = await signIn();
  alAvanzar('Enviando los documentos…');
  const inicio = Date.now();
  const reloj = setInterval(() => {
    const seg = Math.round((Date.now() - inicio) / 1000);
    alAvanzar(`Vizor está leyendo los documentos… (${Math.floor(seg / 60)}:${String(seg % 60).padStart(2, '0')}). Puede tardar varios minutos.`);
  }, 1000);
  let res;
  try {
    res = await fetch(IT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(armarContenido({ informe, documentos, omitidos, ejemplos, faltanEnCarpeta })),
    });
  } catch (err) {
    clearInterval(reloj);
    throw new Error('No se pudo conectar con la IA. Revisa la conexión y prueba de nuevo.');
  }
  if (!res.ok) {
    clearInterval(reloj);
    const cuerpo = await res.text().catch(() => '');
    let motivo = cuerpo;
    try { motivo = JSON.parse(cuerpo).error || cuerpo; } catch { /* no era JSON */ }
    if (res.status === 404) throw new Error('Falta actualizar el código de la IA en Cloudflare (la ruta /informe-tecnico todavía no existe).');
    throw new Error(motivo || `La IA no pudo leer los documentos (error ${res.status}).`);
  }
  let respuesta;
  try {
    let escribiendo = false;
    respuesta = await leerStreaming(res, (msg) => {
      if (!escribiendo) { clearInterval(reloj); escribiendo = true; }
      alAvanzar(msg);
    });
  } finally {
    clearInterval(reloj);
  }
  let resultado;
  try {
    resultado = JSON.parse(respuesta.texto);
  } catch {
    throw new Error('La respuesta de la IA llegó incompleta. Prueba de nuevo.');
  }
  return { resultado, modelo: respuesta.modelo, uso: respuesta.uso, segundos: Math.round((Date.now() - inicio) / 1000) };
}
