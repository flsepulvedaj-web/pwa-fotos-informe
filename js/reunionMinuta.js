// Minuta de una reunión en el formato de LEN: la redacta la IA (Worker
// vizor-reports-ai-backend, ruta /minuta, con Claude) a partir de la
// transcripción, y la app arma el Word (minutaWord.js).
//
// Se guarda en la reunión: reunion.minuta = { contenido, datos, generadaEn, modelo, autor }.
// Algunos datos (encabezado del proyecto, "Redacta", "Proyecto") se recuerdan por
// obra para no escribirlos en cada reunión: obra.minutaPreferencias.
import { updateReunion, updateObra, getReunion } from './db.js';
import { signIn, isSignedIn } from './googleDrive.js';
import { transcripcionComoTexto } from './reunionTranscriptor.js';
import { generarMinutaDocx, nombreArchivoMinuta } from './minutaWord.js';
import { subirArchivoAReunion } from './reunionSync.js';

const MINUTA_URL = 'https://vizor-reports-ai-avance.flsepulvedaj.workers.dev/minuta';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function fechaLarga(iso) {
  const [a, m, d] = String(iso || '').split('-').map(Number);
  return a && m && d ? `${d} de ${MESES[m - 1]} de ${a}` : '';
}

function duracionTexto(seg) {
  if (!seg) return '';
  const min = Math.max(1, Math.round(seg / 60));
  if (min < 60) return `${min} minutos`;
  const h = Math.floor(min / 60);
  const resto = min % 60;
  return `${h} hora${h > 1 ? 's' : ''}${resto ? ` ${resto} minutos` : ''}`;
}

/** Datos de la tabla "Datos de la reunión" que conoce la app (la persona los puede corregir antes de generar). */
export function datosMinutaPorDefecto(reunion, obra) {
  const pref = obra?.minutaPreferencias || {};
  const previos = reunion.minuta?.datos || {};
  const hora = reunion.inicio ? new Date(reunion.inicio).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  const seg = reunion.transcripcion?.duracionSeg || (reunion.duracionMs ? reunion.duracionMs / 1000 : 0);
  return {
    encabezado1: previos.encabezado1 ?? pref.encabezado1 ?? '',
    encabezado2: previos.encabezado2 ?? pref.encabezado2 ?? '',
    titulo: reunion.titulo,
    obra: obra?.name || '',
    fechaHora: previos.fechaHora || `${fechaLarga(reunion.fecha)}${hora ? `, ${hora} hrs (hora de Chile)` : ''}`,
    duracion: previos.duracion || duracionTexto(seg),
    modalidad: previos.modalidad || reunion.modalidad || (reunion.modoGrabacion === 'micro' ? 'Presencial' : 'Virtual (Teams), grabada y transcrita'),
    convoca: previos.convoca || reunion.convoca || '',
    proyecto: previos.proyecto ?? pref.proyecto ?? obra?.name ?? '',
    redacta: previos.redacta ?? pref.redacta ?? 'LEN',
  };
}

/** Pide la minuta a la IA. Devuelve la reunión actualizada. Lanza Error con un mensaje para mostrar. */
export async function generarMinuta({ reunion, obra, datos, instrucciones = '', autor = '' }) {
  if (!reunion.transcripcion?.segmentos?.length) throw new Error('Primero hay que tener la transcripción de la reunión.');
  if (!navigator.onLine) throw new Error('Sin internet: la minuta la redacta la IA y necesita conexión.');
  const token = await signIn();
  const res = await fetch(MINUTA_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      transcripcion: transcripcionComoTexto(reunion.transcripcion),
      conHablantes: !!reunion.transcripcion.conHablantes,
      instrucciones: instrucciones.trim(),
      datos: {
        ...datos,
        encabezado: [datos.encabezado1, datos.encabezado2].filter(Boolean).join(' — '),
        autor,
      },
    }),
  });
  if (!res.ok) {
    const texto = await res.text().catch(() => '');
    let motivo = texto;
    try { motivo = JSON.parse(texto).error || texto; } catch { /* no era JSON */ }
    if (res.status === 404) throw new Error('Falta actualizar el código de la IA en Cloudflare (la ruta /minuta todavía no existe).');
    throw new Error(motivo || `No se pudo generar la minuta (error ${res.status}).`);
  }
  const { minuta, modelo } = await res.json();
  await updateReunion(reunion.id, { minuta: { contenido: minuta, datos, instrucciones, generadaEn: Date.now(), modelo, autor } });
  if (obra) {
    await updateObra(obra.id, {
      minutaPreferencias: { encabezado1: datos.encabezado1, encabezado2: datos.encabezado2, proyecto: datos.proyecto, redacta: datos.redacta },
    });
  }
  return getReunion(reunion.id);
}

/** Word de la minuta (Blob). */
export function wordDeMinuta(reunion, { interna = false } = {}) {
  return generarMinutaDocx(reunion.minuta.contenido, reunion.minuta.datos, { interna });
}

/** Sube las dos versiones del Word a la carpeta de Drive de la reunión. */
export async function subirMinutaADrive(reunionId) {
  const reunion = await getReunion(reunionId);
  if (!reunion?.minuta || !isSignedIn()) return false;
  for (const interna of [false, true]) {
    await subirArchivoAReunion(reunionId, nombreArchivoMinuta(reunion, interna), await wordDeMinuta(reunion, { interna }));
  }
  await updateReunion(reunionId, { minuta: { ...reunion.minuta, enDrive: Date.now() } });
  return true;
}

export { nombreArchivoMinuta };
