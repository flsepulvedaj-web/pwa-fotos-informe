// Subida a Drive de las reuniones grabadas (módulo Reuniones de Control).
//
// Cada obra vincula UNA carpeta de Drive para sus reuniones; adentro, cada reunión
// tiene su carpeta "AAAA-MM-DD Título" con:
//   - parte-001.webm, parte-002.webm… (la grabación, en partes de ~2 minutos)
//   - reunion.json (título, fecha, consentimiento, duración…)
// Nunca se sube dos veces la misma parte: antes de subir se busca si ya está.
import { getReunion, getReunionPartes, updateReunionParte, updateReunion, getObra, updateObra } from './db.js';
import { findOrCreateDriveFolder, findFileByName, uploadFile, updateFileContent, isSignedIn, DEFAULT_ROOT_FOLDER } from './googleDrive.js';
import { uploadObrasIndex } from './obraSync.js';
import { transcripcionComoTexto } from './reunionTranscriptor.js';

const enCurso = new Map();

export function extensionAudio(mimeType = '') {
  if (mimeType.includes('mp4')) return 'm4a';
  if (mimeType.includes('ogg')) return 'ogg';
  return 'webm';
}

export const nombreParte = (parte) => `parte-${String(parte.n).padStart(3, '0')}.${extensionAudio(parte.mimeType)}`;

function nombreCarpeta(reunion) {
  const titulo = String(reunion.titulo || 'Reunión').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80);
  return `${reunion.fecha || ''} ${titulo}`.trim();
}

export const CARPETA_REUNIONES = 'REUNIONES';

/**
 * Carpeta de Drive de las reuniones de una obra. Si la obra todavía no tiene una
 * (no se eligió otra a mano), se arma sola: Proyectos LEN › REUNIONES › <obra>,
 * y se comparte con el equipo en el índice de obras. Devuelve la obra actualizada.
 */
