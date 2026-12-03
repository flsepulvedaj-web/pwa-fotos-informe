// Integración con Google Drive: login (Google Identity Services), selector
// de carpeta (Picker API) y subida de archivos (Drive API v3).
// Scope drive (completo, no drive.file): se necesita para que la app pueda
// listar carpetas creadas directo en Drive por el usuario (fuera de la
// app) y así sincronizar en las dos direcciones, no solo app -> Drive.
const CLIENT_ID = '1005265173127-i5lhpkpnmi8mlraev3hvla9p2qrf2v11.apps.googleusercontent.com';
const API_KEY = 'AIzaSyBPOsLlvyl1bPtQxURmf4V-C7pUvLxZl04';
// 'email' además de 'drive': permite saber qué cuenta inició sesión, para
// que solo el correo admin (ver ADMIN_EMAIL en foldersView.js) pueda ver
// la opción de cambiar la carpeta raíz — el resto del equipo la usa fija.
const SCOPE = 'https://www.googleapis.com/auth/drive email';
const TOKEN_STORAGE_KEY = 'gdrive-token-v3';
const ROOT_FOLDER_KEY = 'gdrive-root-folder';
// Raíz de Drive del módulo Protocolos (carpeta "PROTOCOLOS" que Pancho armó
// a mano) — completamente aparte de la raíz de fotos de arriba, sin valor
// por defecto: hay que vincularla una vez desde los ajustes de Protocolos.
const PROTOCOLS_ROOT_FOLDER_KEY = 'gdrive-protocolos-root-folder';

// Carpeta raíz por defecto ("Proyectos LEN", antes "Fotos Proyectos" — el
// nombre se puede cambiar en Drive libremente porque Drive identifica la
// carpeta por su id, no por el nombre; este `name` es solo para mostrar):
// así cualquier compañero que abra la app en su propio teléfono queda
// restringido a esta carpeta desde el primer uso, sin tener que configurar
// nada — nadie más que el admin puede cambiarla (ver getDriveRootFolder).
export const DEFAULT_ROOT_FOLDER = { id: '1L0EDZ6eHzqOSxLnOqV2Wd5p8rp6hGsjf', name: 'Proyectos LEN' };

/**
 * Carpeta raíz de Drive a la que queda restringido el selector (para no
 * exponer el resto del Drive personal de quien use la app). Si no hay una
 * guardada localmente, usa la carpeta fija del equipo.
 */
export function getDriveRootFolder() {
  try {
    const raw = localStorage.getItem(ROOT_FOLDER_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignorar datos corruptos
  }
  return DEFAULT_ROOT_FOLDER.id === 'PENDIENTE' ? null : DEFAULT_ROOT_FOLDER;
}

export function setDriveRootFolder(folder) {
  localStorage.setItem(ROOT_FOLDER_KEY, JSON.stringify(folder));
}

export function clearDriveRootFolder() {
  localStorage.removeItem(ROOT_FOLDER_KEY);
}

/** Igual que las tres funciones de arriba, pero para la raíz de Protocolos. */
export function getProtocolsRootFolder() {
  try {
    const raw = localStorage.getItem(PROTOCOLS_ROOT_FOLDER_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignorar datos corruptos
  }
  return null;
}

export function setProtocolsRootFolder(folder) {
  localStorage.setItem(PROTOCOLS_ROOT_FOLDER_KEY, JSON.stringify(folder));
}

export function clearProtocolsRootFolder() {
  localStorage.removeItem(PROTOCOLS_ROOT_FOLDER_KEY);
}

let tokenClient = null;
let accessToken = null;
let tokenExpiresAt = 0;
let pickerLoaded = false;
let cachedEmail = null;

function waitFor(check, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    (function poll() {
      if (check()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('No se pudo cargar el inicio de sesión de Google. Revisa tu conexión.'));
        return;
      }
      setTimeout(poll, 100);
    })();
  });
}

function loadStoredToken() {
  try {
    const raw = localStorage.getItem(TOKEN_STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.expiresAt > Date.now()) {
      accessToken = data.accessToken;
      tokenExpiresAt = data.expiresAt;
    }
  } catch {
    // ignorar datos corruptos
  }
}

