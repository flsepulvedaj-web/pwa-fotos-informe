// Grabadora de reuniones (módulo Reuniones de Control).
//
// Junta dos fuentes de audio en una sola grabación:
//  - el MICRÓFONO (tu voz, o la sala si es presencial), y
//  - el AUDIO DEL SISTEMA del PC (las voces de Teams, Meet o Zoom). El navegador
//    solo lo entrega si al "compartir" se elige "Toda la pantalla" y se activa
//    "Compartir también el audio del sistema". Nadie de la reunión ve nada: es
//    solo entre Chrome/Edge y Vizor.
//
// Graba en PARTES de ~2 minutos, cada una un archivo completo y reproducible: si
// el PC se cuelga o se cierra la pestaña, se pierde a lo más la parte en curso, y
// cada parte se guarda en el aparato y se sube a Drive apenas se cierra.
//
// La grabación vive en este módulo (no en la pantalla): se puede cambiar de
// pantalla en la app y sigue grabando; un aviso flotante recuerda que está activa.
import { addReunionParte, updateReunion, getReunion, getReunionPartes } from './db.js';

let PARTE_MS = 2 * 60 * 1000;
/** Solo para las pruebas: partes más cortas. */
export function _parteMsParaPruebas(ms) { PARTE_MS = ms; }

let actual = null; // estado de la grabación en curso (una a la vez)
const oyentes = new Set();

export function onGrabacion(fn) {
  oyentes.add(fn);
  return () => oyentes.delete(fn);
}
const avisar = () => oyentes.forEach((fn) => { try { fn(estadoGrabacion()); } catch { /* nada */ } });

/** Resumen de la grabación en curso (o null): para pintar la pantalla y el aviso flotante. */
export function estadoGrabacion() {
  if (!actual) return null;
  return {
    reunionId: actual.reunionId,
    obraId: actual.obraId,
    titulo: actual.titulo,
    inicio: actual.inicio,
    transcurridoMs: Date.now() - actual.inicio,
    partes: actual.n,
    conAudioSistema: actual.conAudioSistema && !actual.sistemaTerminado,
    micSilenciado: actual.micSilenciado,
    avisos: [...actual.avisos],
  };
}

/** Nivel (0 a 1) del micrófono y del audio del sistema en este momento, para las barritas. */
export function nivelesGrabacion() {
  if (!actual) return { mic: 0, sistema: 0 };
  const medir = (analizador) => {
    if (!analizador) return 0;
    const datos = new Uint8Array(analizador.fftSize);
    analizador.getByteTimeDomainData(datos);
    let suma = 0;
    for (const v of datos) suma += ((v - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(suma / datos.length) * 4);
  };
  return { mic: medir(actual.analizadorMic), sistema: actual.sistemaTerminado ? 0 : medir(actual.analizadorSistema) };
}

/**
 * Silencia (o reactiva) TU micrófono en la grabación, sin parar de grabar el
 * audio de la reunión. Ej.: te llaman por teléfono en plena reunión.
 */
export function silenciarMicrofono(silenciar) {
  if (!actual) return;
  actual.micSilenciado = !!silenciar;
  actual.volumenMic.gain.setTargetAtTime(silenciar ? 0 : 1, actual.ctx.currentTime, 0.02);
  avisar();
}

function tipoDeAudio() {
  const opciones = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  return opciones.find((t) => window.MediaRecorder?.isTypeSupported?.(t)) || '';
}

/** Para las pruebas: permite reemplazar cómo se obtienen las fuentes de audio. */
const fuentes = {
  microfono: () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }),
  pantalla: () =>
    navigator.mediaDevices.getDisplayMedia({
      video: true,
      // Sin procesar: es el audio de la reunión tal como suena.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false },
      systemAudio: 'include',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
    }),
};
export const _fuentesParaPruebas = fuentes;

/**
 * Pide las fuentes de audio y empieza a grabar.
 *  - modo 'pc': micrófono + audio del sistema (Teams, Meet, Zoom).
 *  - modo 'micro': solo micrófono (reunión presencial o en altavoz).
 * Devuelve { ok: true } o { ok: false, motivo, mensaje }. Con motivo 'sin-audio-sistema'
 * la pantalla puede ofrecer reintentar o seguir solo con el micrófono (`soloMicrofono: true`).
 */
