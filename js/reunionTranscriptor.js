// Conexión con el "Transcriptor de Vizor": un programa que se instala en el PC
// (el mismo motor de transcripción de LEEN STUDIE: Whisper, sin internet y sin
// costo) y que escucha solo en este computador, en http://127.0.0.1:8766.
//
// Flujo: las partes de la grabación se juntan aquí en UN audio estándar (WAV,
// 16 kHz, mono — lo que mejor entiende Whisper; así además no se cortan palabras
// entre una parte y otra), se le envía al Transcriptor, se espera a que termine y
// se guarda el texto con sus marcas de tiempo en la reunión.
import { getReunionPartes, getReunion, updateReunion } from './db.js';

export const TRANSCRIPTOR_URL = 'http://127.0.0.1:8766';
export const DESCARGA_TRANSCRIPTOR = 'https://github.com/flsepulvedaj-web/vizor-transcriptor/releases/latest';

// Enlace DIRECTO al instalador de la última versión publicada (como en LEEN
// STUDIE): al tocar "Descargar" baja el .exe al tiro, sin pasar por la página de
// GitHub. Si no se puede averiguar (sin internet, límite de GitHub), queda el
// enlace a la página de versiones.
let instaladorCache = null;
export async function buscarInstaladorTranscriptor() {
  if (instaladorCache) return instaladorCache;
  try {
    const r = await fetch('https://api.github.com/repos/flsepulvedaj-web/vizor-transcriptor/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!r.ok) return null;
    const d = await r.json();
    const exe = (d.assets || []).find((a) => /Setup.*\.exe$/i.test(a.name));
    if (!exe) return null;
    instaladorCache = {
      url: exe.browser_download_url,
      version: String(d.tag_name || '').replace(/^v/, ''),
      mb: Math.round(exe.size / 1024 / 1024),
    };
    return instaladorCache;
  } catch {
    return null;
  }
}
// El Transcriptor NO arranca solo con Windows (decisión de Pancho: no todos los PC
// aguantan tenerlo siempre encendido). Se abre desde Vizor con este enlace, que el
// instalador registra en Windows; Chrome pregunta "¿Abrir Vizor Transcriptor?".
// Él mismo se cierra cuando lleva un rato sin trabajo.
export const ENLACE_ACTIVAR = 'vizor-transcriptor://iniciar';
const CLAVE_VISTO = 'vizor-transcriptor-visto';

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedir(ruta, opciones = {}, ms = 4000) {
  const control = new AbortController();
  const t = setTimeout(() => control.abort(), ms);
  try {
    return await fetch(TRANSCRIPTOR_URL + ruta, { ...opciones, signal: control.signal });
  } finally {
    clearTimeout(t);
  }
}

async function mensajeDeError(res) {
  try {
    const j = await res.json();
    return j.error || j.detail || `Error ${res.status}`;
  } catch {
    return `Error ${res.status}`;
  }
}

/** Estado del permiso de Chrome para conectarse a programas de este computador. */
async function permisoRedLocal() {
  for (const name of ['local-network-access', 'loopback-network', 'local-network']) {
    try {
      return (await navigator.permissions.query({ name })).state;
    } catch {
      /* este navegador no conoce ese permiso */
    }
  }
  return 'desconocido';
}

export const esTelefono = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

/**
 * ¿Está el Transcriptor instalado y listo en este computador?
 * { instalado, listo, motivo: 'no-instalado' | 'bloqueado' | 'telefono' | 'preparando' }
 */
export async function estadoTranscriptor({ esperarPermiso = false } = {}) {
  if (esTelefono()) return { instalado: false, listo: false, motivo: 'telefono' };
  // Chrome pregunta "¿Permitir dispositivos de la red local?" la primera vez y la
  // conexión queda en pausa hasta que se responde. Si se corta antes (como hacía
  // la revisión rápida), la pregunta nunca alcanza a contestarse.
  const permisoAntes = await permisoRedLocal();
  if (permisoAntes === 'prompt' && !esperarPermiso) return { instalado: false, listo: false, motivo: 'permiso' };
  try {
    const res = await pedir('/salud', {}, permisoAntes === 'prompt' ? 120000 : 2500);
    if (!res.ok) return { instalado: false, listo: false, motivo: 'no-instalado' };
    const s = await res.json();
    const listo = !!(s.ffmpeg && s.modelos?.small);
    try { localStorage.setItem(CLAVE_VISTO, '1'); } catch { /* nada */ }
    return { instalado: true, listo, motivo: listo ? null : 'preparando', version: s.version, modelos: s.modelos };
  } catch {
    const permiso = await permisoRedLocal();
    return { instalado: false, listo: false, motivo: permiso === 'denied' ? 'bloqueado' : 'no-instalado' };
  }
}

/** ¿Este computador ya tuvo el Transcriptor funcionando alguna vez? (para ofrecer "Activar" antes que "Descargar"). */
export function transcriptorVistoAntes() {
  try {
    return localStorage.getItem(CLAVE_VISTO) === '1';
  } catch {
    return false;
  }
}

/**
 * Abre el Transcriptor instalado (Chrome pregunta si abrir la app) y espera a que
 * responda. Devuelve el estado, o null si no respondió en ~40 s (no instalado o
 * se respondió "Cancelar" a Chrome).
 */
export async function activarTranscriptor(onEspera) {
  const enlace = document.createElement('a');
  enlace.href = ENLACE_ACTIVAR;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  for (let i = 0; i < 40; i++) {
    await esperar(1000);
    onEspera?.(i + 1);
    const e = await estadoTranscriptor({ esperarPermiso: true });
    if (e.instalado) return e;
    if (e.motivo === 'bloqueado') return e;
  }
  return null;
}

/** Junta las partes de la grabación en un solo WAV de 16 kHz mono. */
export async function partesAWav(partes, onProgreso) {
  const tasa = 16000;
  const trozos = [];
  let total = 0;
  for (const [i, parte] of partes.entries()) {
    // decodeAudioData entrega el audio ya convertido a la tasa del contexto (16 kHz).
    const ctx = new OfflineAudioContext(1, 1, tasa);
    const buffer = await ctx.decodeAudioData(await parte.blob.arrayBuffer());
    const canales = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
    const mono = new Int16Array(buffer.length);
    for (let k = 0; k < buffer.length; k++) {
      let v = 0;
      for (const ch of canales) v += ch[k];
      v = Math.max(-1, Math.min(1, v / canales.length));
      mono[k] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    trozos.push(mono);
    total += mono.length;
    onProgreso?.((i + 1) / partes.length);
  }
  const cab = new DataView(new ArrayBuffer(44));
  const texto = (pos, s) => [...s].forEach((c, j) => cab.setUint8(pos + j, c.charCodeAt(0)));
  texto(0, 'RIFF');
  cab.setUint32(4, 36 + total * 2, true);
  texto(8, 'WAVE');
  texto(12, 'fmt ');
  cab.setUint32(16, 16, true);
  cab.setUint16(20, 1, true); // PCM
  cab.setUint16(22, 1, true); // mono
  cab.setUint32(24, tasa, true);
  cab.setUint32(28, tasa * 2, true);
  cab.setUint16(32, 2, true);
  cab.setUint16(34, 16, true);
  texto(36, 'data');
  cab.setUint32(40, total * 2, true);
  return new Blob([cab.buffer, ...trozos], { type: 'audio/wav' });
}

/**
 * Transcribe una reunión completa. `onEstado({ fase, progreso, etaSeg })`:
 * fase = 'preparando' | 'enviando' | 'en_cola' | 'extrayendo' | 'transcribiendo'.
 * Al terminar deja `reunion.transcripcion = { segmentos, modelo, generadaEn }`.
 */
export async function transcribirReunion(reunion, obraNombre, onEstado = () => {}) {
  const partes = await getReunionPartes(reunion.id);
  if (!partes.length) throw new Error('Esta reunión todavía no tiene grabación.');
  if (partes.some((p) => !p.blob)) throw new Error('Faltan partes de la grabación por bajar de Drive.');
  onEstado({ fase: 'preparando', progreso: 0 });
  const wav = await partesAWav(partes, (p) => onEstado({ fase: 'preparando', progreso: p }));
  onEstado({ fase: 'enviando', progreso: 0 });
  const q = new URLSearchParams({
    nombre_archivo: 'reunion.wav',
    ramo_id: reunion.id,
    ramo_nombre: (obraNombre || 'Obra').slice(0, 190),
    fecha: reunion.fecha,
    modelo: 'small',
    titulo: (reunion.titulo || 'Reunión').slice(0, 190),
  });
  const res = await pedir(`/transcripciones?${q}`, { method: 'POST', body: wav, headers: { 'Content-Type': 'application/octet-stream' } }, 10 * 60 * 1000);
  if (!res.ok) throw new Error(await mensajeDeError(res));
  const trabajo = await res.json();
  await updateReunion(reunion.id, { transcripcionEnCurso: { trabajoId: trabajo.id, desde: Date.now() } });
  return esperarTranscripcion(reunion.id, onEstado);
}

/**
 * Espera a que termine la transcripción en curso de una reunión (también sirve
 * para retomar la espera si se cerró la pantalla mientras transcribía).
 */
export async function esperarTranscripcion(reunionId, onEstado = () => {}) {
  for (;;) {
    const reunion = await getReunion(reunionId);
    const trabajoId = reunion?.transcripcionEnCurso?.trabajoId;
    if (!trabajoId) return reunion;
    let t;
    try {
      const res = await pedir(`/transcripciones/${trabajoId}`);
      if (res.status === 404) {
        await updateReunion(reunionId, { transcripcionEnCurso: null });
        throw new Error('El Transcriptor ya no tiene ese trabajo. Vuelve a tocar Transcribir.');
      }
      if (!res.ok) throw new Error(await mensajeDeError(res));
      t = await res.json();
    } catch (err) {
      if (err.name === 'AbortError' || err instanceof TypeError) {
        onEstado({ fase: 'sin-conexion', progreso: 0 });
        await esperar(5000);
        continue;
      }
      throw err;
    }
    onEstado({ fase: t.estado, progreso: t.progreso || 0, etaSeg: t.etaSeg });
    if (t.estado === 'listo') {
      const seg = await pedir(`/transcripciones/${trabajoId}/segmentos`, {}, 30000);
      if (!seg.ok) throw new Error(await mensajeDeError(seg));
      const segmentos = (await seg.json()).map((s) => ({ inicio: s.inicio, fin: s.fin, texto: (s.texto || '').trim() }));
      const actualizada = await updateReunion(reunionId, {
        transcripcion: { segmentos, modelo: t.modelo, duracionSeg: t.duracion, generadaEn: Date.now() },
        transcripcionEnCurso: null,
      });
      // El Transcriptor no necesita guardar una copia: se borra de ahí (el texto ya quedó en la reunión).
      pedir(`/transcripciones/${trabajoId}`, { method: 'DELETE' }).catch(() => {});
      return actualizada;
    }
    if (t.estado === 'error' || t.estado === 'cancelado') {
      await updateReunion(reunionId, { transcripcionEnCurso: null });
      throw new Error(t.error || 'La transcripción se canceló.');
    }
    await esperar(3000);
  }
}

/** "[00:01:23] texto" por cada segmento: el formato que se guarda en Drive y que usa la minuta. */
export function transcripcionComoTexto(transcripcion) {
  const hms = (s) => {
    const t = Math.floor(s);
    return [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60].map((x) => String(x).padStart(2, '0')).join(':');
  };
  return (transcripcion?.segmentos || [])
    .map((s) => `${s.inicio != null ? `[${hms(s.inicio)}] ` : ''}${s.hablante ? `${s.hablante}: ` : ''}${s.texto}`)
    .join('\n');
}
