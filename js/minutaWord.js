// Arma el Word (.docx) de la minuta en el formato de LEN, a partir de la minuta
// que devuelve la IA (ver vizor-reports-ai-backend, ruta /minuta) y los datos de
// la reunión. Usa la plantilla `plantillas/minuta-len.docx`: los estilos, el
// encabezado con el logo y el pie con la dirección de LEN son los de la minuta
// real; aquí solo se arma el cuerpo, copiando el formato de cada parte.
//
// Dos versiones: "para enviar" (sin las apreciaciones internas) e "interna" (con
// la sección APRECIACIONES INTERNAS DE LEN (NO COMPARTIR)).
import { leerZip, escribirZip } from './zipArchivos.js';

const PLANTILLA = './plantillas/minuta-len.docx';
const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Texto de un "run", respetando saltos de línea. */
function textoRun(texto) {
  return String(texto ?? '')
    .split('\n')
    .map((linea, i) => `${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(linea)}</w:t>`)
    .join('');
}
const run = (texto, extra = '') => `<w:r><w:rPr><w:rFonts w:cs="Arial"/>${extra}</w:rPr>${textoRun(texto)}</w:r>`;

const PARRAFO_PPR = '<w:spacing w:after="100" w:afterAutospacing="1" w:line="240" w:lineRule="auto"/><w:jc w:val="both"/>';

const p = {
  encabezado: (t) => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:bCs/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>${textoRun(t)}</w:r></w:p>`,
  vacioCentrado: () => '<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>',
  titulo: (t) => `<w:p><w:pPr><w:spacing w:after="0"/><w:jc w:val="center"/><w:rPr><w:b/><w:bCs/></w:rPr></w:pPr><w:r><w:rPr><w:b/><w:bCs/></w:rPr>${textoRun(t)}</w:r></w:p>`,
  texto: (t) => `<w:p><w:pPr>${PARRAFO_PPR}</w:pPr>${run(t)}</w:p>`,
  seccion: (t) => `<w:p><w:pPr><w:pStyle w:val="Ttulo1"/></w:pPr>${run(t)}</w:p>`,
  vineta: (t, negrita = '') =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="6"/></w:numPr>${PARRAFO_PPR}</w:pPr>${negrita ? run(`${negrita}: `, '<w:b/>') : ''}${run(t)}</w:p>`,
  leyenda: (t) => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run(t)}</w:p>`,
};

const BORDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="A6A6A6"/>`)
  .join('');

function celda(texto, ancho, { relleno = '', negrita = false, centrado = false, color = '', tam = 17 } = {}) {
  const rpr = `<w:rFonts w:cs="Arial"/>${negrita ? '<w:b/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}<w:sz w:val="${tam}"/><w:szCs w:val="${tam}"/>`;
  return `<w:tc><w:tcPr><w:tcW w:w="${ancho}" w:type="dxa"/>${relleno ? `<w:shd w:val="clear" w:color="auto" w:fill="${relleno}"/>` : ''}<w:vAlign w:val="center"/></w:tcPr>`
    + `<w:p><w:pPr><w:spacing w:before="20" w:after="20"/>${centrado ? '<w:jc w:val="center"/>' : ''}</w:pPr><w:r><w:rPr>${rpr}</w:rPr>${textoRun(texto)}</w:r></w:p></w:tc>`;
}