function storeToken(token, expiresInSec) {
  accessToken = token;
  tokenExpiresAt = Date.now() + expiresInSec * 1000 - 60000; // 1 min de margen
  localStorage.setItem(TOKEN_STORAGE_KEY, JSON.stringify({ accessToken, expiresAt: tokenExpiresAt }));
}

export function isSignedIn() {
  loadStoredToken();
  return !!accessToken && tokenExpiresAt > Date.now();
}

async function ensureTokenClient() {
  await waitFor(() => window.google && window.google.accounts && window.google.accounts.oauth2);
  if (!tokenClient) {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      callback: () => {}, // se reemplaza en cada llamada a signIn()
    });
  }
  return tokenClient;
}

/**
 * Devuelve un access token válido, pidiendo inicio de sesión (con la
 * pantalla de Google) solo si no hay uno vigente guardado.
 */
export async function signIn() {
  loadStoredToken();
  if (accessToken && tokenExpiresAt > Date.now()) return accessToken;

  const client = await ensureTokenClient();
  return new Promise((resolve, reject) => {
    client.callback = (resp) => {
      if (resp.error) {
        reject(new Error(resp.error_description || resp.error));
        return;
      }
      // Google deja destildar casillas en la pantalla de permisos: si quien
      // inicia sesión deja sin marcar la de Drive, el correo igual llega
      // (parece que entró bien) pero toda llamada a Drive falla después, y la
      // app lo mostraba como "no tenés acceso". Se corta acá con un aviso
      // claro, y se revoca lo concedido para que Google vuelva a preguntar.
      const oauth2 = window.google.accounts.oauth2;
      if (oauth2.hasGrantedAllScopes && !oauth2.hasGrantedAllScopes(resp, 'https://www.googleapis.com/auth/drive')) {
        oauth2.revoke(resp.access_token, () => {});
        const err = new Error('Falta el permiso de Google Drive');
        err.driveScopeMissing = true;
        reject(err);
        return;
      }
      storeToken(resp.access_token, resp.expires_in);
      resolve(accessToken);
    };
    client.requestAccessToken();
  });
}

export function signOut() {
  if (accessToken && window.google?.accounts?.oauth2?.revoke) {
    window.google.accounts.oauth2.revoke(accessToken, () => {});
  }
  accessToken = null;
  tokenExpiresAt = 0;
  cachedEmail = null;
  localStorage.removeItem(TOKEN_STORAGE_KEY);
}

/**
 * Correo de la cuenta de Google con la que se inició sesión, o null si no
 * hay sesión activa. Se usa para saber si quien está usando la app es el
 * admin (Pancho) y por lo tanto puede ver la opción de cambiar la carpeta
 * raíz — cualquier otra persona la ve fija.
 */
/** `fetch` normal no tiene límite de tiempo propio — con mala señal (típico
 * en obra) una llamada colgada puede dejar esperando para siempre lo que
 * sea que la esté esperando. `getSignedInEmail()` de acá abajo se llama al
 * principio de casi todas las pantallas del Control (ANTES de pintar nada),
 * así que una sola llamada colgada dejaba la pantalla entera "pegada" hasta
 * que Pancho refrescaba a mano — con esto corta a los 8 segundos y sigue
 * como si hubiera fallado (mismo camino que ya existía para errores de red). */
async function fetchWithTimeout(url, options, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Google limita cuántas "unidades" de costo por minuto puede gastar cada
 * usuario en la API de Drive — con meses de historia real, un sync que
 * dispara muchas listas/subidas casi en paralelo (varias obras, tipos y
 * días a la vez) puede pasarse de esa cuota, y Google responde 403
 * "Quota exceeded... rateLimitExceeded" — error real que le salió a Pancho.
 * Esta cola espacia TODAS las llamadas a Drive (una fila global, no una
 * por función) para no pasarse nunca de la cuota por minuto. Si de todas
 * formas se llega a pasar (ráfaga grande), se espera un poco y se
 * reintenta una vez antes de mostrar el error — casi siempre alcanza.
 */
let driveQueue = Promise.resolve();
const DRIVE_MIN_GAP_MS = 120;
function throttleDrive() {
  const turn = driveQueue.then(() => new Promise((resolve) => setTimeout(resolve, DRIVE_MIN_GAP_MS)));
  driveQueue = turn;
  return turn;
}

async function driveFetch(url, options, timeoutMs = 20000) {
  await throttleDrive();
  let res = await fetchWithTimeout(url, options, timeoutMs);
  if (res.status === 403 || res.status === 429) {
    const text = await res.text().catch(() => '');
    if (/rateLimitExceeded/i.test(text)) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await throttleDrive();
      res = await fetchWithTimeout(url, options, timeoutMs);
    } else {
      return new Response(text, { status: res.status, statusText: res.statusText });
    }
  }
  return res;
}

