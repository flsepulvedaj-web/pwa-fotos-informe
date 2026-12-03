import { ROOT_ID, getPendingUploads, getFolder, getChildFolders, createFolder, updateFolder, updatePhoto, getPhotosByFolder, addPhoto, deletePhoto, deleteFolderRecursive, getPhoto, getContentDirtyPhotos } from './db.js';
import { uploadFile, listDriveFolders, createDriveFolder, listDriveFiles, downloadDriveFile, isSignedIn, updateFileContent, moveDriveFile, listDriveImagesWithHash } from './googleDrive.js';
import { rotateImageBlob } from './utils.js';

let syncing = false;
const listeners = new Set();

export function onSyncChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  listeners.forEach((fn) => fn());
}

/**
 * Corre fn sobre cada item, como máximo `limit` a la vez en paralelo (en
 * vez de uno por uno en fila) — con árboles grandes (ej. un edificio de
 * varios pisos) esto reduce mucho la espera, sin mandar cientos de
 * pedidos a la vez a la API de Drive.
 */
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// El motivo del último fallo al subir una foto queda guardado para mostrarlo
// en el aviso de la carpeta: sin esto, "no sube" no dice si es sesión, permiso
// o señal, y hay que adivinar.
const LAST_UPLOAD_ERROR_KEY = 'sync-last-upload-error';

function rememberUploadError(err) {
  try {
    localStorage.setItem(LAST_UPLOAD_ERROR_KEY, String(err?.message || err).slice(0, 200));
  } catch {
    // sin localStorage: solo se pierde el detalle
  }
}

function clearUploadError() {
  try {
    localStorage.removeItem(LAST_UPLOAD_ERROR_KEY);
  } catch {
    // nada que limpiar
  }
}

export function getLastUploadError() {
  try {
    return localStorage.getItem(LAST_UPLOAD_ERROR_KEY);
  } catch {
    return null;
  }
}

