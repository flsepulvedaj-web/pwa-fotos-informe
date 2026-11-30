// Subir una transcripción ya hecha (ej. la que genera Teams) en vez de transcribir
// la grabación. Formatos:
//  - .docx de Teams ("Descargar como .docx"): bloques "Nombre   0:03" + texto.
//  - .vtt / .srt (Teams "Descargar como .vtt"): marcas de tiempo + <v Nombre>texto</v>.
//  - .txt: el mismo formato de Teams si viene así; si no, cada párrafo es una frase.
// Queda igual que la transcripción propia: reunion.transcripcion = { segmentos, ... }
// con `hablante` en cada frase cuando el archivo lo trae (Teams sí lo trae).
import { zipReadEntry } from './qcPlanParser.js';

const decodificarXml = (s) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');

/** "1:02:03" o "2:14" o "00:02:14.500" → segundos. */
function aSegundos(txt) {
  const partes = txt.trim().replace(',', '.').split(':').map(Number);
  if (partes.some((n) => Number.isNaN(n))) return null;
  return partes.reduce((acc, n) => acc * 60 + n, 0);
}

/** Texto de un .docx con los saltos de línea (<w:br/>) y párrafos como "\n". */
async function textoDeDocx(buffer) {
  const xml = await zipReadEntry(buffer, 'word/document.xml');
  if (!xml) throw new Error('El archivo .docx no se pudo leer.');
  const texto = typeof xml === 'string' ? xml : new TextDecoder().decode(xml);
  return texto
    .split(/<\/w:p>/)
    .map((p) =>
      [...p.matchAll(/<w:br\/>|<w:tab\/>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
        .map((m) => (m[0] === '<w:br/>' ? '\n' : m[0] === '<w:tab/>' ? '   ' : decodificarXml(m[1])))
        .join('')
    )
    .join('\n');
}

// "Nombre Apellido   0:03" (Teams pone 3 espacios) o "Nombre 1:02:03".
const CABECERA = /^(\S.{0,80}?)\s{2,}(\d{1,2}:\d{2}(?::\d{2})?)\s*$/;
const CABECERA_UN_ESPACIO = /^(\S.{0,80}?)\s(\d{1,2}:\d{2}(?::\d{2})?)\s*$/;

/** Formato Teams en texto: líneas de cabecera seguidas del texto. */
function segmentosTipoTeams(texto) {
  const lineas = texto.split(/\r?\n/).map((l) => l.trim());
  for (const patron of [CABECERA, CABECERA_UN_ESPACIO]) {
    const segmentos = [];
    let actual = null;
    for (const l of lineas) {
      const m = l.match(patron);
      if (m) {
        if (actual?.texto) segmentos.push(actual);
        actual = { inicio: aSegundos(m[2]), fin: null, hablante: m[1].trim(), texto: '' };
      } else if (actual && l) {
        actual.texto = actual.texto ? `${actual.texto} ${l}` : l;
      }
    }
    if (actual?.texto) segmentos.push(actual);
    if (segmentos.length >= 2) return segmentos;
  }
  return null;
}

/** .vtt / .srt */
function segmentosDeVtt(texto) {
  const bloques = texto.replace(/\r/g, '').split(/\n\s*\n/);
  const segmentos = [];
  for (const b of bloques) {
    const lineas = b.split('\n');
    const i = lineas.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [ini, fin] = lineas[i].split('-->').map((x) => aSegundos(x.trim().split(/\s/)[0]));
    let cuerpo = lineas.slice(i + 1).join(' ').trim();
    let hablante = '';
    const v = cuerpo.match(/^<v\s+([^>]+)>/);
    if (v) hablante = v[1].trim();
    cuerpo = decodificarXml(cuerpo.replace(/<[^>]+>/g, '')).trim();
    if (!hablante) {
      // Algunos .vtt traen "Nombre: texto".
      const m = cuerpo.match(/^([^:]{2,60}):\s+(.*)$/);
      if (m && !/\d/.test(m[1])) { hablante = m[1].trim(); cuerpo = m[2]; }
    }
    if (!cuerpo) continue;
    // Junta frases seguidas de la misma persona (Teams corta cada pocos segundos).
    const previo = segmentos[segmentos.length - 1];
    if (previo && hablante && previo.hablante === hablante && ini != null && previo.fin != null && ini - previo.fin < 2) {
      previo.texto += ` ${cuerpo}`;
      previo.fin = fin;
    } else {
      segmentos.push({ inicio: ini, fin, hablante, texto: cuerpo });
    }
  }
  return segmentos;
}

/** Último recurso: cada párrafo es una frase, sin tiempos. */
function segmentosPorParrafo(texto) {
  return texto
    .split(/\r?\n\s*\r?\n|\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ inicio: null, fin: null, hablante: '', texto: t }));
}

/**
 * Lee el archivo y devuelve la transcripción lista para guardar en la reunión,
 * o lanza un Error con un mensaje para mostrar.
 */
export async function leerTranscripcionArchivo(archivo) {
  const nombre = archivo.name || 'transcripción';
  const ext = (nombre.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  let segmentos;
  if (ext === 'docx') {
    const texto = await textoDeDocx(await archivo.arrayBuffer());
    segmentos = segmentosTipoTeams(texto) || segmentosPorParrafo(texto);
  } else if (ext === 'vtt' || ext === 'srt') {
    segmentos = segmentosDeVtt(await archivo.text());
  } else if (ext === 'txt' || ext === 'md' || !ext) {
    const texto = await archivo.text();
    segmentos = /-->/.test(texto) ? segmentosDeVtt(texto) : segmentosTipoTeams(texto) || segmentosPorParrafo(texto);
  } else if (ext === 'doc') {
    throw new Error('Ese es un Word antiguo (.doc). Ábrelo en Word y guárdalo como .docx, o descarga la transcripción de Teams como .docx o .vtt.');
  } else {
    throw new Error('Ese tipo de archivo no sirve. Sube la transcripción como .docx, .vtt o .txt (Teams permite descargarla en esos formatos).');
  }
  // Quita la línea "X started transcription" / "inició la transcripción" de Teams.
  segmentos = segmentos.filter((s) => !/(started|stopped) transcription|(inició|detuvo) la transcripción/i.test(s.texto));
  if (!segmentos.length) throw new Error('No se encontró texto en el archivo.');
  const ultimos = segmentos.filter((s) => s.inicio != null);
  const duracionSeg = ultimos.length ? Math.max(...ultimos.map((s) => s.fin ?? s.inicio)) : null;
  return {
    segmentos,
    origen: 'archivo',
    archivo: nombre,
    conHablantes: segmentos.some((s) => s.hablante),
    duracionSeg,
    generadaEn: Date.now(),
  };
}

/** Personas que hablan en la transcripción (si el archivo trae nombres), en orden de aparición. */
export function hablantesDe(transcripcion) {
  return [...new Set((transcripcion?.segmentos || []).map((s) => s.hablante).filter(Boolean))];
}