/** Tabla con la fila de título (fondo oscuro), la de encabezados (amarilla) y las filas de datos (1ª columna gris). */
function tabla(titulo, columnas, anchos, filas) {
  const total = anchos.reduce((s, a) => s + a, 0);
  const trCab = '<w:trPr><w:cantSplit/><w:tblHeader/><w:jc w:val="center"/></w:trPr>';
  const filaTitulo = `<w:tr>${trCab}<w:tc><w:tcPr><w:tcW w:w="${total}" w:type="dxa"/><w:gridSpan w:val="${anchos.length}"/><w:shd w:val="clear" w:color="auto" w:fill="222B35"/><w:vAlign w:val="center"/></w:tcPr>`
    + `<w:p><w:pPr><w:spacing w:before="20" w:after="20"/><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:cs="Arial"/><w:b/><w:color w:val="FFFFFF"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>${textoRun(titulo)}</w:r></w:p></w:tc></w:tr>`;
  const filaCols = `<w:tr>${trCab}${columnas.map((c, i) => celda(c, anchos[i], { relleno: 'FFC000', negrita: true, centrado: true, color: '000000' })).join('')}</w:tr>`;
  const filasDatos = filas
    .map((f) => `<w:tr><w:trPr><w:cantSplit/><w:jc w:val="center"/></w:trPr>${f.map((v, i) => celda(v, anchos[i], i === 0 ? { relleno: 'F2F2F2', negrita: true } : {})).join('')}</w:tr>`)
    .join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${BORDES}</w:tblBorders><w:tblLayout w:type="fixed"/>`
    + '<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>'
    + `<w:tblGrid>${anchos.map((a) => `<w:gridCol w:w="${a}"/>`).join('')}</w:tblGrid>${filaTitulo}${filaCols}${filasDatos}</w:tbl>`;
}

const LEYENDA = 'Elaboración propia en base a la transcripción de la reunión';

/** Cuerpo del documento (XML) para la minuta. */
export function cuerpoMinuta(m, datos, { interna }) {
  const partes = [];
  let nTabla = 0;
  const conLeyenda = (t, texto = LEYENDA) => { nTabla++; partes.push(t, p.leyenda(`Tabla ${nTabla}: ${texto}`)); };

  if (datos.encabezado1) partes.push(p.encabezado(datos.encabezado1));
  if (datos.encabezado2) partes.push(p.encabezado(datos.encabezado2));
  if (datos.encabezado1 || datos.encabezado2) partes.push(p.vacioCentrado());
  partes.push(p.titulo(m.titulo || 'MINUTA DE REUNIÓN'), p.vacioCentrado());
  if (m.resumen) partes.push(p.texto(m.resumen));

  partes.push(p.seccion('DATOS DE LA REUNIÓN'));
  const proxima = (m.proxima_reunion?.descripcion || 'Por definir.').replace(/\s*Temario propuesto:?\s*$/i, '');
  conLeyenda(tabla('Datos de la reunión', ['Campo', 'Detalle'], [2600, 6188], [
    ['Reunión', m.nombre_reunion || datos.titulo || ''],
    ['Fecha y hora', datos.fechaHora || 'Por definir'],
    ['Duración', datos.duracion || 'Por definir'],
    ['Modalidad', datos.modalidad || 'Por definir'],
    ['Convoca', datos.convoca || 'Por definir'],
    ['Proyecto', datos.proyecto || datos.obra || ''],
    ['Redacta', datos.redacta || 'LEN'],
    ['Próxima reunión', proxima],
  ]));

  partes.push(p.seccion('PARTICIPANTES'));
  if (m.participantes?.length) {
    conLeyenda(tabla('Participantes', ['Nombre', 'Organización', 'Rol'], [2900, 1900, 3988], m.participantes.map((x) => [x.nombre, x.organizacion, x.rol])));
  } else partes.push(p.texto('Por definir.'));

  partes.push(p.seccion('OBJETIVO'), p.texto(m.objetivo || 'Por definir.'));

  partes.push(p.seccion('TEMAS TRATADOS'));
  if (m.temas?.length) m.temas.forEach((t) => partes.push(p.vineta(t.detalle, t.tema)));
  else partes.push(p.texto('Sin temas registrados.'));

  partes.push(p.seccion('ACUERDOS'));
  if (m.acuerdos?.length) conLeyenda(tabla('Acuerdos', ['N°', 'Acuerdo'], [700, 8088], m.acuerdos.map((a, i) => [String(i + 1), a])));
  else partes.push(p.texto('No se registraron acuerdos.'));

  partes.push(p.seccion('COMPROMISOS'));
  if (m.compromisos?.length) {
    conLeyenda(tabla('Compromisos', ['N°', 'Compromiso', 'Responsable', 'Plazo'], [600, 4488, 2000, 1700],
      m.compromisos.map((c, i) => [String(i + 1), c.compromiso, c.responsable, c.plazo])));
  } else partes.push(p.texto('No se registraron compromisos.'));

  partes.push(p.seccion('OBSERVACIONES DEL PML'));
  if (m.observaciones_pml?.length) {
    if (m.observaciones_pml_intro) partes.push(p.texto(m.observaciones_pml_intro));
    m.observaciones_pml.forEach((o) => partes.push(p.vineta(o.detalle, o.tema)));
  } else partes.push(p.texto('Sin observaciones.'));

  partes.push(p.seccion('PRÓXIMA REUNIÓN'));
  const temario = m.proxima_reunion?.temario || [];
  partes.push(p.texto(temario.length ? `${proxima} Temario propuesto:` : proxima));
  temario.forEach((t) => partes.push(p.vineta(t)));
  partes.push(p.texto('Se solicita a los asistentes enviar sus observaciones a esta minuta dentro de 3 días hábiles desde su envío. Sin observaciones en ese plazo, se entiende validada.'));

  if (interna) {
    partes.push(p.seccion('APRECIACIONES INTERNAS DE LEN (NO COMPARTIR)'));
    if (m.apreciaciones_intro) partes.push(p.texto(m.apreciaciones_intro));
    if (m.apreciaciones_internas?.length) {
      conLeyenda(tabla('Apreciaciones internas de LEN', ['Tema', 'Apreciación', 'Acción LEN'], [1701, 3969, 3118],
        m.apreciaciones_internas.map((a) => [a.tema, a.apreciacion, a.accion])), 'Elaboración propia');
    } else partes.push(p.texto('Sin apreciaciones internas.'));
  }
  return partes.join('');
}

let plantillaCache = null;
async function plantilla() {
  if (!plantillaCache) {
    const res = await fetch(PLANTILLA);
    if (!res.ok) throw new Error('No se pudo cargar la plantilla de la minuta.');
    plantillaCache = await res.arrayBuffer();
  }
  return leerZip(plantillaCache.slice(0));
}

/** Devuelve el .docx (Blob) de la minuta. `interna` agrega las apreciaciones internas de LEN. */
export async function generarMinutaDocx(minuta, datos, { interna = false } = {}) {
  const zip = await plantilla();
  const doc = new TextDecoder().decode(zip.get('word/document.xml'));
  zip.set('word/document.xml', doc.replace('{{CUERPO}}', cuerpoMinuta(minuta, datos, { interna })));
  const core = new TextDecoder().decode(zip.get('docProps/core.xml'));
  const ahora = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  zip.set('docProps/core.xml', core
    .replace(/<dc:title>[^<]*<\/dc:title>/, `<dc:title>${esc(minuta.titulo || 'Minuta de reunión')}</dc:title>`)
    .replace(/(<dcterms:created[^>]*>)[^<]*/, `$1${ahora}`)
    .replace(/(<dcterms:modified[^>]*>)[^<]*/, `$1${ahora}`));
  return new Blob([escribirZip(zip)], { type: MIME_DOCX });
}

/** Nombre del archivo, ej. "Minuta 2026-11-25 Reunión semanal BID (para enviar).docx". */
export function nombreArchivoMinuta(reunion, interna) {
  return `Minuta ${reunion.fecha} ${reunion.titulo}${interna ? ' (interna LEN)' : ''}.docx`.replace(/[\\/:*?"<>|]+/g, '-');
}
