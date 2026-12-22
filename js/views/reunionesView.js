import { getObra, updateObra, createReunion, getReunionesByObra, getReunion, updateReunion, getReunionPartes } from '../db.js';
import { getSignedInEmail, openFolderPicker, isSignedIn } from '../googleDrive.js';
import { modulesForEmail, getCachedPermissions } from '../permissions.js';
import { uploadObrasIndex } from '../obraSync.js';
import { navigate } from '../router.js';
import { promptDialog, toast, escapeHTML, confirmDialog } from '../utils.js';
import { iniciarGrabacion, detenerGrabacion, estadoGrabacion, nivelesGrabacion, onGrabacion, formatoDuracion, silenciarMicrofono, mantenerPantallaEncendida } from '../reunionGrabadora.js';
import { abrirControlFlotante, flotanteDisponible } from '../reunionFlotante.js';
import { esTelefono } from '../reunionTranscriptor.js';
import { subirPendientesEnFondo, asegurarCarpetaObra, subirTranscripcion, traerReunionesDeDrive, traerPartesDeDrive, bajarPartesFaltantes } from '../reunionSync.js';
import { leerTranscripcionArchivo, hablantesDe } from '../reunionTranscripcionSubida.js';
import { datosMinutaPorDefecto, generarMinuta, wordDeMinuta, subirMinutaADrive, nombreArchivoMinuta } from '../reunionMinuta.js';
import { estadoTranscriptor, activarTranscriptor, transcriptorVistoAntes, transcribirReunion, esperarTranscripcion, transcripcionComoTexto, buscarInstaladorTranscriptor, DESCARGA_TRANSCRIPTOR } from '../reunionTranscriptor.js';

// Reuniones cuya transcripción ya se está esperando en esta sesión (para no esperar dos veces).
const esperandoTranscripcion = new Set();

const MODALIDADES = ['Teams', 'Meet', 'Zoom', 'Presencial', 'Otra'];
const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const fechaLinda = (iso) => (iso ? iso.split('-').reverse().join('-') : '');

async function conAcceso(container, obraId) {
  const email = await getSignedInEmail();
  const allowed = modulesForEmail(email, getCachedPermissions());
  if (allowed.includes('reuniones')) return email;
  container.innerHTML = `
    <header class="app-header"><button class="icon-btn" id="btn-back">←</button><span class="header-title">Reuniones</span></header>
    <main class="view-content"><div class="empty-state"><p>No tienes acceso a Reuniones.</p><p>Pídele acceso a Pancho.</p></div></main>`;
  container.querySelector('#btn-back').addEventListener('click', () => navigate(`/control/obra/${obraId}`));
  return null;
}

/** Lista de reuniones de una obra. */
export async function renderReunionesView(container, obraId) {
  let obra = await getObra(obraId);
  if (!obra) return navigate('/control');
  if (!(await conAcceso(container, obraId))) return;
  // La carpeta de Drive se arma sola (Proyectos LEN › REUNIONES › <obra>) si todavía no hay una.
  try {
    obra = await asegurarCarpetaObra(obra);
  } catch (err) {
    console.error('No se pudo preparar la carpeta de reuniones en Drive:', err);
  }
  const reuniones = await getReunionesByObra(obraId);
  const enCurso = estadoGrabacion();
  const partesPorReunion = await Promise.all(reuniones.map((r) => getReunionPartes(r.id)));

  container.innerHTML = `
    <header class="app-header">
      <button class="icon-btn" id="btn-back" title="Volver">←</button>
      <span class="header-title">Reuniones · ${escapeHTML(obra.name)}</span>
    </header>
    <main class="view-content">
      <section class="qc-card">
        ${obra.reunionesDriveFolderId
          ? `<p class="qc-hint">📁 Las grabaciones se guardan en Drive, en <strong>${escapeHTML(obra.reunionesDriveFolderName || 'la carpeta vinculada')}</strong>. <button type="button" class="link-btn" id="btn-link">Cambiar</button></p>`
          : `<p class="modal-message">Las grabaciones se guardarán solas en Drive, en <strong>Proyectos LEN › REUNIONES › ${escapeHTML(obra.name)}</strong>, apenas inicies sesión con Google.</p>
             <button type="button" class="btn btn-secondary" id="btn-link">📁 Elegir otra carpeta</button>`}
      </section>
      ${reuniones.length ? `<section class="qc-project-list">${reuniones.map((r, i) => {
        const partes = partesPorReunion[i];
        const enDrive = partes.filter((p) => p.driveFileId).length;
        const grabandoEsta = enCurso?.reunionId === r.id;
        const estado = grabandoEsta ? '🔴 Grabando ahora' : r.grabandoEnOtroAparato ? '📱 Grabándose en otro aparato' : r.estado === 'grabada' ? `✅ Grabada · ${formatoDuracion(r.duracionMs)}` : r.estado === 'grabando' ? '⚠️ Grabación interrumpida' : 'Sin grabar';
        return `
          <button type="button" class="qc-project-card" data-reunion="${r.id}">
            <span class="qc-project-name">${escapeHTML(r.titulo)}</span>
            <span class="qc-project-meta">${escapeHTML([fechaLinda(r.fecha), r.modalidad].filter(Boolean).join(' · '))}</span>
            <span class="qc-project-meta">${estado}${partes.length ? ` · ${enDrive} de ${partes.length} parte(s) en Drive` : ''}</span>
          </button>`;
      }).join('')}</section>` : `<div class="empty-state"><p>Todavía no hay reuniones.</p><p>Toca ➕ para crear una y grabarla.</p></div>`}
    </main>
    <div class="fab-row"><button class="fab fab-primary" id="btn-new" title="Nueva reunión">➕</button></div>
  `;

  if (!renderReunionesView.trayendo) {
    renderReunionesView.trayendo = true;
    traerReunionesDeDrive(obraId)
      .then((cambios) => { if (cambios && container.isConnected) renderReunionesView(container, obraId); })
      .catch((err) => console.error('No se pudieron traer las reuniones de Drive:', err))
      .finally(() => { renderReunionesView.trayendo = false; });
  }
  container.querySelector('#btn-back').addEventListener('click', () => navigate(`/control/obra/${obraId}`));
  container.querySelectorAll('[data-reunion]').forEach((b) => b.addEventListener('click', () => navigate(`/control/obra/${obraId}/reuniones/${b.dataset.reunion}`)));
  container.querySelector('#btn-link').addEventListener('click', async () => {
    try {
      const picked = await openFolderPicker();
      if (!picked) return;
      await updateObra(obraId, { reunionesDriveFolderId: picked.id, reunionesDriveFolderName: picked.name });
      uploadObrasIndex();
      toast(`Carpeta vinculada: "${picked.name}".`);
      renderReunionesView(container, obraId);
    } catch (err) {
      console.error(err);
      toast('No se pudo conectar con Google Drive.');
    }
  });
  container.querySelector('#btn-new').addEventListener('click', async () => {
    const r = await promptDialog({
      title: 'Nueva reunión',
      fields: [
        { name: 'titulo', label: 'Nombre de la reunión', placeholder: 'Ej: Reunión semanal BID - PM - A&E', maxlength: 150 },
        { name: 'fecha', label: 'Fecha', type: 'date', value: hoyISO() },
        { name: 'modalidad', label: 'Modalidad', type: 'select', value: 'Teams', options: MODALIDADES.map((m) => ({ value: m, label: m })) },
        { name: 'convoca', label: 'Convoca', placeholder: 'Ej: LEN (Jéssica Ruiz)', maxlength: 120 },
      ],
      confirmLabel: 'Crear',
    });
    if (!r?.titulo) return;
    const reunion = await createReunion({ obraId, titulo: r.titulo.trim(), fecha: r.fecha || hoyISO(), modalidad: r.modalidad, convoca: (r.convoca || '').trim() });
    navigate(`/control/obra/${obraId}/reuniones/${reunion.id}`);
  });
}