export async function getSignedInEmail() {
  if (!isSignedIn()) return null;
  if (cachedEmail) return cachedEmail;
  try {
    const res = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    cachedEmail = data.email || null;
    return cachedEmail;
  } catch {
    return null;
  }
}

async function ensurePickerLoaded() {
  await waitFor(() => window.gapi);
  if (pickerLoaded) return;
  await new Promise((resolve, reject) => {
    window.gapi.load('picker', { callback: resolve, onerror: reject });
  });
  pickerLoaded = true;
}

/**
 * Abre el selector oficial de Google para elegir (o crear) una carpeta.
 * Si se pasa `parentId`, el selector queda restringido a navegar solo
 * dentro de esa carpeta (no se puede ver ni elegir nada fuera de ella).
 * Devuelve { id, name } de la carpeta elegida, o null si se cancela.
 */
export async function openFolderPicker(parentId) {
  const token = await signIn();
  await ensurePickerLoaded();

  return new Promise((resolve) => {
    const view = new window.google.picker.DocsView(window.google.picker.ViewId.FOLDERS)
      .setSelectFolderEnabled(true)
      .setIncludeFolders(true)
      .setMode(window.google.picker.DocsViewMode.LIST);
    if (parentId) {
      view.setParent(parentId);
    }

    const picker = new window.google.picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(token)
      .setDeveloperKey(API_KEY)
      .setTitle(parentId ? 'Elige la carpeta del proyecto' : 'Elige tu carpeta raíz de proyectos')
      .setCallback((data) => {
        if (data.action === window.google.picker.Action.PICKED) {
          const doc = data.docs[0];
          resolve({ id: doc.id, name: doc.name });
        } else if (data.action === window.google.picker.Action.CANCEL) {
          resolve(null);
        }
      })
      .build();
    picker.setVisible(true);
  });
}

/**
 * Lista las subcarpetas (no archivos) que ya existen dentro de una carpeta
 * de Drive. Se usa para reflejar en la app carpetas creadas directamente
 * en Drive (por Pancho u otra persona del proyecto).
 */
export async function listDriveFolders(parentId) {
  const token = await signIn();
  const q = encodeURIComponent(
    `'${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=200&spaces=drive`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error listando carpetas de Drive (${res.status}): ${text}`);
  }
  const data = await res.json();
  return data.files || [];
}

/**
 * Crea una subcarpeta nueva dentro de una carpeta de Drive. Se usa cuando
 * Pancho crea una carpeta en la app dentro de una carpeta ya enlazada, para
 * que también quede creada del lado de Drive.
 */
export async function createDriveFolder(parentId, name) {
  const token = await signIn();
  const res = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error creando carpeta en Drive (${res.status}): ${text}`);
  }
  return res.json();
}

/**
 * Lista los archivos de imagen dentro de una carpeta de Drive (no
 * subcarpetas). Se usa para el selector de planos: Pancho convierte sus
 * planos de CAD a PNG/JPEG y los deja en la carpeta "Planos de obra" de
 * cada obra; acá se listan para elegir uno.
 */