export async function iniciarGrabacion(reunion, { modo = 'pc', soloMicrofono = false } = {}) {
  if (actual) return { ok: false, motivo: 'ocupada', mensaje: 'Ya hay una reunión grabándose. Termínala antes de empezar otra.' };
  if (!window.MediaRecorder) return { ok: false, motivo: 'sin-soporte', mensaje: 'Este navegador no puede grabar audio. Usa Chrome o Edge.' };

  let mic = null;
  let pantalla = null;
  try {
    mic = await fuentes.microfono();
  } catch (err) {
    console.error(err);
    return { ok: false, motivo: 'sin-microfono', mensaje: 'No se pudo usar el micrófono. Revisa que Chrome tenga permiso para usarlo (el candado junto a la dirección).' };
  }

  if (modo === 'pc' && !soloMicrofono) {
    try {
      pantalla = await fuentes.pantalla();
    } catch (err) {
      mic.getTracks().forEach((t) => t.stop());
      if (err?.name === 'NotAllowedError') return { ok: false, motivo: 'cancelado', mensaje: 'No se compartió la pantalla, así que no se empezó a grabar.' };
      console.error(err);
      return { ok: false, motivo: 'sin-pantalla', mensaje: 'Este navegador no deja capturar el audio de la reunión. Usa Chrome o Edge en el computador.' };
    }
    if (!pantalla.getAudioTracks().length) {
      pantalla.getTracks().forEach((t) => t.stop());
      mic.getTracks().forEach((t) => t.stop());
      return {
        ok: false,
        motivo: 'sin-audio-sistema',
        mensaje: 'No llegó el audio de la reunión: hay que elegir "Toda la pantalla" y activar "Compartir también el audio del sistema".',
      };
    }
  }

  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const destino = ctx.createMediaStreamDestination();
  const analizadorMic = ctx.createAnalyser();
  analizadorMic.fftSize = 1024;
  const srcMic = ctx.createMediaStreamSource(mic);
  // El micrófono pasa por un "volumen" propio: así se puede silenciar SOLO en la
  // grabación (silenciarse en Teams no afecta a Vizor; son cosas distintas).
  const volumenMic = ctx.createGain();
  srcMic.connect(volumenMic);
  volumenMic.connect(analizadorMic);
  volumenMic.connect(destino);

  let analizadorSistema = null;
  if (pantalla) {
    const srcSistema = ctx.createMediaStreamSource(new MediaStream(pantalla.getAudioTracks()));
    analizadorSistema = ctx.createAnalyser();
    analizadorSistema.fftSize = 1024;
    srcSistema.connect(analizadorSistema);
    srcSistema.connect(destino);
  }
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {});

  // Si la reunión ya tenía partes (se grabó antes o se interrumpió), se sigue numerando desde ahí.
  const yaGrabadas = (await getReunionPartes(reunion.id)).reduce((max, p) => Math.max(max, p.n), 0);
  const inicio = Date.now();
  actual = {
    reunionId: reunion.id,
    obraId: reunion.obraId,
    titulo: reunion.titulo,
    inicio,
    n: yaGrabadas,
    mimeType: tipoDeAudio(),
    ctx,
    destino,
    mic,
    pantalla,
    analizadorMic,
    analizadorSistema,
    volumenMic,
    micSilenciado: false,
    conAudioSistema: !!pantalla,
    sistemaTerminado: false,
    avisos: [],
    recorder: null,
    temporizador: null,
    terminando: false,
    guardados: [],
  };

  // Si se deja de compartir (botón "Dejar de compartir" de Chrome), se sigue grabando el micrófono.
  pantalla?.getTracks().forEach((t) =>
    t.addEventListener('ended', () => {
      if (!actual || actual.sistemaTerminado) return;
      actual.sistemaTerminado = true;
      actual.avisos.push('Se dejó de compartir el audio de la reunión: desde ahí se graba solo tu micrófono.');
      avisar();
    })
  );

  await updateReunion(reunion.id, { estado: 'grabando', inicio, modoGrabacion: pantalla ? 'pc' : 'micro' });
  window.addEventListener('beforeunload', avisoAlCerrar);
  nuevaParte();
  avisar();
  return { ok: true };
}

function avisoAlCerrar(e) {
  if (!actual) return;
  e.preventDefault();
  e.returnValue = 'Hay una reunión grabándose. Si cierras, se pierde lo que va de la parte actual.';
  return e.returnValue;
}

function nuevaParte() {
  const g = actual;
  if (!g) return;
  const n = ++g.n;
  const trozos = [];
  const comienzo = Date.now();
  const opciones = g.mimeType ? { mimeType: g.mimeType, audioBitsPerSecond: 48000 } : { audioBitsPerSecond: 48000 };
  const recorder = new MediaRecorder(g.destino.stream, opciones);
  g.recorder = recorder;
  recorder.ondataavailable = (e) => { if (e.data?.size) trozos.push(e.data); };
  recorder.onstop = () => {
    const blob = new Blob(trozos, { type: recorder.mimeType || g.mimeType || 'audio/webm' });
    // Cada parte se guarda en el aparato apenas se cierra (lo más importante: que no se pierda).
    const guardado = blob.size
      ? addReunionParte({ reunionId: g.reunionId, n, blob, mimeType: blob.type, duracionMs: Date.now() - comienzo })
          .then(() => {
            avisar();
            // Se sube a Drive en segundo plano (si no hay internet, queda para después).
            import('./reunionSync.js').then((m) => m.subirPendientesEnFondo(g.reunionId)).catch(() => {});
          })
          .catch((err) => console.error('No se pudo guardar una parte de la grabación:', err))
      : Promise.resolve();
    g.guardados.push(guardado);
    if (!g.terminando) nuevaParte();
  };
  recorder.start(10000); // entrega datos cada 10 s (así la parte no depende de un solo bloque gigante)
  g.temporizador = setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, PARTE_MS);
  avisar();
}

/** Termina la grabación: cierra la última parte, suelta el micrófono y la pantalla. Devuelve la reunión actualizada. */
export async function detenerGrabacion() {
  const g = actual;
  if (!g) return null;
  g.terminando = true;
  clearTimeout(g.temporizador);
  const ultimo = new Promise((resolve) => {
    if (g.recorder && g.recorder.state !== 'inactive') {
      g.recorder.addEventListener('stop', () => setTimeout(resolve, 0), { once: true });
      g.recorder.stop();
    } else resolve();
  });
  await ultimo;
  await Promise.all(g.guardados);
  g.mic?.getTracks().forEach((t) => t.stop());
  g.pantalla?.getTracks().forEach((t) => t.stop());
  await g.ctx.close().catch(() => {});
  actual = null;
  window.removeEventListener('beforeunload', avisoAlCerrar);
  const fin = Date.now();
  const anterior = await getReunion(g.reunionId);
  const reunion = await updateReunion(g.reunionId, { estado: 'grabada', fin, duracionMs: (anterior?.duracionMs || 0) + (fin - g.inicio) });
  avisar();
  return reunion;
}

export function formatoDuracion(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const seg = s % 60;
  const dos = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${dos(m)}:${dos(seg)}` : `${dos(m)}:${dos(seg)}`;
}