/** Una reunión: consentimiento, grabación, partes guardadas y reproducción. */
export async function renderReunionView(container, obraId, reunionId) {
  const obra = await getObra(obraId);
  const email = await conAcceso(container, obraId);
  if (!email) return;
  let reunion = await getReunion(reunionId);
  if (!obra || !reunion) return navigate(`/control/obra/${obraId}/reuniones`);

  let partes = await getReunionPartes(reunionId);
  let reproductorUrls = [];
  let pintadoGrabando = false;

  async function recargar() {
    reunion = await getReunion(reunionId);
    partes = await getReunionPartes(reunionId);
  }

  function bloqueConsentimiento() {
    return `
      <section class="qc-card">
        <h3>Antes de grabar</h3>
        <label class="reu-consent">
          <input type="checkbox" id="chk-consent" />
          <span>Pregunté a todos los asistentes y <strong>estuvieron de acuerdo</strong> con que la reunión se grabe y se transcriba.</span>
        </label>
        <div class="reu-modos">
          ${esTelefono()
            ? `<button type="button" class="btn btn-primary" id="btn-grabar-micro" disabled>🎤 Grabar con el micrófono del teléfono</button>
               <p class="qc-hint">Para reuniones presenciales o con Teams en altavoz. Deja el teléfono en la mesa cerca de quienes hablan. Puedes apagar la pantalla: sigue grabando (si el teléfono corta el micrófono, Vizor te avisa con la hora). Si tu teléfono pausa la grabación, usa el <strong>modo mesa</strong> (pantalla negra encendida). Después, en el PC, la reunión aparece sola para transcribirla y hacer la minuta.</p>`
            : `<button type="button" class="btn btn-primary" id="btn-grabar-pc" disabled>🎙️ Grabar reunión del PC (Teams, Meet, Zoom)</button>
               <button type="button" class="btn btn-secondary" id="btn-grabar-micro" disabled>🎤 Grabar solo con el micrófono (presencial)</button>`}
        </div>
        <details class="reu-ayuda"${esTelefono() ? ' hidden' : ''}>
          <summary>¿Cómo escucha la reunión de Meet o Teams?</summary>
          <ol>
            <li>Únete a la reunión como siempre.</li>
            <li>Aquí toca <strong>Grabar reunión del PC</strong>. Chrome te mostrará una ventana para compartir.</li>
            <li><strong>Meet o Teams en Chrome:</strong> elige la pestaña de la reunión y deja marcado <strong>"Compartir también el audio de la pestaña"</strong>. Luego <strong>Compartir</strong>.</li>
            <li><strong>App de Teams o Zoom:</strong> elige <strong>"Toda la pantalla"</strong> y activa <strong>"Compartir también el audio del sistema"</strong>.</li>
            <li>Listo: se graban las voces de Teams y tu micrófono. Nadie de la reunión ve tu pantalla; es solo entre Chrome y Vizor.</li>
            <li>No cierres la barrita de Chrome que dice "Compartiendo" hasta terminar.</li>
          </ol>
          <p class="qc-hint">Si al compartir la pantalla se pone negra, usa la reunión en Chrome y elige su pestaña.</p>
        </details>
      </section>`;
  }

  function bloqueGrabando(g) {
    return `
      <section class="qc-card reu-grabando">
        <p class="reu-rec">🔴 Grabando <span id="reu-tiempo">${formatoDuracion(g.transcurridoMs)}</span></p>
        <div class="reu-niveles">
          <label>🎤 Tu micrófono <span class="reu-barra"><span id="nivel-mic"></span></span></label>
          ${g.conAudioSistema ? '<label>🖥️ Audio de la reunión <span class="reu-barra"><span id="nivel-sis"></span></span></label>' : '<p class="qc-hint">Solo micrófono.</p>'}
        </div>
        ${g.avisos.map((a) => `<p class="qc-hint qc-warn">⚠️ ${escapeHTML(a)}</p>`).join('')}
        <button type="button" class="btn ${g.micSilenciado ? 'reu-mute-on' : 'btn-secondary'} reu-mute" id="btn-mute">${g.micSilenciado ? '🔇 Tu micrófono está silenciado · tocar para activar' : '🎤 Silenciar mi micrófono en la grabación'}</button>
        <p class="qc-hint">Ojo: silenciarte en Teams <strong>no</strong> silencia esta grabación. Si te llaman o hablas algo privado, usa este botón (el audio de la reunión se sigue grabando).</p>
        <p class="qc-hint qc-warn" id="reu-mic-cortado" ${g.micCortado ? '' : 'hidden'}>⚠️ El aparato cortó el micrófono en este momento (¿llamada o pantalla bloqueada?). Lo que se diga ahora no queda grabado.</p>
        ${esTelefono() ? '<button type="button" class="btn btn-secondary" id="btn-modo-mesa">🌙 Modo mesa (pantalla negra, sigue grabando)</button>' : ''}
        ${flotanteDisponible() ? '<button type="button" class="btn btn-secondary" id="btn-flotante">🪟 Abrir controles flotantes (quedan encima de Teams)</button>' : ''}
        <p class="qc-hint">Puedes cambiar de pantalla en Vizor: sigue grabando. Cada 2 minutos se guarda una parte y se sube a Drive.</p>
        <button type="button" class="btn btn-primary reu-stop" id="btn-terminar">⏹ Terminar grabación</button>
      </section>`;
  }

  function bloquePartes() {
    if (!partes.length) return '';
    const enDrive = partes.filter((p) => p.driveFileId).length;
    return `
      <section class="qc-card">
        <h3>Grabación</h3>
        <p class="qc-hint">${partes.length} parte(s) · ${formatoDuracion(partes.every((p) => p.duracionMs) ? partes.reduce((s, p) => s + p.duracionMs, 0) : reunion.duracionMs || 0)} · ${enDrive === partes.length ? '☁️ todo en Drive' : `☁️ ${enDrive} de ${partes.length} en Drive`}</p>
        ${partes.some((p) => !p.blob)
          ? `<p class="qc-hint">📱 Grabada en otro aparato: ${partes.filter((p) => !p.blob).length} parte(s) están en Drive y se bajan al escuchar o transcribir.</p>
             <button type="button" class="btn btn-secondary" id="btn-bajar-partes">⬇️ Bajar la grabación para escucharla</button>`
          : '<audio id="reu-audio" controls preload="none" class="reu-audio"></audio>'}
        ${reunion.grabandoEnOtroAparato ? '<p class="qc-hint qc-warn">📱 Esta reunión se está grabando en otro aparato. Espera a que termine antes de transcribir.</p>' : ''}
        <p class="qc-hint" id="reu-parte-actual"></p>
        ${enDrive < partes.length ? `<button type="button" class="btn btn-secondary" id="btn-subir">☁️ Subir a Drive ahora</button>` : ''}
        ${!obra.reunionesDriveFolderId ? '<p class="qc-hint qc-warn">Todavía no se pudo crear la carpeta en Drive (¿sin internet o sin sesión de Google?). Mientras, todo queda guardado en este aparato y se sube después.</p>' : ''}
      </section>`;
  }

  function paint() {
    reproductorUrls.forEach((u) => URL.revokeObjectURL(u));
    reproductorUrls = [];
    const g = estadoGrabacion();
    const grabandoEsta = g?.reunionId === reunionId;
    const otraGrabando = g && !grabandoEsta;
    pintadoGrabando = grabandoEsta;
    const interrumpida = reunion.estado === 'grabando' && !grabandoEsta;

    container.innerHTML = `
      <header class="app-header">
        <button class="icon-btn" id="btn-back" title="Volver">←</button>
        <span class="header-title">${escapeHTML(reunion.titulo)}</span>
      </header>
      <main class="view-content">
        <section class="qc-card">
          <dl class="qc-meta">
            <dt>Fecha</dt><dd>${escapeHTML(fechaLinda(reunion.fecha))}</dd>
            ${reunion.modalidad ? `<dt>Modalidad</dt><dd>${escapeHTML(reunion.modalidad)}</dd>` : ''}
            ${reunion.convoca ? `<dt>Convoca</dt><dd>${escapeHTML(reunion.convoca)}</dd>` : ''}
            ${reunion.consentimiento ? `<dt>Consentimiento</dt><dd>✅ Confirmado por ${escapeHTML(reunion.consentimiento.confirmadoPor || '')} el ${escapeHTML(new Date(reunion.consentimiento.fechaHora).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</dd>` : ''}
          </dl>
        </section>
        ${otraGrabando ? `<section class="qc-card"><p class="qc-hint qc-warn">Hay otra reunión grabándose ("${escapeHTML(g.titulo)}"). Termínala antes de grabar esta.</p></section>` : ''}
        ${interrumpida ? `<section class="qc-card"><p class="modal-message">⚠️ La grabación se interrumpió (se cerró la app o el computador). Lo grabado hasta ahí quedó guardado: ${partes.length} parte(s).</p>
          <button type="button" class="btn btn-secondary" id="btn-cerrar-interrumpida">Marcar como terminada</button></section>` : ''}
        ${grabandoEsta ? bloqueGrabando(g) : otraGrabando ? '' : reunion.estado === 'grabada' || interrumpida
          ? `${bloqueConsentimiento().replace('<h3>Antes de grabar</h3>', '<h3>¿Grabar otra parte?</h3>')}`
          : bloqueConsentimiento()}
        ${bloquePartes()}
        <section class="qc-card" id="reu-transcripcion"></section>
        <section class="qc-card" id="reu-minuta" hidden></section>
      </main>`;

    container.querySelector('#btn-back').addEventListener('click', () => navigate(`/control/obra/${obraId}/reuniones`));
    bind();
  }

  function bind() {
    const chk = container.querySelector('#chk-consent');
    const botones = [container.querySelector('#btn-grabar-pc'), container.querySelector('#btn-grabar-micro')].filter(Boolean);
    chk?.addEventListener('change', () => botones.forEach((b) => { b.disabled = !chk.checked; }));
    container.querySelector('#btn-grabar-pc')?.addEventListener('click', () => empezar('pc'));
    container.querySelector('#btn-grabar-micro')?.addEventListener('click', () => empezar('micro'));
    container.querySelector('#btn-terminar')?.addEventListener('click', terminar);
    container.querySelector('#btn-mute')?.addEventListener('click', () => {
      const g = estadoGrabacion();
      if (g) silenciarMicrofono(!g.micSilenciado);
    });
    container.querySelector('#btn-modo-mesa')?.addEventListener('click', abrirModoMesa);
    container.querySelector('#btn-bajar-partes')?.addEventListener('click', async (ev) => {
      const b = ev.currentTarget;
      b.disabled = true;
      try {
        await bajarPartesFaltantes(reunionId, (h, t) => { b.textContent = `⬇️ Bajando de Drive… ${h} de ${t}`; });
        await recargar();
        paint();
      } catch (err) {
        console.error(err);
        toast('No se pudo bajar la grabación de Drive. Revisa la conexión.');
        b.disabled = false;
        b.textContent = '⬇️ Bajar la grabación para escucharla';
      }
    });
    container.querySelector('#btn-flotante')?.addEventListener('click', async () => {
      if (!(await abrirControlFlotante())) toast('No se pudo abrir la ventanita flotante en este navegador.');
    });
    container.querySelector('#btn-subir')?.addEventListener('click', async () => {
      toast('Subiendo a Drive…');
      const r = await subirPendientesEnFondo(reunionId);
      await recargar();
      toast(r?.motivo === 'sin-carpeta' ? 'No se pudo crear la carpeta de reuniones en Drive.' : r?.motivo === 'sin-sesion' ? 'Inicia sesión con Google para subir.' : r?.error ? 'No se pudo subir. Revisa la conexión.' : '☁️ Listo.');
      paint();
    });
    container.querySelector('#btn-cerrar-interrumpida')?.addEventListener('click', async () => {
      await updateReunion(reunionId, { estado: 'grabada' });
      await recargar();
      paint();
    });
    prepararReproductor();
    if (pintadoGrabando) animarNiveles();
    pintarTranscripcion();
    pintarMinuta();
  }

  // ---------- Transcripción ----------

  const FASES = {
    preparando: 'Preparando el audio',
    enviando: 'Enviando al Transcriptor',
    en_cola: 'En cola',
    extrayendo: 'Preparando',
    transcribiendo: 'Transcribiendo',
    'sin-conexion': 'Esperando al Transcriptor (¿se cerró? Actívalo de nuevo)',
  };
  let progresoActual = null;

  // Cambia el botón Descargar al enlace directo del .exe en cuanto se sepa cuál es.
  function prepararDescarga(caja) {
    buscarInstaladorTranscriptor().then((inst) => {
      const a = caja.querySelector('#btn-descargar');
      if (!inst || !a) return;
      a.href = inst.url;
      a.removeAttribute('target');
      a.textContent = `⬇️ Descargar el Transcriptor de Vizor (${inst.mb} MB)`;
      a.addEventListener('click', () => toast(`Descargando el instalador (${inst.mb} MB)… cuando termine, ábrelo desde las descargas de Chrome.`));
    });
  }

  // ---------------- Minuta (formato LEN) ----------------
  let formMinutaAbierto = false;
  let generandoMinuta = false;

  function descargar(blob, nombre) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nombre;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  function htmlMinuta(m) {
    const lista = (xs, f) => (xs?.length ? xs.map(f).join('') : '');
    const tablaHtml = (cols, filas) => `<div class="reu-min-tabla"><table><thead><tr>${cols.map((c) => `<th>${escapeHTML(c)}</th>`).join('')}</tr></thead><tbody>${filas.map((f) => `<tr>${f.map((v) => `<td>${escapeHTML(v)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    return `
      ${m.dudas?.length ? `<div class="reu-min-dudas"><strong>⚠️ Revisa antes de enviar:</strong><ul>${lista(m.dudas, (d) => `<li>${escapeHTML(d)}</li>`)}</ul></div>` : ''}
      <p class="reu-min-titulo">${escapeHTML(m.titulo)}</p>
      <p>${escapeHTML(m.resumen)}</p>
      <h4>Participantes</h4>
      ${m.participantes?.length ? tablaHtml(['Nombre', 'Organización', 'Rol'], m.participantes.map((x) => [x.nombre, x.organizacion, x.rol])) : '<p class="qc-hint">Por definir.</p>'}
      <h4>Objetivo</h4><p>${escapeHTML(m.objetivo)}</p>
      <h4>Temas tratados</h4><ul>${lista(m.temas, (t) => `<li><strong>${escapeHTML(t.tema)}:</strong> ${escapeHTML(t.detalle)}</li>`)}</ul>
      <h4>Acuerdos</h4>${m.acuerdos?.length ? `<ol>${lista(m.acuerdos, (a) => `<li>${escapeHTML(a)}</li>`)}</ol>` : '<p class="qc-hint">No se registraron acuerdos.</p>'}
      <h4>Compromisos</h4>
      ${m.compromisos?.length ? tablaHtml(['N°', 'Compromiso', 'Responsable', 'Plazo'], m.compromisos.map((c, i) => [String(i + 1), c.compromiso, c.responsable, c.plazo])) : '<p class="qc-hint">No se registraron compromisos.</p>'}
      <h4>Observaciones del PML</h4>
      ${m.observaciones_pml?.length ? `${m.observaciones_pml_intro ? `<p>${escapeHTML(m.observaciones_pml_intro)}</p>` : ''}<ul>${lista(m.observaciones_pml, (o) => `<li><strong>${escapeHTML(o.tema)}:</strong> ${escapeHTML(o.detalle)}</li>`)}</ul>` : '<p class="qc-hint">Sin observaciones.</p>'}
      <h4>Próxima reunión</h4><p>${escapeHTML(m.proxima_reunion?.descripcion || 'Por definir.')}</p>
      ${m.proxima_reunion?.temario?.length ? `<ul>${lista(m.proxima_reunion.temario, (t) => `<li>${escapeHTML(t)}</li>`)}</ul>` : ''}
      <div class="reu-min-interna">
        <h4>🔒 Apreciaciones internas de LEN (no se envían)</h4>
        ${m.apreciaciones_intro ? `<p>${escapeHTML(m.apreciaciones_intro)}</p>` : ''}
        ${m.apreciaciones_internas?.length ? tablaHtml(['Tema', 'Apreciación', 'Acción LEN'], m.apreciaciones_internas.map((a) => [a.tema, a.apreciacion, a.accion])) : '<p class="qc-hint">Sin apreciaciones internas.</p>'}
      </div>`;
  }

  function pintarMinuta() {
    const caja = container.querySelector('#reu-minuta');
    if (!caja) return;
    if (!reunion.transcripcion || estadoGrabacion()?.reunionId === reunionId) {
      caja.hidden = true;
      return;
    }
    caja.hidden = false;
    if (generandoMinuta) {
      caja.innerHTML = `<h3>🧾 Minuta</h3>
        <p class="modal-message">🤖 La IA está redactando la minuta en el formato de LEN…</p>
        <p class="qc-hint">Suele tardar entre 1 y 3 minutos, según lo larga que fue la reunión. No cierres Vizor.</p>
        <div class="reu-barra reu-barra-grande"><span class="reu-progreso-indeterminado"></span></div>`;
      return;
    }
    if (!reunion.minuta && !formMinutaAbierto) {
      caja.innerHTML = `<h3>🧾 Minuta</h3>
        <p class="qc-hint">Con la transcripción, la IA redacta la minuta en el formato de LEN (datos, participantes, temas, acuerdos, compromisos, observaciones del PML, próxima reunión y apreciaciones internas). La revisas y la descargas en Word.</p>
        <button type="button" class="btn btn-primary" id="btn-abrir-minuta">🧾 Preparar la minuta</button>`;
      caja.querySelector('#btn-abrir-minuta').addEventListener('click', () => { formMinutaAbierto = true; pintarMinuta(); });
      return;
    }
    if (formMinutaAbierto) {
      const d = datosMinutaPorDefecto(reunion, obra);
      const campo = (id, etiqueta, valor, ayuda = '') =>
        `<label>${etiqueta}<input type="text" id="${id}" value="${escapeHTML(valor || '')}" ${ayuda ? `placeholder="${escapeHTML(ayuda)}"` : ''}></label>`;
      caja.innerHTML = `<h3>🧾 Minuta · datos</h3>
        <p class="qc-hint">Revisa estos datos (la IA no los adivina). El encabezado, "Proyecto" y "Redacta" se recuerdan para las próximas reuniones de esta obra.</p>
        <div class="modal-form reu-min-form">
          ${campo('m-enc1', 'Encabezado del proyecto (línea 1, opcional)', d.encabezado1, 'Ej: SOLICITUD DE PROPUESTA SDP N° 26-051, BID')}
          ${campo('m-enc2', 'Encabezado del proyecto (línea 2, opcional)', d.encabezado2, 'Ej: nombre del servicio o del proyecto')}
          ${campo('m-fecha', 'Fecha y hora', d.fechaHora)}
          ${campo('m-dur', 'Duración', d.duracion, 'Ej: 40 minutos')}
          ${campo('m-mod', 'Modalidad', d.modalidad)}
          ${campo('m-convoca', 'Convoca', d.convoca, 'Ej: BID (Francisca López)')}
          ${campo('m-proyecto', 'Proyecto', d.proyecto)}
          ${campo('m-redacta', 'Redacta', d.redacta, 'Ej: LEN, PML del proyecto')}
          <label>Indicaciones para la IA (opcional)<textarea id="m-instr" rows="3" placeholder="Ej: Carolina es de A&E. La próxima reunión es el martes 9 a las 11:30. No incluir el tema de honorarios.">${escapeHTML(reunion.minuta?.instrucciones || '')}</textarea></label>
        </div>
        <div class="reu-modos">
          <button type="button" class="btn btn-primary" id="btn-generar-minuta">🤖 ${reunion.minuta ? 'Volver a generar la minuta' : 'Generar la minuta'}</button>
          <button type="button" class="btn btn-secondary" id="btn-cancelar-minuta">Cancelar</button>
        </div>
        ${reunion.minuta ? '<p class="qc-hint">Ojo: volver a generar reemplaza la minuta actual.</p>' : ''}`;
      caja.querySelector('#btn-cancelar-minuta').addEventListener('click', () => { formMinutaAbierto = false; pintarMinuta(); });
      caja.querySelector('#btn-generar-minuta').addEventListener('click', async () => {
        const v = (id) => caja.querySelector(`#${id}`).value.trim();
        const datos = {
          ...d,
          encabezado1: v('m-enc1'), encabezado2: v('m-enc2'), fechaHora: v('m-fecha'), duracion: v('m-dur'),
          modalidad: v('m-mod'), convoca: v('m-convoca'), proyecto: v('m-proyecto'), redacta: v('m-redacta'),
        };
        const instrucciones = caja.querySelector('#m-instr').value;
        generandoMinuta = true;
        pintarMinuta();
        try {
          await generarMinuta({ reunion, obra, datos, instrucciones, autor: email });
          await recargar();
          formMinutaAbierto = false;
          toast('🧾 Minuta lista. Revísala y descarga el Word.');
          if (isSignedIn()) {
            subirMinutaADrive(reunionId)
              .then(async (ok) => { if (ok) { await recargar(); if (container.isConnected) pintarMinuta(); } })
              .catch((err) => console.error('No se pudo subir la minuta a Drive:', err));
          }
        } catch (err) {
          console.error(err);
          toast(err.message || 'No se pudo generar la minuta.');
        } finally {
          generandoMinuta = false;
          if (container.isConnected) pintarMinuta();
        }
      });
      return;
    }
    const mm = reunion.minuta;
    caja.innerHTML = `<h3>🧾 Minuta</h3>
      <p class="qc-hint">Redactada por la IA el ${escapeHTML(new Date(mm.generadaEn).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}${mm.enDrive ? ' · ☁️ Word guardado en Drive' : ''} · Revísala antes de enviarla: en Word la puedes corregir.</p>
      <div class="reu-modos">
        <button type="button" class="btn btn-primary" id="btn-word-enviar">⬇️ Word para enviar</button>
        <button type="button" class="btn btn-secondary" id="btn-word-interno">⬇️ Word interno (con apreciaciones LEN)</button>
      </div>
      <details class="reu-min-vista" open><summary>Ver la minuta</summary>${htmlMinuta(mm.contenido)}</details>
      <button type="button" class="btn btn-secondary reu-min-rehacer" id="btn-rehacer-minuta">✏️ Cambiar datos o indicaciones y volver a generar</button>`;
    const bajar = async (interna) => {
      try {
        descargar(await wordDeMinuta(reunion, { interna }), nombreArchivoMinuta(reunion, interna));
      } catch (err) {
        console.error(err);
        toast('No se pudo armar el Word de la minuta.');
      }
    };
    caja.querySelector('#btn-word-enviar').addEventListener('click', () => bajar(false));
    caja.querySelector('#btn-word-interno').addEventListener('click', () => bajar(true));
    caja.querySelector('#btn-rehacer-minuta').addEventListener('click', () => { formMinutaAbierto = true; pintarMinuta(); });
  }

  // Botón "Subir una transcripción" (ej. la de Teams), debajo de lo que muestre el bloque.
  function agregarSubida(caja) {
    if (!caja || caja.hidden || progresoActual || reunion.transcripcionEnCurso) return;
    const hay = !!reunion.transcripcion;
    const div = document.createElement('div');
    div.className = 'reu-subida';
    div.innerHTML = `
      <button type="button" class="btn ${!partes.length && !hay ? 'btn-primary' : 'btn-secondary'}" id="btn-subir-trans">📄 ${hay ? 'Reemplazar por otra transcripción (archivo)' : 'Subir una transcripción (la de Teams u otra)'}</button>
      <input type="file" id="in-trans" accept=".docx,.vtt,.srt,.txt" hidden>
      <p class="qc-hint">Sirve la que descargas de Teams (.docx o .vtt) o un .txt. La de Teams trae quién dijo qué.</p>`;
    caja.appendChild(div);
    const input = div.querySelector('#in-trans');
    div.querySelector('#btn-subir-trans').addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const archivo = input.files?.[0];
      input.value = '';
      if (!archivo) return;
      let t;
      try {
        t = await leerTranscripcionArchivo(archivo);
      } catch (err) {
        console.error(err);
        toast(err.message || 'No se pudo leer el archivo.');
        return;
      }
      const quienes = hablantesDe(t);
      const resumen = `"${archivo.name}": ${t.segmentos.length} intervenciones${quienes.length ? ` de ${quienes.length} persona(s) (${quienes.slice(0, 6).join(' · ')}${quienes.length > 6 ? '…' : ''})` : ''}`;
      if (hay && !(await confirmDialog(`¿Reemplazar la transcripción actual por ${resumen}`, 'Reemplazar'))) return;
      await updateReunion(reunionId, { transcripcion: t });
      await recargar();
      toast(`Transcripción cargada: ${resumen}`);
      if (isSignedIn()) subirTranscripcion(reunionId).catch((err) => console.error('No se pudo guardar la transcripción en Drive:', err));
      pintarTranscripcion();
      pintarMinuta();
    });
  }

  async function pintarTranscripcion() {
    await pintarTranscripcionBloque();
    agregarSubida(container.querySelector('#reu-transcripcion'));
  }

  async function pintarTranscripcionBloque() {
    const caja = container.querySelector('#reu-transcripcion');
    if (!caja) return;
    const g = estadoGrabacion();
    if (g?.reunionId === reunionId) {
      caja.hidden = true;
      return;
    }
    caja.hidden = false;
    if (!partes.length && !reunion.transcripcion) {
      caja.innerHTML = '<h3>📝 Transcripción</h3><p class="qc-hint">Esta reunión no tiene grabación en Vizor. Si tienes la transcripción (por ejemplo, la que hace Teams), súbela aquí y con ella se arma la minuta.</p>';
      return;
    }

    if (reunion.transcripcion) {
      const t = reunion.transcripcion;
      const minutos = Math.max(1, Math.round((t.duracionSeg || (reunion.duracionMs || 0) / 1000) / 60));
      caja.innerHTML = `
        <h3>📝 Transcripción</h3>
        <p class="qc-hint">✅ Lista · ${t.segmentos.length} ${t.origen === 'archivo' ? 'intervenciones' : 'frases'} · ${minutos} min de reunión. ${t.origen === 'archivo' ? `Subida desde "${escapeHTML(t.archivo || 'archivo')}"${hablantesDe(t).length ? ` · hablan: ${escapeHTML(hablantesDe(t).join(' · '))}` : ''}` : 'Es automática: no distingue quién habla y puede equivocarse en nombres o términos técnicos.'}</p>
        <details class="reu-texto"><summary>Ver el texto</summary><pre>${escapeHTML(transcripcionComoTexto(t))}</pre></details>
        <div class="reu-modos">
          <button type="button" class="btn btn-primary" id="btn-minuta">🧾 ${reunion.minuta ? 'Ver la minuta' : 'Generar la minuta'}</button>
          <button type="button" class="btn btn-secondary" id="btn-txt">⬇️ Descargar el texto</button>
        </div>`;
      caja.querySelector('#btn-minuta').addEventListener('click', () => {
        if (!reunion.minuta) formMinutaAbierto = true;
        pintarMinuta();
        container.querySelector('#reu-minuta')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      caja.querySelector('#btn-txt').addEventListener('click', () => {
        const blob = new Blob([transcripcionComoTexto(t)], { type: 'text/plain' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `Transcripción ${reunion.fecha} ${reunion.titulo}.txt`.replace(/[\\/:*?"<>|]+/g, '-');
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      });
      return;
    }

    if (reunion.transcripcionEnCurso || progresoActual) {
      pintarProgreso(caja);
      if (!esperandoTranscripcion.has(reunionId) && reunion.transcripcionEnCurso) seguirTranscripcion(esperarTranscripcion(reunionId, alAvanzar));
      return;
    }

    caja.innerHTML = '<h3>📝 Transcripción</h3><p class="qc-hint">Buscando el Transcriptor de Vizor en este computador…</p>';
    const e = await estadoTranscriptor();
    if (!container.isConnected || reunion.transcripcion || reunion.transcripcionEnCurso || progresoActual) return;
    const minutos = Math.max(1, Math.round(((reunion.duracionMs || 0) * 0.5) / 60000));

    if (e.instalado && e.listo) {
      caja.innerHTML = `
        <h3>📝 Transcripción</h3>
        <p class="qc-hint">El Transcriptor de Vizor está activo en este computador. Transcribe aquí mismo, sin internet y sin costo (tomará unos ${minutos} min; puedes seguir usando el PC).</p>
        <button type="button" class="btn btn-primary" id="btn-transcribir">📝 Transcribir la reunión</button>`;
      caja.querySelector('#btn-transcribir').addEventListener('click', empezarTranscripcion);
      return;
    }
    if (e.instalado) {
      caja.innerHTML = `<h3>📝 Transcripción</h3><p class="qc-hint">El Transcriptor está preparando el modelo de voz. Espera un momento.</p>
        <button type="button" class="btn btn-secondary" id="btn-revisar">Revisar de nuevo</button>`;
      caja.querySelector('#btn-revisar').addEventListener('click', pintarTranscripcion);
      return;
    }
    if (e.motivo === 'telefono') {
      caja.innerHTML = '<h3>📝 Transcripción</h3><p class="qc-hint">La transcripción se hace en un computador con el Transcriptor de Vizor instalado. Abre esta reunión en tu PC: la grabación ya está guardada.</p>';
      return;
    }
    if (e.motivo === 'permiso') {
      caja.innerHTML = `<h3>📝 Transcripción</h3>
        <p class="modal-message">Falta un paso (solo la primera vez): darle permiso a Chrome para que Vizor se conecte con el <strong>Transcriptor de Vizor</strong> de este computador.</p>
        <p class="qc-hint">Con el Transcriptor ya instalado y activo, toca <strong>Conectar</strong>. Chrome mostrará arriba a la izquierda un aviso sobre <strong>"dispositivos de la red local"</strong>: toca <strong>Permitir</strong>. El audio no sale de tu PC.</p>
        <div class="reu-modos">
          <button type="button" class="btn btn-primary" id="btn-conectar">🔓 Conectar con el Transcriptor</button>
          <button type="button" class="btn btn-secondary" id="btn-activar">▶️ Activar el Transcriptor</button>
          <a class="btn btn-secondary" id="btn-descargar" href="${DESCARGA_TRANSCRIPTOR}" target="_blank" rel="noopener">⬇️ Descargar el Transcriptor de Vizor</a>
        </div>
        <p class="qc-hint" id="reu-activando" hidden></p>`;
      prepararDescarga(caja);
      const aviso = caja.querySelector('#reu-activando');
      caja.querySelector('#btn-conectar').addEventListener('click', async (ev) => {
        ev.currentTarget.disabled = true;
        aviso.hidden = false;
        aviso.textContent = 'Esperando el permiso… en el aviso de Chrome (arriba a la izquierda) toca "Permitir".';
        const r = await estadoTranscriptor({ esperarPermiso: true });
        if (!container.isConnected) return;
        if (r.instalado || r.motivo === 'bloqueado') return pintarTranscripcion();
        // Permiso dado pero el programa no responde: está apagado o no instalado.
        pintarTranscripcion();
      });
      caja.querySelector('#btn-activar').addEventListener('click', async () => {
        aviso.hidden = false;
        aviso.textContent = 'Abriendo el Transcriptor… si Chrome pregunta "¿Abrir Vizor Transcriptor?", toca Abrir; y si pregunta por "dispositivos de la red local", toca Permitir.';
        const r = await activarTranscriptor();
        if (!container.isConnected) return;
        if (r) pintarTranscripcion();
        else aviso.textContent = 'No respondió. Si todavía no lo instalas, descárgalo con el otro botón; si ya lo instalaste, vuelve a tocar Activar.';
      });
      return;
    }
    if (e.motivo === 'bloqueado') {
      caja.innerHTML = `<h3>📝 Transcripción</h3>
        <p class="modal-message">Chrome está bloqueando la conexión con el Transcriptor de este computador.</p>
        <p class="qc-hint">Toca el <strong>candado</strong> junto a la dirección (arriba a la izquierda) → busca <strong>"Dispositivos de la red local"</strong> (o "Acceso a la red local") → <strong>Permitir</strong>. Después vuelve a cargar la página.</p>
        <button type="button" class="btn btn-secondary" id="btn-revisar">Revisar de nuevo</button>`;
      caja.querySelector('#btn-revisar').addEventListener('click', pintarTranscripcion);
      return;
    }
    // No responde: o no está instalado, o está instalado pero apagado.
    const visto = transcriptorVistoAntes();
    caja.innerHTML = `
      <h3>📝 Transcripción</h3>
      ${visto
        ? '<p class="modal-message">El Transcriptor de Vizor está apagado. Actívalo para transcribir (se apaga solo cuando termina).</p>'
        : '<p class="modal-message">Para transcribir necesitas el <strong>Transcriptor de Vizor</strong> en este computador. Se instala una vez; después se activa con el botón de aquí y se apaga solo cuando termina.</p>'}
      <div class="reu-modos">
        <button type="button" class="btn ${visto ? 'btn-primary' : 'btn-secondary'}" id="btn-activar">▶️ Activar el Transcriptor</button>
        <a class="btn ${visto ? 'btn-secondary' : 'btn-primary'}" id="btn-descargar" href="${DESCARGA_TRANSCRIPTOR}" target="_blank" rel="noopener">⬇️ Descargar el Transcriptor de Vizor</a>
      </div>
      ${visto ? '' : '<p class="qc-hint">Al descargarlo, ábrelo e instálalo (si Windows avisa, toca "Más información" → "Ejecutar de todas formas"). Luego toca <strong>Activar</strong>.</p>'}
      <p class="qc-hint" id="reu-activando" hidden></p>`;
    prepararDescarga(caja);
    caja.querySelector('#btn-activar').addEventListener('click', async () => {
      const aviso = caja.querySelector('#reu-activando');
      aviso.hidden = false;
      aviso.textContent = 'Abriendo el Transcriptor… si Chrome pregunta "¿Abrir Vizor Transcriptor?", toca Abrir; y si pregunta por "dispositivos de la red local", toca Permitir.';
      const r = await activarTranscriptor((seg) => { aviso.textContent = `Abriendo el Transcriptor… (${seg} s) si Chrome pregunta "¿Abrir Vizor Transcriptor?", toca Abrir; y si pregunta por "dispositivos de la red local", toca Permitir.`; });
      if (!container.isConnected) return;
      if (r) pintarTranscripcion();
      else aviso.textContent = 'No respondió. Si todavía no lo instalas, descárgalo con el otro botón; si ya lo instalaste, vuelve a tocar Activar.';
    });
  }

  function pintarProgreso(caja) {
    if (!caja) return;
    const p = progresoActual || { fase: 'en_cola', progreso: 0 };
    const pct = Math.round((p.progreso || 0) * 100);
    const eta = p.etaSeg ? ` · quedan ~${Math.max(1, Math.round(p.etaSeg / 60))} min` : '';
    caja.innerHTML = `
      <h3>📝 Transcripción</h3>
      <p class="qc-hint">${escapeHTML(FASES[p.fase] || p.fase)}… ${pct}%${eta}</p>
      <div class="reu-barra reu-barra-grande"><span style="width:${pct}%"></span></div>
      <p class="qc-hint">Puedes seguir usando el PC o cambiar de pantalla; al volver, aquí verás el avance.</p>`;
  }

  function alAvanzar(p) {
    progresoActual = p;
    if (container.isConnected) pintarProgreso(container.querySelector('#reu-transcripcion'));
  }

  function seguirTranscripcion(promesa) {
    esperandoTranscripcion.add(reunionId);
    promesa
      .then(async () => {
        await recargar();
        progresoActual = null;
        subirTranscripcion(reunionId).catch((err) => console.error('No se pudo guardar la transcripción en Drive:', err));
        if (container.isConnected) {
          toast('📝 Transcripción lista.');
          paint();
        }
      })
      .catch(async (err) => {
        console.error(err);
        await recargar();
        progresoActual = null;
        if (container.isConnected) {
          toast(err.message || 'No se pudo transcribir.');
          paint();
        }
      })
      .finally(() => esperandoTranscripcion.delete(reunionId));
  }

  async function empezarTranscripcion() {
    progresoActual = { fase: 'preparando', progreso: 0 };
    pintarProgreso(container.querySelector('#reu-transcripcion'));
    if (partes.some((p) => !p.blob)) {
      try {
        await bajarPartesFaltantes(reunionId, (h, t) => {
          const caja = container.querySelector('#reu-transcripcion');
          if (caja) caja.innerHTML = `<h3>📝 Transcripción</h3><p class="qc-hint">⬇️ Bajando la grabación desde Drive… ${h} de ${t} partes</p><div class="reu-barra reu-barra-grande"><span style="width:${t ? Math.round((h / t) * 100) : 0}%"></span></div>`;
        });
        await recargar();
      } catch (err) {
        console.error(err);
        progresoActual = null;
        toast('No se pudo bajar la grabación de Drive. Revisa la conexión.');
        pintarTranscripcion();
        return;
      }
    }
    seguirTranscripcion(transcribirReunion(reunion, obra.name, alAvanzar));
  }


  function prepararReproductor() {
    const audio = container.querySelector('#reu-audio');
    if (!audio || !partes.length || partes.some((p) => !p.blob)) return;
    reproductorUrls = partes.map((p) => URL.createObjectURL(p.blob));
    let i = 0;
    const rotulo = container.querySelector('#reu-parte-actual');
    const cargar = (k) => {
      i = k;
      audio.src = reproductorUrls[i];
      if (rotulo) rotulo.textContent = partes.length > 1 ? `Parte ${i + 1} de ${partes.length} (sigue sola a la siguiente)` : '';
    };
    cargar(0);
    audio.addEventListener('ended', () => {
      if (i + 1 < reproductorUrls.length) {
        cargar(i + 1);
        audio.play().catch(() => {});
      }
    });
  }

  // Modo mesa (teléfono): pantalla negra a pantalla completa con el tiempo y el
  // botón de silenciar. Gasta poca batería y evita toques sin querer; la pantalla
  // sigue "encendida" para que el teléfono no pause la grabación.
  function abrirModoMesa() {
    const capa = document.createElement('div');
    capa.className = 'reu-mesa';
    capa.innerHTML = `
      <p class="reu-mesa-rec">● Grabando <span id="mesa-t"></span></p>
      <p class="reu-mesa-nivel"><span id="mesa-nv"></span></p>
      <p class="reu-mesa-aviso" id="mesa-aviso" hidden>⚠️ Micrófono cortado por el teléfono</p>
      <button type="button" id="mesa-mute"></button>
      <button type="button" id="mesa-salir">Salir del modo mesa</button>`;
    document.body.appendChild(capa);
    capa.requestFullscreen?.().catch(() => {});
    mantenerPantallaEncendida(true);
    const pintar = () => {
      const g = estadoGrabacion();
      if (!g) return cerrar();
      capa.querySelector('#mesa-t').textContent = formatoDuracion(g.transcurridoMs);
      capa.querySelector('#mesa-nv').style.width = `${Math.round(nivelesGrabacion().mic * 100)}%`;
      capa.querySelector('#mesa-aviso').hidden = !g.micCortado;
      const b = capa.querySelector('#mesa-mute');
      b.textContent = g.micSilenciado ? '🔇 Silenciado · tocar para activar' : '🎤 Silenciar micrófono';
      b.classList.toggle('reu-mesa-silenciado', !!g.micSilenciado);
    };
    const intervalo = setInterval(pintar, 500);
    function cerrar() {
      clearInterval(intervalo);
      mantenerPantallaEncendida(false);
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      capa.remove();
    }
    capa.querySelector('#mesa-mute').addEventListener('click', () => {
      const g = estadoGrabacion();
      if (g) silenciarMicrofono(!g.micSilenciado);
      pintar();
    });
    capa.querySelector('#mesa-salir').addEventListener('click', cerrar);
    pintar();
  }

  function animarNiveles() {
    const paso = () => {
      if (!container.isConnected || !estadoGrabacion()) return;
      const g = estadoGrabacion();
      const n = nivelesGrabacion();
      const tiempo = container.querySelector('#reu-tiempo');
      if (tiempo) tiempo.textContent = formatoDuracion(g.transcurridoMs);
      const mic = container.querySelector('#nivel-mic');
      const sis = container.querySelector('#nivel-sis');
      if (mic) mic.style.width = `${Math.round(n.mic * 100)}%`;
      const cortado = container.querySelector('#reu-mic-cortado');
      if (cortado) cortado.hidden = !g.micCortado;
      const mute = container.querySelector('#btn-mute');
      if (mute && mute.dataset.silenciado !== String(g.micSilenciado)) {
        mute.dataset.silenciado = String(g.micSilenciado);
        mute.className = `btn ${g.micSilenciado ? 'reu-mute-on' : 'btn-secondary'} reu-mute`;
        mute.textContent = g.micSilenciado ? '🔇 Tu micrófono está silenciado · tocar para activar' : '🎤 Silenciar mi micrófono en la grabación';
      }
      if (sis) sis.style.width = `${Math.round(n.sistema * 100)}%`;
      requestAnimationFrame(paso);
    };
    requestAnimationFrame(paso);
  }

  async function empezar(modo) {
    if (!container.querySelector('#chk-consent')?.checked) {
      toast('Primero marca que todos estuvieron de acuerdo con grabar.');
      return;
    }
    await updateReunion(reunionId, { consentimiento: { confirmadoPor: email, fechaHora: new Date().toISOString() } });
    await recargar();
    let r = await iniciarGrabacion(reunion, { modo });
    if (!r.ok && r.motivo === 'sin-audio-sistema') {
      const soloMic = await confirmDialog(`${r.mensaje}\n\n¿Grabar igual, pero solo con tu micrófono? (Si prefieres reintentar, toca Cancelar y vuelve a tocar Grabar.)`, 'Solo micrófono');
      if (soloMic) r = await iniciarGrabacion(reunion, { modo, soloMicrofono: true });
      else return;
    }
    if (!r.ok) {
      toast(r.mensaje);
      return;
    }
    await recargar();
    paint();
  }

  async function terminar() {
    if (!(await confirmDialog('¿Terminar la grabación de esta reunión?', 'Terminar'))) return;
    await detenerGrabacion();
    await recargar();
    toast('Grabación terminada. Subiendo a Drive…');
    paint();
    const r = await subirPendientesEnFondo(reunionId);
    await recargar();
    if (container.isConnected) {
      paint();
      if (r?.motivo) toast('La grabación quedó guardada en este aparato y se sube a Drive cuando haya conexión y sesión de Google.');
    }
  }

  // Si cambia el estado de la grabación (se guarda una parte, se deja de compartir…), se repinta.
  const quitar = onGrabacion(async () => {
    if (!container.isConnected) return quitar();
    const g = estadoGrabacion();
    // El aviso de micrófono cortado se muestra al tiro (sin esperar la animación).
    const cortado = container.querySelector('#reu-mic-cortado');
    if (cortado) cortado.hidden = !g?.micCortado;
    await recargar();
    if (!container.isConnected) return quitar();
    // Mientras graba, solo se repinta si cambió algo importante (no en cada parte, para no cortar la animación).
    if (!(g?.reunionId === reunionId) || !pintadoGrabando || g.avisos.length) paint();
  });

  paint();
  // Al abrir: si la grabación viene de otro aparato, ver si llegaron partes nuevas.
  if (reunion.importadaDeDrive && !estadoGrabacion()) {
    traerPartesDeDrive(reunionId)
      .then(async (cambios) => { if (cambios) { await recargar(); if (container.isConnected && !progresoActual) paint(); } })
      .catch((err) => console.error('No se pudo revisar Drive:', err));
  }
  // Al abrir: sube lo que haya quedado pendiente de antes (sin bloquear).
  if (partes.some((p) => !p.driveFileId) && isSignedIn() && obra.reunionesDriveFolderId && !estadoGrabacion()) {
    subirPendientesEnFondo(reunionId).then(async () => { await recargar(); if (container.isConnected && !estadoGrabacion()) paint(); });
  }
}