export async function asegurarCarpetaObra(obra) {
  if (!obra || obra.reunionesDriveFolderId) return obra;
  if (!isSignedIn()) return obra;
  const raiz = await findOrCreateDriveFolder(DEFAULT_ROOT_FOLDER.id, CARPETA_REUNIONES);
  const nombre = String(obra.name || 'Obra').replace(/[\\/:*?"<>|]+/g, '-').trim();
  const carpeta = await findOrCreateDriveFolder(raiz.id, nombre);
  const actualizada = await updateObra(obra.id, {
    reunionesDriveFolderId: carpeta.id,
    reunionesDriveFolderName: `${CARPETA_REUNIONES} › ${carpeta.name}`,
  });
  uploadObrasIndex(); // le llega al resto del equipo
  return actualizada || { ...obra, reunionesDriveFolderId: carpeta.id };
}

/** Sube en segundo plano lo que falte (una subida a la vez por reunión; las llamadas extra se encadenan). */
export function subirPendientesEnFondo(reunionId) {
  const previa = enCurso.get(reunionId) || Promise.resolve();
  const siguiente = previa
    .catch(() => {})
    .then(() => subirPendientes(reunionId))
    .catch((err) => {
      console.error('No se pudo subir la reunión a Drive:', err);
      return { error: err.message };
    });
  enCurso.set(reunionId, siguiente);
  return siguiente;
}

/**
 * Sube a Drive las partes que todavía no están y la ficha de la reunión.
 * Devuelve { subidas, pendientes, motivo? } — motivo 'sin-sesion' o 'sin-carpeta' si no se pudo.
 */
export async function subirPendientes(reunionId) {
  const reunion = await getReunion(reunionId);
  if (!reunion) return { subidas: 0, pendientes: 0 };
  const partes = await getReunionPartes(reunionId);
  const faltan = partes.filter((p) => !p.driveFileId);
  if (!isSignedIn()) return { subidas: 0, pendientes: faltan.length, motivo: 'sin-sesion' };
  const obra = await asegurarCarpetaObra(await getObra(reunion.obraId));
  if (!obra?.reunionesDriveFolderId) return { subidas: 0, pendientes: faltan.length, motivo: 'sin-carpeta' };

  const carpetaId = await carpetaDeReunion(reunion, obra);

  let subidas = 0;
  for (const parte of faltan) {
    const nombre = nombreParte(parte);
    const existente = await findFileByName(carpetaId, nombre);
    const fileId = existente ? existente.id : (await uploadFile(carpetaId, parte.blob, nombre)).id;
    await updateReunionParte(parte.id, { driveFileId: fileId });
    subidas++;
  }

  await subirFicha(carpetaId, await getReunion(reunionId), partes.length);
  return { subidas, pendientes: 0 };
}

// La ficha se reemplaza en cada subida (un solo archivo vigente por reunión).
const fichaIds = new Map();
async function subirFicha(carpetaId, reunion, nPartes) {
  const datos = {
    titulo: reunion.titulo,
    fecha: reunion.fecha,
    modalidad: reunion.modalidad,
    convoca: reunion.convoca,
    estado: reunion.estado,
    consentimiento: reunion.consentimiento,
    inicio: reunion.inicio,
    fin: reunion.fin,
    duracionMs: reunion.duracionMs,
    partes: nPartes,
    actualizado: Date.now(),
  };
  const blob = new Blob([JSON.stringify(datos, null, 2)], { type: 'application/json' });
  let id = fichaIds.get(carpetaId) || (await findFileByName(carpetaId, 'reunion.json'))?.id;
  if (id) await updateFileContent(id, blob);
  else id = (await uploadFile(carpetaId, blob, 'reunion.json')).id;
  fichaIds.set(carpetaId, id);
}

async function carpetaDeReunion(reunion, obra) {
  if (reunion.driveFolderId) return reunion.driveFolderId;
  const carpeta = await findOrCreateDriveFolder(obra.reunionesDriveFolderId, nombreCarpeta(reunion));
  await updateReunion(reunion.id, { driveFolderId: carpeta.id, driveFolderName: carpeta.name });
  return carpeta.id;
}

async function subirOReemplazarArchivo(carpetaId, nombre, blob) {
  const existente = await findFileByName(carpetaId, nombre);
  if (existente) await updateFileContent(existente.id, blob);
  else await uploadFile(carpetaId, blob, nombre);
}

/** Guarda la transcripción en la carpeta de Drive de la reunión (texto legible + datos). */
export async function subirTranscripcion(reunionId) {
  const reunion = await getReunion(reunionId);
  if (!reunion?.transcripcion || !isSignedIn()) return false;
  const obra = await asegurarCarpetaObra(await getObra(reunion.obraId));
  if (!obra?.reunionesDriveFolderId) return false;
  const carpetaId = await carpetaDeReunion(reunion, obra);
  const encabezado = `${reunion.titulo}\n${reunion.fecha} · ${reunion.modalidad || ''}\n${reunion.transcripcion.origen === 'archivo' ? `Transcripción subida desde el archivo "${reunion.transcripcion.archivo}"` : 'Transcripción automática (no distingue quién habla)'}\n\n`;
  await subirOReemplazarArchivo(carpetaId, 'transcripcion.txt', new Blob([encabezado + transcripcionComoTexto(reunion.transcripcion)], { type: 'text/plain' }));
  await subirOReemplazarArchivo(carpetaId, 'transcripcion.json', new Blob([JSON.stringify(reunion.transcripcion, null, 2)], { type: 'application/json' }));
  return true;
}

/** Sube (o reemplaza) un archivo en la carpeta de Drive de la reunión (ej. el Word de la minuta). */
export async function subirArchivoAReunion(reunionId, nombre, blob) {
  const reunion = await getReunion(reunionId);
  if (!reunion || !isSignedIn()) return false;
  const obra = await asegurarCarpetaObra(await getObra(reunion.obraId));
  if (!obra?.reunionesDriveFolderId) return false;
  const carpetaId = await carpetaDeReunion(reunion, obra);
  await subirOReemplazarArchivo(carpetaId, nombre, blob);
  return true;
}
