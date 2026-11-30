// Subida a Drive de las reuniones grabadas (módulo Reuniones de Control).
//
// Cada obra vincula UNA carpeta de Drive para sus reuniones; adentro, cada reunión
// tiene su carpeta "AAAA-MM-DD Título" con:
//   - parte-001.webm, parte-002.webm… (la grabación, en partes de ~2 minutos)
//   - reunion.json (título, fecha, consentimiento, duración…)
// Nunca se sube dos veces la misma parte: antes de subir se busca si ya está.
import { getReunion, getReunionPartes, updateReunionParte, updateReunion, getObra } from './db.js';
import { findOrCreateDriveFolder, findFileByName, uploadFile, updateFileContent, isSignedIn } from './googleDrive.js';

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
  const obra = await getObra(reunion.obraId);
  if (!obra?.reunionesDriveFolderId) return { subidas: 0, pendientes: faltan.length, motivo: 'sin-carpeta' };

  let carpetaId = reunion.driveFolderId;
  if (!carpetaId) {
    const carpeta = await findOrCreateDriveFolder(obra.reunionesDriveFolderId, nombreCarpeta(reunion));
    carpetaId = carpeta.id;
    await updateReunion(reunionId, { driveFolderId: carpeta.id, driveFolderName: carpeta.name });
  }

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