export async function listDriveFiles(parentId) {
  const token = await signIn();
  const q = encodeURIComponent(`'${parentId}' in parents and mimeType contains 'image/' and trashed=false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,modifiedTime)&pageSize=200&spaces=drive`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error listando archivos de Drive (${res.status}): ${text}`);
  }
  const data = await res.json();
  return data.files || [];
}

/**
 * Lista los archivos .csv dentro de una carpeta de Drive, más recientes
 * primero — se usa para traer la programación de obra que Pancho va
 * subiendo directo a Drive (carpeta Control/Obras/<obra>/Programación).
 * Se filtra por el nombre (no por mimeType): Drive guarda un .csv con
 * mimeType distinto según cómo se subió (text/csv, application/vnd.ms-excel,
 * text/plain…), así que el nombre es más confiable.
 */
/** Archivos de programación en una carpeta: CSV o Excel (.xlsx/.xls) — se
 * acepta cualquiera de los 3, `controlSync.js` decide cómo parsear cada uno
 * según su extensión. */
export async function listDriveScheduleFiles(parentId) {
  const token = await signIn();
  const q = encodeURIComponent(`'${parentId}' in parents and trashed=false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&pageSize=200&spaces=drive&orderBy=modifiedTime desc`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error listando archivos de Drive (${res.status}): ${text}`);
  }
  const data = await res.json();
  return (data.files || []).filter((f) => /\.(csv|xlsx|xls|mpp)$/i.test(f.name));
}

/**
 * Descarga el contenido de un archivo de Drive como Blob (para cachear
 * localmente el plano elegido, offline-first como el resto de la app).
 */
export async function downloadDriveFile(fileId) {
  const token = await signIn();
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error descargando archivo de Drive (${res.status}): ${text}`);
  }
  return res.blob();
}

/**
 * Busca una subcarpeta dentro de una carpeta de Drive comparando el nombre
 * sin importar mayúsculas/minúsculas ni espacios de más; si no existe, la
 * crea. Se usa para armar el árbol OBRAS/<obra>/PLANOS.../PROTOCOLOS
 * FIRMADOS sin duplicar carpetas si ya existían (ej. porque Pancho las armó
 * a mano de antemano). Antes esto comparaba el nombre EXACTO vía la query
 * de Drive (`name='...'`) y en la práctica no encontraba carpetas ya
 * existentes con la misma pinta (algún espacio o mayúscula distinta),
 * creando duplicados — por eso ahora se listan todas las subcarpetas y se
 * compara en el navegador, más tolerante.
 */
// Dos cosas evitan las carpetas repetidas (aparecían como "2026-09-03 (1)",
// "Faenas Diarias (4)"…): (1) si dos subidas piden la misma carpeta a la vez,
// comparten la misma búsqueda en vez de crearla cada una; (2) Drive tarda un
// rato en "ver" una carpeta recién creada (la lista no la trae enseguida), así
// que durante 30 minutos se recuerda la que ya se encontró o creó.
const CARPETA_TTL_MS = 30 * 60 * 1000;
const carpetasGuardadas = new Map();
const carpetasEnCurso = new Map();

export function findOrCreateDriveFolder(parentId, name) {
  const key = `${parentId}|${name.trim().toLowerCase()}`;
  const guardada = carpetasGuardadas.get(key);
  if (guardada && guardada.hasta > Date.now()) return Promise.resolve(guardada.folder);
  if (carpetasEnCurso.has(key)) return carpetasEnCurso.get(key);

  const busqueda = (async () => {
    // Si no se puede listar, NO se crea a ciegas: se avisa del error (crear sin saber
    // si ya existe es justo lo que dejaba carpetas repetidas).
    const existing = await listDriveFolders(parentId);
    const target = name.trim().toLowerCase();
    const folder = existing.find((f) => f.name.trim().toLowerCase() === target) || (await createDriveFolder(parentId, name));
    carpetasGuardadas.set(key, { folder, hasta: Date.now() + CARPETA_TTL_MS });
    return folder;
  })().finally(() => carpetasEnCurso.delete(key));
  carpetasEnCurso.set(key, busqueda);
  return busqueda;
}

/**
 * Sube un archivo a una carpeta de Drive. Lanza un error si falla (el
 * llamador decide qué hacer: reintentar más tarde, marcar como error, etc).
 */
export async function uploadFile(folderId, blob, filename) {
  const token = await signIn();
  const metadata = { name: filename, parents: [folderId] };
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob);

  const res = await driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error subiendo a Drive (${res.status}): ${text}`);
  }
  return res.json();
}

/**
 * Busca un archivo por nombre exacto dentro de una carpeta de Drive.
 * Devuelve { id, name } o null. Se usa para archivos "únicos" que se
 * actualizan en el mismo lugar (ej. permissions.json) en vez de acumular
 * uno nuevo por guardado.
 */