function photoFilename(photo) {
  const d = new Date(photo.createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `${photo.title ? photo.title.replace(/[\\/:*?"<>|]+/g, '-') + '-' : ''}${stamp}.jpg`;
}

/**
 * Sube a Drive todas las fotos pendientes de carpetas enlazadas. Se puede
 * llamar tantas veces como se quiera: si ya hay una sincronización en
 * curso, no se solapan.
 */
export async function trySync() {
  if (syncing) return;
  if (!navigator.onLine) return;
  // Nunca se intenta subir en segundo plano si la sesión de Google ya no
  // está vigente: pedir una nueva acá (sin que Pancho haya hecho clic en
  // nada) hace que el navegador muestre la ventanita de conexión sola, una
  // y otra vez. Mejor dejar las fotos en 'pending' — el aviso de "Reintentar"
  // en foldersView.js ya detecta esto y solo ahí, con un clic real, se
  // vuelve a pedir sesión.
  if (!isSignedIn()) return;
  syncing = true;
  try {
    const pending = await getPendingUploads();
    if (pending.length) {
      await holdScreenAwake();
      notify();
    }
    for (const photo of pending) {
      const folder = await getFolder(photo.folderId);
      if (!folder || !folder.driveFolderId) {
        // La carpeta se desenlazó de Drive mientras tanto: ya no aplica.
        await updatePhoto(photo.id, { syncStatus: null });
        notify();
        continue;
      }
      try {
        // Guardar el id del archivo recién creado en Drive es clave: sin
        // esto, la sincronización de fotos "traídas desde Drive" nunca
        // reconocía esta foto como propia y la volvía a descargar como si
        // fuera nueva cada vez que se abría la carpeta — duplicándola.
        const uploaded = await uploadFile(folder.driveFolderId, photo.blob, photoFilename(photo));
        await updatePhoto(photo.id, { syncStatus: 'synced', driveFileId: uploaded.id });
        clearUploadError();
      } catch (err) {
        console.error('Error subiendo foto a Drive:', err);
        rememberUploadError(err);
        await updatePhoto(photo.id, { syncStatus: 'error' });
      }
      notify();
    }
    for (const photo of await getContentDirtyPhotos()) {
      await queuePhotoContentPush(photo.id);
    }
  } finally {
    syncing = false;
    releaseScreen();
  }
}

// Mientras suben fotos se mantiene la pantalla encendida: en el teléfono la
// app se pausa al bloquear la pantalla o salir de ella, y ahí la subida se
// detiene hasta que se vuelve a abrir. Si el teléfono no soporta Wake Lock
// (o lo rechaza) simplemente no pasa nada.
let wakeLock = null;

async function holdScreenAwake() {
  try {
    if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null;
  }
}

function releaseScreen() {
  try {
    wakeLock?.release();
  } catch {
    // ya estaba liberado
  }
  wakeLock = null;
}

// Girar una foto ya subida: se guarda al tiro en el teléfono y el reemplazo
// en Drive va después, en segundo plano — esperar a Drive antes de mostrar
// el giro hacía que cada clic se demorara varios segundos. `contentDirty`
// deja marcado que Drive quedó atrasado, para reintentarlo en trySync si no
// había señal o sesión.
let rotateChain = Promise.resolve();
let contentPushChain = Promise.resolve();
const contentPushTimers = new Map();

export function rotatePhoto(photoId, direction) {
  const run = rotateChain.then(async () => {
    const current = await getPhoto(photoId);
    if (!current) return null;
    const blob = await rotateImageBlob(current.blob, direction);
    const changes = { blob };
    if (current.driveFileId) {
      changes.contentDirty = true;
      changes.contentRev = (current.contentRev || 0) + 1;
    }
    await updatePhoto(photoId, changes);
    if (current.driveFileId) schedulePhotoContentPush(photoId);
    return blob;
  });
  rotateChain = run.catch(() => {});
  return run;
}

// Varios clics seguidos (ej. girar 2 veces) suben una sola vez al final.
function schedulePhotoContentPush(photoId) {
  clearTimeout(contentPushTimers.get(photoId));
  contentPushTimers.set(
    photoId,
    setTimeout(() => {
      contentPushTimers.delete(photoId);
      queuePhotoContentPush(photoId);
    }, 1500)
  );
}

// En fila, para que una subida lenta vieja nunca pise en Drive a una más nueva.
function queuePhotoContentPush(photoId) {
  const run = contentPushChain.then(() => pushPhotoContent(photoId));
  contentPushChain = run.catch(() => {});
  return run;
}

async function pushPhotoContent(photoId) {
  if (!navigator.onLine || !isSignedIn()) return;
  const photo = await getPhoto(photoId);
  if (!photo || !photo.contentDirty || !photo.driveFileId) return;
  try {
    const res = await updateFileContent(photo.driveFileId, photo.blob);
    const latest = await getPhoto(photoId);
    if (latest && latest.contentRev === photo.contentRev) {
      await updatePhoto(photoId, { contentDirty: false, driveModifiedTime: res.modifiedTime || new Date().toISOString() });
    }
  } catch (err) {
    console.error('No se pudo actualizar la foto en Drive (se reintenta después):', err);
  }
}

const RECOVERED_FOLDER_NAME = 'Recuperadas de Drive';

/**
 * Mueve fotos a otra carpeta de la app. Si la foto ya está en Drive y las dos
 * carpetas están enlazadas, también mueve el archivo en Drive. Mover solo en
 * el teléfono (lo que se hacía antes) no servía: la carpeta de destino no
 * encontraba el archivo en su lista de Drive y borraba la foto, y la de
 * origen lo volvía a bajar. Si falla el movimiento en Drive, la foto se queda
 * donde estaba. Devuelve { moved, driveFailed }.
 */
export async function movePhotosToFolder(ids, targetFolderId) {
  const target = targetFolderId === ROOT_ID ? null : await getFolder(targetFolderId);
  const targetLinked = !!target?.driveFolderId;
  let moved = 0;
  let driveFailed = 0;
  let anyPending = false;
  for (const id of ids) {
    const photo = await getPhoto(id);
    if (!photo || photo.folderId === targetFolderId) continue;
    const changes = { folderId: targetFolderId };
    if (photo.driveFileId) {
      const source = await getFolder(photo.folderId);
      if (targetLinked && source?.driveFolderId && source.driveFolderId !== target.driveFolderId) {
        try {
          await moveDriveFile(photo.driveFileId, source.driveFolderId, target.driveFolderId);
        } catch (err) {
          console.error('No se pudo mover la foto en Drive:', err);
          driveFailed++;
          continue;
        }
      }
    } else if (targetLinked && !photo.syncStatus) {
      changes.syncStatus = 'pending';
      anyPending = true;
    }
    await updatePhoto(id, changes);
    moved++;
  }
  if (anyPending) trySync();
  return { moved, driveFailed };
}

/**
 * Se llama al enlazar una carpeta con una carpeta de Drive. Además de marcar
 * las fotos que nunca se subieron (queueUnsyncedPhotos), vuelve a marcar las
 * que ya tienen driveFileId pero cuyo archivo NO está en esa carpeta de Drive
 * (se subieron a otro lado, ej. por haber enlazado mal antes). Si no, la
 * sincronización las tomaría por borradas en Drive y las eliminaría del
 * teléfono. Las copias que quedaron en el lugar equivocado no se tocan.
 * Devuelve cuántas fotos quedaron pendientes de subir.
 */
export async function queuePhotosForNewDriveLink(folderId, driveFolderId) {
  let driveIds = null;
  try {
    driveIds = new Set((await listDriveFiles(driveFolderId)).map((f) => f.id));
  } catch (err) {
    // Sin poder ver la carpeta de Drive no se sabe cuáles faltan: solo se
    // marcan las que nunca se subieron.
    console.warn('No se pudo listar la carpeta de Drive al enlazar:', err);
  }
  let queued = 0;
  if (driveIds) {
    for (const p of await getPhotosByFolder(folderId)) {
      if (p.driveFileId && !driveIds.has(p.driveFileId)) {
        await updatePhoto(p.id, { driveFileId: null, driveModifiedTime: null, contentDirty: false, syncStatus: 'pending' });
        queued++;
      }
    }
  }
  return queued + (await queueUnsyncedPhotos(folderId));
}

/**
 * Las fotos que se tomaron en una carpeta mientras no estaba enlazada con
 * Drive quedan sin marca de subida (syncStatus null) y trySync nunca las
 * sube. Al enlazar la carpeta hay que marcarlas como pendientes. Devuelve
 * cuántas se marcaron.
 */
export async function queueUnsyncedPhotos(folderId) {
  let queued = 0;
  for (const p of await getPhotosByFolder(folderId)) {
    if (!p.driveFileId && !p.syncStatus) {
      await updatePhoto(p.id, { syncStatus: 'pending' });
      queued++;
    }
  }
  return queued;
}

/**
 * Junta (recursivamente) las fotos de una carpeta y sus subcarpetas que
 * todavía no se terminaron de subir a Drive. Se usa justo antes de borrar
 * una carpeta que desapareció en Drive: esas fotos puntuales se rescatan
 * primero (ver getOrCreateRecoveredFolder) para que borrar la carpeta
 * nunca destruya la única copia que queda de ellas.
 */
async function collectUnsyncedPhotosRecursive(folderId, acc = []) {
  const photos = await getPhotosByFolder(folderId);
  for (const p of photos) {
    // Sin driveFileId ni marca: foto tomada antes de enlazar la carpeta, la
    // única copia está en el teléfono.
    if (p.syncStatus === 'pending' || p.syncStatus === 'error' || (!p.driveFileId && !p.syncStatus)) acc.push(p);
  }
  const children = await getChildFolders(folderId);
  for (const child of children) {
    await collectUnsyncedPhotosRecursive(child.id, acc);
  }
  return acc;
}

/** Carpeta de "red de seguridad" en el Inicio, se crea sola la primera vez que hace falta. */
async function getOrCreateRecoveredFolder() {
  const roots = await getChildFolders(ROOT_ID);
  const existing = roots.find((f) => f.name === RECOVERED_FOLDER_NAME);
  if (existing) return existing;
  return createFolder(
    RECOVERED_FOLDER_NAME,
    ROOT_ID,
    'Fotos que no alcanzaron a subirse a Drive antes de que se borrara la carpeta original ahí — revísalas y muévelas a donde correspondan.'
  );
}

/**
 * Revisa en Drive si dentro de la carpeta enlazada hay subcarpetas que
 * todavía no existen en la app (creadas directo en Drive por Pancho u otra
 * persona) y las crea localmente. También refleja los borrados: Drive
 * manda — si una carpeta que antes estaba enlazada ya no existe en Drive,
 * se borra también acá (Pancho: "si borro algo del Drive es porque ya no
 * lo necesito"). Antes de borrar, si le quedaban fotos que no alcanzaron a
 * subirse, esas fotos puntuales se rescatan a la carpeta "Recuperadas de
 * Drive" — así nunca se destruye la única copia de una foto por accidente,
 * pero la carpeta original siempre desaparece de la app tal como en Drive.
 */
export async function syncFoldersFromDrive(folder) {
  // Igual que en trySync(): si la sesión de Google venció, no se pide una
  // nueva sola — eso es lo que le mostraba a Pancho la ventanita de Google
  // cada vez que abría una carpeta. Se espera a que él haga clic en
  // "Reintentar" (un gesto real del usuario).
  if (!folder?.driveFolderId || !navigator.onLine || !isSignedIn()) {
    return { foundNew: false, newCount: 0, deletedCount: 0, recoveredCount: 0, error: null };
  }
  try {
    const [driveChildren, localChildren] = await Promise.all([
      listDriveFolders(folder.driveFolderId),
      getChildFolders(folder.id),
    ]);
    const driveIds = new Set(driveChildren.map((f) => f.id));
    const knownDriveIds = new Set(localChildren.map((f) => f.driveFolderId).filter(Boolean));
    let newCount = 0;

    // Carpetas creadas en la app que nunca llegaron a Drive (la creación
    // falló, ej. sin señal o sesión vencida): hasta ahora quedaban solo en el
    // teléfono para siempre — esta función solo sabía traer cosas de Drive.
    // Si en Drive ya hay una con el mismo nombre se enlaza esa (evita
    // duplicar); si no, se crea. Las de menos de 1 minuto se saltan: pueden
    // estar todavía creándose en Drive desde createMatchingDriveFolder.
    const sameName = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
    let pushedCount = 0;
    for (const lc of localChildren) {
      if (lc.driveFolderId || !lc.name?.trim() || Date.now() - (lc.createdAt || 0) < 60000) continue;
      try {
        let match = driveChildren.find((dc) => !knownDriveIds.has(dc.id) && sameName(dc.name, lc.name));
        if (!match) match = await createDriveFolder(folder.driveFolderId, lc.name.trim());
        await updateFolder(lc.id, { driveFolderId: match.id, driveFolderName: match.name });
        knownDriveIds.add(match.id);
        driveIds.add(match.id);
        await queueUnsyncedPhotos(lc.id);
        pushedCount++;
      } catch (err) {
        console.error(`No se pudo subir la carpeta "${lc.name}" a Drive:`, err);
      }
    }

    for (const dc of driveChildren) {
      if (knownDriveIds.has(dc.id)) continue;
      const created = await createFolder(dc.name, folder.id, '');
      await updateFolder(created.id, { driveFolderId: dc.id, driveFolderName: dc.name });
      newCount++;
    }

    // Carpetas que se renombraron en Drive: se enlazan por id (que no cambia
    // al renombrar), así que antes la app seguía mostrando el nombre viejo
    // para siempre. Solo se renombra si el nombre en Drive cambió respecto del
    // último que se vio — así un nombre puesto a mano en la app no se pisa.
    const driveNameById = new Map(driveChildren.map((f) => [f.id, f.name]));
    let renamedCount = 0;
    for (const lc of localChildren) {
      if (!lc.driveFolderId || !driveNameById.has(lc.driveFolderId)) continue;
      const current = driveNameById.get(lc.driveFolderId);
      if (current === (lc.driveFolderName ?? lc.name)) continue;
      await updateFolder(lc.id, { name: current, driveFolderName: current });
      renamedCount++;
    }

    let deletedCount = 0;
    let recoveredCount = 0;
    for (const lc of localChildren) {
      if (!lc.driveFolderId || driveIds.has(lc.driveFolderId)) continue; // sigue existiendo en Drive, no se toca
      const unsynced = await collectUnsyncedPhotosRecursive(lc.id);
      if (unsynced.length) {
        const recovered = await getOrCreateRecoveredFolder();
        for (const p of unsynced) {
          await updatePhoto(p.id, { folderId: recovered.id, syncStatus: null });
        }
        recoveredCount += unsynced.length;
      }
      await deleteFolderRecursive(lc.id);
      deletedCount++;
    }

    if (pushedCount) trySync();
    return { foundNew: newCount > 0, newCount, pushedCount, renamedCount, deletedCount, recoveredCount, error: null, driveChildrenCount: driveChildren.length };
  } catch (err) {
    console.error('Error sincronizando carpetas desde Drive:', err);
    return { foundNew: false, newCount: 0, pushedCount: 0, renamedCount: 0, deletedCount: 0, recoveredCount: 0, error: err.message || String(err) };
  }
}

/**
 * Trae a la app las fotos que se hayan subido directo en Drive, sin pasar
 * por la app (ej. copiadas a mano desde el computador). Quedan marcadas
 * 'synced' de entrada, porque ya están en Drive — así no se vuelven a
 * subir solas. Se guarda el driveFileId de cada una para no descargarla de
 * nuevo la próxima vez.
 */
export async function syncPhotosFromDrive(folder) {
  if (!folder?.driveFolderId || !navigator.onLine || !isSignedIn()) return { downloaded: 0, updated: 0, deletedPhotoCount: 0, error: null };
  try {
    // Fotos tomadas antes de enlazar la carpeta (o enlazada con una versión
    // vieja de la app, que no las marcaba) siguen sin marca de subida: acá se
    // marcan para que suban. Las que ya vienen de Drive tienen driveFileId.
    if (await queueUnsyncedPhotos(folder.id)) trySync();
    const [driveFiles, localPhotos] = await Promise.all([
      listDriveFiles(folder.driveFolderId),
      getPhotosByFolder(folder.id),
    ]);
    const driveFileIds = new Set(driveFiles.map((f) => f.id));
    const localByDriveId = new Map(localPhotos.filter((p) => p.driveFileId).map((p) => [p.driveFileId, p]));
    const newFiles = driveFiles.filter((file) => !localByDriveId.has(file.id));
    // Un archivo cuyo CONTENIDO se reemplazó en Drive (mismo id, ej. una
    // foto que se corrigió de rotación editando el archivo directo) queda
    // con `modifiedTime` más nuevo que el que se guardó la última vez que
    // se bajó — sin esto, la foto vieja se quedaba pegada para siempre en
    // el teléfono aunque Drive ya tuviera la corregida (bug real: fotos que
    // se enderezaron en Drive seguían saliendo chuecas en la app y en los
    // informes PDF, que arman el archivo con lo que hay guardado local).
    const updatedFiles = driveFiles.filter((file) => {
      const local = localByDriveId.get(file.id);
      // Un giro hecho acá que todavía no llega a Drive: bajar la versión de
      // Drive lo desharía.
      if (!local || !file.modifiedTime || local.contentDirty) return false;
      const localTime = local.driveModifiedTime ? new Date(local.driveModifiedTime).getTime() : 0;
      return new Date(file.modifiedTime).getTime() > localTime;
    });
    let downloaded = 0;
    await mapWithConcurrency(newFiles, 4, async (file) => {
      try {
        const blob = await downloadDriveFile(file.id);
        await addPhoto({ folderId: folder.id, blob, title: '', note: '', syncStatus: 'synced', driveFileId: file.id, driveModifiedTime: file.modifiedTime });
        downloaded++;
      } catch (err) {
        console.error(`Error descargando "${file.name}" de Drive:`, err);
      }
    });
    let updated = 0;
    await mapWithConcurrency(updatedFiles, 4, async (file) => {
      try {
        const blob = await downloadDriveFile(file.id);
        const local = localByDriveId.get(file.id);
        await updatePhoto(local.id, { blob, driveModifiedTime: file.modifiedTime });
        updated++;
      } catch (err) {
        console.error(`Error actualizando "${file.name}" desde Drive:`, err);
      }
    });

    // Mismo criterio "Drive manda" que ya aplica a carpetas enteras (ver
    // syncFoldersFromDrive) pero a nivel de FOTO individual: si Pancho
    // borra una foto puntual en Drive (sin borrar la carpeta), antes se
    // quedaba pegada en la app para siempre porque esta función solo
    // sabía AGREGAR, nunca sacar. Solo se borran las que YA tienen
    // `driveFileId` (ya se habían reconciliado con Drive alguna vez) — una
    // foto recién tomada que todavía no terminó de subir no tiene ese dato
    // y nunca se toca acá, para no perder algo que ni siquiera llegó a
    // Drive todavía.
    let deletedPhotoCount = 0;
    for (const p of localPhotos) {
      if (!p.driveFileId || driveFileIds.has(p.driveFileId)) continue;
      await deletePhoto(p.id);
      deletedPhotoCount++;
    }

    return { downloaded, updated, deletedPhotoCount, error: null };
  } catch (err) {
    console.error('Error trayendo fotos desde Drive:', err);
    return { downloaded: 0, updated: 0, deletedPhotoCount: 0, error: err.message || String(err) };
  }
}

/**
 * Igual que syncFoldersFromDrive + syncPhotosFromDrive, pero para TODA la
 * rama (recursivo): al entrar a "Calle 3" también revisa "4", "12", "9",
 * etc. sin tener que abrir cada una a mano — Pancho lo pidió así para ver
 * de un vistazo cómo va el equipo en terreno (tiene datos ilimitados, así
 * que el gasto de datos no es problema acá).
 */
let treeSyncing = false;
let lastTreeSyncFinishedAt = 0;
const TREE_SYNC_COOLDOWN_MS = 5000;

export async function syncDriveTreeRecursive(folder, onProgress) {
  const totals = { newCount: 0, pushedCount: 0, renamedCount: 0, deletedCount: 0, deletedPhotoCount: 0, recoveredCount: 0, downloaded: 0, updated: 0, error: null };
  if (!folder?.driveFolderId || !navigator.onLine || !isSignedIn()) return totals;
  // Si Pancho entra y sale rápido de varias carpetas, cada apertura dispara
  // esta sincronización — sin este seguro, dos pasadas podían solaparse,
  // leer el mismo estado "todavía no bajada" antes de que la primera
  // terminara de guardar, y descargar la misma foto de Drive dos veces.
  if (treeSyncing) return totals;
  // foldersView.js vuelve a pintar la pantalla apenas termina una sync que
  // trajo algo nuevo — y ese repintado dispara otra sync automática de
  // inmediato. Sin este enfriamiento, un árbol grande (varias torres) hacía
  // dos pasadas completas seguidas por cada apertura de carpeta, el doble
  // de pedidos a Drive de los necesarios. Una carpeta reabierta a propósito
  // más de 5 segundos después sigue sincronizando normal.
  if (Date.now() - lastTreeSyncFinishedAt < TREE_SYNC_COOLDOWN_MS) return totals;
  treeSyncing = true;

  async function walk(f) {
    const [folderResult, photoResult] = await Promise.all([syncFoldersFromDrive(f), syncPhotosFromDrive(f)]);
    totals.newCount += folderResult.newCount;
    totals.pushedCount += folderResult.pushedCount || 0;
    totals.renamedCount += folderResult.renamedCount || 0;
    totals.deletedCount += folderResult.deletedCount;
    totals.deletedPhotoCount += photoResult.deletedPhotoCount;
    totals.recoveredCount += folderResult.recoveredCount;
    totals.downloaded += photoResult.downloaded;
    totals.updated += photoResult.updated;
    if (folderResult.error) totals.error = folderResult.error;
    if (photoResult.error) totals.error = photoResult.error;
    // Avisa después de cada carpeta (no solo al final) — en árboles grandes
    // (varias torres/pisos) esto puede demorar minutos, y sin este aviso
    // la pantalla parece "pegada" hasta terminar todo.
    if (onProgress) onProgress({ folder: f, totals });

    // Sigue bajando por las subcarpetas enlazadas (las recién creadas
    // arriba también quedan incluidas, porque se leen de nuevo acá) — de a
    // varias a la vez, no una por una, para no esperar el árbol completo
    // en fila (ej. las 6-8 subcarpetas de cada piso de un edificio).
    const children = (await getChildFolders(f.id)).filter((child) => child.driveFolderId);
    await mapWithConcurrency(children, 3, (child) => walk(child));
  }

  try {
    await walk(folder);
  } finally {
    treeSyncing = false;
    lastTreeSyncFinishedAt = Date.now();
  }
  return totals;
}

/**
 * Quita fotos duplicadas de una carpeta y sus subcarpetas (recursivo) —
 * quedaron así por un bug ya arreglado (varias descargas de la misma foto
 * de Drive antes de que la primera terminara de guardarse). Dos fotos
 * cuentan como duplicadas solo si comparten el mismo driveFileId — nunca
 * se tocan las fotos sin ese dato (todas las tomadas con la cámara antes
 * de este arreglo), para no arriesgar borrar algo real por error. Devuelve
 * cuántas se quitaron.
 */
export async function deduplicatePhotosRecursive(folderId) {
  let removed = 0;
  async function processFolder(id) {
    const photos = await getPhotosByFolder(id);
    const seen = new Set();
    for (const p of photos) {
      if (!p.driveFileId) continue;
      if (seen.has(p.driveFileId)) {
        await deletePhoto(p.id);
        removed++;
      } else {
        seen.add(p.driveFileId);
      }
    }
    const children = await getChildFolders(id);
    for (const child of children) {
      await processFolder(child.id);
    }
  }
  await processFolder(folderId);
  return removed;
}

// Donde van a parar las copias repetidas: una carpeta en la raíz del Drive de
// quien limpia, fuera de las obras, para que la sincronización no las vuelva a
// bajar. Se mueven, nunca se borran.
const REPEATED_ROOT_NAME = 'Fotos repetidas (Vizor)';

async function collectLocalPhotosRecursive(folderId, acc = []) {
  acc.push(...(await getPhotosByFolder(folderId)));
  for (const child of await getChildFolders(folderId)) {
    await collectLocalPhotosRecursive(child.id, acc);
  }
  return acc;
}

/**
 * Busca en Drive (carpeta enlazada y todas sus subcarpetas) las fotos que son
 * exactamente el mismo archivo (misma huella md5) DENTRO de una misma carpeta.
 * No mueve nada: devuelve qué se dejaría y qué sobra.
 */
export async function findIdenticalDrivePhotos(folder, onProgress) {
  // Si una de las copias tiene título u observación puestos en la app, es esa
  // la que se deja.
  const annotated = new Set(
    (await collectLocalPhotosRecursive(folder.id))
      .filter((p) => p.driveFileId && (p.title || p.note))
      .map((p) => p.driveFileId)
  );
  const result = { scannedPhotos: 0, scannedFolders: 0, extraCount: 0, groups: [] };

  async function walk(driveId, pathNames) {
    const [files, subfolders] = await Promise.all([listDriveImagesWithHash(driveId), listDriveFolders(driveId)]);
    result.scannedFolders++;
    result.scannedPhotos += files.length;
    const byHash = new Map();
    for (const f of files) {
      if (!f.md5Checksum) continue;
      const key = `${f.md5Checksum}-${f.size}`;
      if (!byHash.has(key)) byHash.set(key, []);
      byHash.get(key).push(f);
    }
    const extras = [];
    for (const copies of byHash.values()) {
      if (copies.length < 2) continue;
      copies.sort((a, b) => (a.createdTime || '').localeCompare(b.createdTime || ''));
      const keep = copies.find((c) => annotated.has(c.id)) || copies[0];
      extras.push(...copies.filter((c) => c !== keep));
    }
    if (extras.length) {
      result.groups.push({ driveFolderId: driveId, label: pathNames.join(' - ') || folder.name, extras });
      result.extraCount += extras.length;
    }
    if (onProgress) onProgress(result);
    for (const sub of subfolders) {
      await walk(sub.id, [...pathNames, sub.name]);
    }
  }

  await walk(folder.driveFolderId, []);
  result.groups.sort((a, b) => a.label.localeCompare(b.label, 'es', { numeric: true }));
  return result;
}

async function getOrCreateDriveSubfolder(parentId, name) {
  const existing = (await listDriveFolders(parentId)).find((f) => f.name === name);
  return existing || createDriveFolder(parentId, name);
}

/**
 * Mueve las copias que encontró findIdenticalDrivePhotos a "Fotos repetidas
 * (Vizor)", separadas por carpeta de origen para poder devolverlas, y saca de
 * la app las que se movieron.
 */
export async function moveIdenticalDrivePhotos(folder, found, onProgress) {
  const repeatedRoot = await getOrCreateDriveSubfolder('root', REPEATED_ROOT_NAME);
  const today = new Date().toLocaleDateString('sv-SE');
  const batch = await getOrCreateDriveSubfolder(repeatedRoot.id, `${folder.name} ${today}`);
  const movedIds = new Set();
  let failed = 0;
  let failedInARow = 0;
  let firstError = null;

  for (const group of found.groups) {
    // Sin permiso para mover, no tiene sentido insistir con cientos de fotos.
    if (failedInARow >= 5) break;
    const target = await getOrCreateDriveSubfolder(batch.id, group.label);
    for (const file of group.extras) {
      if (failedInARow >= 5) break;
      try {
        await moveDriveFile(file.id, group.driveFolderId, target.id);
        movedIds.add(file.id);
        failedInARow = 0;
      } catch (err) {
        console.error(`No se pudo mover "${file.name}":`, err);
        failed++;
        failedInARow++;
        firstError = firstError || err.message || String(err);
      }
      if (onProgress) onProgress({ moved: movedIds.size, total: found.extraCount });
    }
  }

  for (const p of await collectLocalPhotosRecursive(folder.id)) {
    if (p.driveFileId && movedIds.has(p.driveFileId)) await deletePhoto(p.id);
  }
  return { moved: movedIds.size, failed, pending: found.extraCount - movedIds.size - failed, firstError, folderName: REPEATED_ROOT_NAME };
}

/**
 * Si la carpeta enlazada lo permite, crea también en Drive una carpeta
 * recién creada en la app (para que la sincronización sea de ida y vuelta).
 */
export async function createMatchingDriveFolder(localFolder, parentFolder) {
  if (!parentFolder?.driveFolderId) return true;
  try {
    const created = await createDriveFolder(parentFolder.driveFolderId, localFolder.name);
    await updateFolder(localFolder.id, { driveFolderId: created.id, driveFolderName: created.name });
    return true;
  } catch (err) {
    console.error('Error creando la carpeta en Drive:', err);
    return false;
  }
}

export function initSync() {
  window.addEventListener('online', () => trySync());
  // Al volver a la app (desbloquear el teléfono, cambiar de app y volver) se
  // retoma la subida y se vuelve a pedir la pantalla encendida, que el
  // sistema libera cada vez que la app pasa a segundo plano.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (syncing) holdScreenAwake();
    else trySync();
    notify();
  });
  if (navigator.onLine) trySync();
}
