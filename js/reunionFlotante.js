// Ventanita flotante de la grabación (Document Picture-in-Picture de Chrome/Edge):
// queda SIEMPRE ENCIMA de las demás ventanas (Teams incluido), así se puede
// silenciar el micrófono de la grabación sin volver a Vizor (ej. te llaman por
// teléfono en plena reunión). Silenciar en Teams NO silencia la grabación de
// Vizor: son dos cosas distintas, por eso existe este botón.
import { estadoGrabacion, nivelesGrabacion, silenciarMicrofono, onGrabacion, formatoDuracion } from './reunionGrabadora.js';

let ventana = null;

export const flotanteDisponible = () => 'documentPictureInPicture' in window;
export const flotanteAbierto = () => !!ventana && !ventana.closed;

/** Abre la ventanita (necesita un toque del usuario). Devuelve true si quedó abierta. */
export async function abrirControlFlotante() {
  if (!flotanteDisponible() || !estadoGrabacion()) return false;
  if (flotanteAbierto()) { ventana.focus(); return true; }
  try {
    ventana = await window.documentPictureInPicture.requestWindow({ width: 280, height: 150 });
  } catch {
    ventana = null;
    return false;
  }
  const doc = ventana.document;
  doc.title = 'Vizor · Grabando';
  const estilo = doc.createElement('style');
  estilo.textContent = `
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #111827; color: #f9fafb;
      display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; height: 100vh; }
    .fila { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .rec { font-weight: 700; font-size: 15px; }
    .punto { display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: #ef4444; margin-right: 6px;
      animation: lat 1.2s infinite; }
    @keyframes lat { 50% { opacity: .3; } }
    .barra { flex: 1; height: 8px; background: #374151; border-radius: 4px; overflow: hidden; }
    .barra span { display: block; height: 100%; width: 0; background: #22c55e; transition: width .1s; }
    .chico { font-size: 12px; color: #d1d5db; white-space: nowrap; }
    button { width: 100%; flex: 1; border: 0; border-radius: 10px; font-size: 16px; font-weight: 700; cursor: pointer; padding: 10px; }
    .activo { background: #f9fafb; color: #111827; }
    .silenciado { background: #dc2626; color: #fff; }
  `;
  doc.head.appendChild(estilo);
  doc.body.innerHTML = `
    <div class="fila"><span class="rec"><span class="punto"></span>Grabando <span id="t"></span></span></div>
    <div class="fila"><span class="chico" id="etq">🎤 Tu micrófono</span><span class="barra"><span id="nv"></span></span></div>
    <button type="button" id="mute"></button>`;
  const boton = doc.getElementById('mute');
  const pintar = () => {
    const g = estadoGrabacion();
    if (!g) return;
    doc.getElementById('t').textContent = formatoDuracion(g.transcurridoMs);
    doc.getElementById('nv').style.width = `${Math.round(nivelesGrabacion().mic * 100)}%`;
    boton.className = g.micSilenciado ? 'silenciado' : 'activo';
    boton.textContent = g.micSilenciado ? '🔇 Micrófono silenciado · tocar para activar' : '🎤 Silenciar mi micrófono';
    doc.getElementById('etq').textContent = g.micSilenciado ? '🔇 Silenciado' : '🎤 Tu micrófono';
  };
  boton.addEventListener('click', () => {
    const g = estadoGrabacion();
    if (g) silenciarMicrofono(!g.micSilenciado);
    pintar();
  });
  pintar();
  const intervalo = setInterval(pintar, 200);
  const quitar = onGrabacion((g) => { if (!g) cerrarControlFlotante(); });
  ventana.addEventListener('pagehide', () => { clearInterval(intervalo); quitar(); ventana = null; });
  return true;
}

export function cerrarControlFlotante() {
  try { ventana?.close(); } catch { /* nada */ }
  ventana = null;
}