export async function findFileByName(parentId, name) {
  const token = await signIn();
  const q = encodeURIComponent(`'${parentId}' in parents and name='${name.replace(/'/g, "\\'")}' and trashed=false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error buscando archivo en Drive (${res.status}): ${text}`);
  }
  const data = await res.json();
  return (data.files || [])[0] || null;
}

/** Manda un archivo de Drive a la papelera (NO lo borra para siempre —
 * `files.delete` de la API sí sería permanente; con `trashed: true` queda
 * recuperable desde la papelera de Drive por si algo salió mal). Se usa
 * desde "Reiniciar pendientes" en Control, para que lo que se borra en el
 * teléfono no vuelva a aparecer solo la próxima vez que alguien del equipo
 * sincronice. */
export async function trashDriveFile(fileId) {
  const token = await signIn();
  const res = await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
  if (!res.ok && res.status !== 404) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error moviendo archivo a la papelera de Drive (${res.status}): ${text}`);
  }
}

/**
 * Mueve un archivo de Drive de una carpeta a otra (mismo id: no se copia ni
 * se vuelve a subir).
 */
export async function moveDriveFile(fileId, fromFolderId, toFolderId) {
  const token = await signIn();
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}?addParents=${encodeURIComponent(toFolderId)}&removeParents=${encodeURIComponent(fromFolderId)}&fields=id,parents`;
  const res = await driveFetch(url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error moviendo archivo en Drive (${res.status}): ${text}`);
  }
  return res.json();
}

/** Reemplaza el contenido de un archivo de Drive que ya existe. */
export async function updateFileContent(fileId, blob) {
  const token = await signIn();
  const res = await driveFetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media&fields=id,modifiedTime`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}` },
    body: blob,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error actualizando archivo en Drive (${res.status}): ${text}`);
  }
  return res.json();
}

/**
 * Lista los archivos .json dentro de una carpeta de Drive, más recientes
 * primero — se usa para sincronizar checklist/personal entre los teléfonos
 * de todo el equipo (cada guardado sube un .json nuevo a esta carpeta;
 * cada apertura de la app trae los que todavía no tenga).
 */
export async function listDriveJSONFiles(parentId) {
  const token = await signIn();
  const q = encodeURIComponent(`'${parentId}' in parents and trashed=false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&pageSize=500&spaces=drive&orderBy=modifiedTime desc`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Error listando archivos de Drive (${res.status}): ${text}`);
  }
  const data = await res.json();
  return (data.files || []).filter((f) => f.name.toLowerCase().endsWith('.json'));
}

/**
 * Todos los archivos (no carpetas) de una carpeta de Drive, recorriendo todas
 * las páginas: `listDriveJSONFiles` se queda en 500 y un proyecto de calidad
 * puede juntar más eventos que eso. Devuelve [{ id, name, modifiedTime }].
 */
export async function listDriveFilesAll(parentId) {
  const token = await signIn();
  const q = encodeURIComponent(`'${parentId}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`);
  const files = [];
  let pageToken = '';
  do {
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,modifiedTime)&pageSize=1000&spaces=drive${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Error listando archivos de Drive (${res.status}): ${text}`);
    }
    const data = await res.json();
    files.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return files;
}

/**
 * Imágenes de una carpeta de Drive (todas las páginas, sin subcarpetas) con
 * su huella md5: dos archivos con la misma huella son exactamente iguales.
 */
export async function listDriveImagesWithHash(parentId) {
  const token = await signIn();
  const q = encodeURIComponent(`'${parentId}' in parents and mimeType contains 'image/' and trashed=false`);
  const files = [];
  let pageToken = '';
  do {
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name,size,md5Checksum,createdTime)&pageSize=1000&spaces=drive${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Error listando fotos de Drive (${res.status}): ${text}`);
    }
    const data = await res.json();
    files.push(...(data.files || []));
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return files;
}

/**
 * Sube un objeto como archivo .json a una carpeta de Drive. Cada guardado
 * sube un archivo NUEVO (no reemplaza uno existente) — más simple que
 * mantener un id de archivo a actualizar, y el que sincroniza mira siempre
 * el más reciente por nombre.
 */
export async function uploadJSON(folderId, filename, data) {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  return uploadFile(folderId, blob, filename);
}
