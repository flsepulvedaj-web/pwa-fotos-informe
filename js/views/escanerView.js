// Módulo Escáner (Banco): fotos de documentos con el teléfono → páginas
// recortadas, enderezadas y blanqueadas (como escaneadas) → PDF para
// descargar o compartir (WhatsApp, correo). Todo se procesa en el teléfono.
import { createEscaneo, getEscaneo, getAllEscaneos, updateEscaneo, deleteEscaneo } from '../db.js';
import { getSignedInEmail } from '../googleDrive.js';
import { modulesForEmail, getCachedPermissions } from '../permissions.js';
import { navigate } from '../router.js';
import { toast, escapeHTML, confirmDialog, promptDialog, uuid } from '../utils.js';
import { cargarImagen, detectarEsquinas, procesarPagina, FILTROS } from '../escanerProceso.js';

const FILTRO_KEY = 'escaner-filtro';

function fechaHora(ts) {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.toLocaleDateString('es-CL')} ${hh}.${mm}`;
}

async function conAcceso(container) {
  const email = await getSignedInEmail();
  if (modulesForEmail(email, getCachedPermissions()).includes('escaner')) return true;
  container.innerHTML = `
    <header class="app-header"><button class="icon-btn" id="btn-back">←</button><span class="header-title">Escáner</span></header>
    <main class="view-content"><div class="empty-state"><p>No tienes acceso al Escáner.</p><p>Pídele acceso a Pancho.</p></div></main>`;
  container.querySelector('#btn-back').addEventListener('click', () => navigate('/banco'));
  return false;
}

// ---- Lista de escaneos ----

export async function renderEscaneosView(container) {
  if (!(await conAcceso(container))) return;
  const escaneos = await getAllEscaneos();
  container.innerHTML = `
    <header class="app-header">
      <button class="icon-btn" id="btn-back" title="Volver a Banco">←</button>
      <span class="header-title">Escáner</span>
    </header>
    <main class="view-content">
      <section class="qc-card">
        <h3>Escanear documentos</h3>
        <p class="qc-hint">Saca una foto a cada hoja (sobre una mesa más oscura que el papel funciona mejor). Vizor la recorta, la endereza y la deja como escaneada; al final te arma un PDF.</p>
        <button type="button" class="btn btn-primary esc-boton-grande" id="btn-nuevo">📷 Nuevo escaneo</button>
      </section>
      ${escaneos.length ? `<section class="qc-project-list">${escaneos.map((e) => `
        <div class="it-fila">
          <button type="button" class="qc-project-card esc-tarjeta" data-id="${e.id}">
            ${e.paginas?.[0]?.blob ? `<img class="esc-mini" data-mini="${e.id}" alt="" />` : '<span class="esc-mini esc-mini-vacia">🖨️</span>'}
            <span>
              <span class="qc-project-name">${escapeHTML(e.nombre || 'Escaneo')}</span>
              <span class="qc-project-meta">${e.paginas?.length || 0} página(s) · ${fechaHora(e.updatedAt)}</span>
            </span>
          </button>
          <button type="button" class="obra-delete-btn" data-borrar="${e.id}" title="Eliminar">🗑️</button>
        </div>`).join('')}</section>` : '<div class="empty-state"><p>Todavía no hay escaneos.</p></div>'}
    </main>`;

  const urls = [];
  for (const e of escaneos) {
    const img = container.querySelector(`[data-mini="${e.id}"]`);
    if (img) { const u = URL.createObjectURL(e.paginas[0].blob); urls.push(u); img.src = u; }
  }
  container.querySelector('#btn-back').addEventListener('click', () => { urls.forEach(URL.revokeObjectURL); navigate('/banco'); });
  container.querySelector('#btn-nuevo').addEventListener('click', async () => {
    const e = await createEscaneo(`Escaneo ${fechaHora(Date.now())}`);
    navigate(`/banco/escaner/${e.id}?camara=1`);
  });
  container.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => navigate(`/banco/escaner/${b.dataset.id}`)));
  container.querySelectorAll('[data-borrar]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmDialog('¿Eliminar este escaneo? Se borran sus páginas de Vizor (los PDF que ya descargaste o mandaste no se tocan).'))) return;
    await deleteEscaneo(b.dataset.borrar);
    renderEscaneosView(container);
  }));
}

// ---- Un escaneo: páginas, agregar, editar, PDF ----

export async function renderEscaneoView(container, id) {
  if (!(await conAcceso(container))) return;
  let escaneo = await getEscaneo(id);
  if (!escaneo) { navigate('/banco/escaner'); return; }
  const abrirCamara = /[?&]camara=1/.test(location.hash);
  if (abrirCamara) history.replaceState(null, '', `#/banco/escaner/${id}`);
  let urls = [];
  let ocupado = false;

  const limpiarUrls = () => { urls.forEach(URL.revokeObjectURL); urls = []; };

  function pintar() {
    limpiarUrls();
    const n = escaneo.paginas.length;
    container.innerHTML = `
      <header class="app-header">
        <button class="icon-btn" id="btn-back" title="Volver">←</button>
        <span class="header-title">${escapeHTML(escaneo.nombre || 'Escaneo')}</span>
        <button class="icon-btn" id="btn-nombre" title="Cambiar nombre">✏️</button>
      </header>
      <main class="view-content">
        <section class="qc-card">
          <div class="esc-acciones">
            <button type="button" class="btn btn-primary" id="btn-camara">📷 Sacar foto</button>
            <button type="button" class="btn btn-secondary" id="btn-galeria">🖼️ Desde la galería</button>
          </div>
          <input type="file" id="in-camara" accept="image/*" capture="environment" hidden />
          <input type="file" id="in-galeria" accept="image/*" multiple hidden />
          <p class="qc-hint" id="esc-estado">${n ? `${n} página(s). Toca una página para ajustar el recorte o el filtro.` : 'Agrega la primera página.'}</p>
        </section>
        ${n ? `<section class="esc-paginas">${escaneo.paginas.map((p, i) => `
          <div class="esc-pagina">
            <button type="button" class="esc-pagina-img" data-editar="${i}"><img data-img="${i}" alt="Página ${i + 1}" /></button>
            <div class="esc-pagina-pie">
              <span>${i + 1}</span>
              <button type="button" class="icon-btn" data-subir="${i}" title="Mover antes"${i === 0 ? ' disabled' : ''}>◀</button>
              <button type="button" class="icon-btn" data-bajar="${i}" title="Mover después"${i === n - 1 ? ' disabled' : ''}>▶</button>
              <button type="button" class="icon-btn" data-quitar="${i}" title="Quitar página">🗑️</button>
            </div>
          </div>`).join('')}</section>
        <section class="qc-card esc-pdf">
          <button type="button" class="btn btn-primary" id="btn-compartir">📤 Compartir PDF</button>
          <button type="button" class="btn btn-secondary" id="btn-descargar">⬇️ Descargar PDF</button>
        </section>` : ''}
      </main>`;

    escaneo.paginas.forEach((p, i) => {
      const u = URL.createObjectURL(p.blob); urls.push(u);
      container.querySelector(`[data-img="${i}"]`).src = u;
    });

    container.querySelector('#btn-back').addEventListener('click', () => { limpiarUrls(); navigate('/banco/escaner'); });
    container.querySelector('#btn-nombre').addEventListener('click', async () => {
      const r = await promptDialog({ title: 'Nombre del escaneo', fields: [{ name: 'nombre', label: 'Nombre (también es el nombre del PDF)', value: escaneo.nombre || '' }] });
      if (!r) return;
      escaneo = await updateEscaneo(id, { nombre: String(r.nombre || '').trim() || escaneo.nombre });
      pintar();
    });
    const inCam = container.querySelector('#in-camara');
    const inGal = container.querySelector('#in-galeria');
    container.querySelector('#btn-camara').addEventListener('click', () => inCam.click());
    container.querySelector('#btn-galeria').addEventListener('click', () => inGal.click());
    inCam.addEventListener('change', () => { const f = [...inCam.files]; inCam.value = ''; agregar(f, true); });
    inGal.addEventListener('change', () => { const f = [...inGal.files]; inGal.value = ''; agregar(f, false); });

    container.querySelectorAll('[data-editar]').forEach((b) => b.addEventListener('click', () => editarExistente(Number(b.dataset.editar))));
    container.querySelectorAll('[data-subir]').forEach((b) => b.addEventListener('click', () => mover(Number(b.dataset.subir), -1)));
    container.querySelectorAll('[data-bajar]').forEach((b) => b.addEventListener('click', () => mover(Number(b.dataset.bajar), 1)));
    container.querySelectorAll('[data-quitar]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmDialog(`¿Quitar la página ${Number(b.dataset.quitar) + 1}?`, 'Quitar'))) return;
      const paginas = escaneo.paginas.filter((_, i) => i !== Number(b.dataset.quitar));
      escaneo = await updateEscaneo(id, { paginas });
      pintar();
    }));
    container.querySelector('#btn-compartir')?.addEventListener('click', () => entregarPdf(true));
    container.querySelector('#btn-descargar')?.addEventListener('click', () => entregarPdf(false));
  }

  const estado = (t) => { const el = container.querySelector('#esc-estado'); if (el) el.textContent = t; };

  async function mover(i, d) {
    const paginas = [...escaneo.paginas];
    const j = i + d;
    if (j < 0 || j >= paginas.length) return;
    [paginas[i], paginas[j]] = [paginas[j], paginas[i]];
    escaneo = await updateEscaneo(id, { paginas });
    pintar();
  }

  /** Agrega fotos: cada una pasa por el editor de recorte. Desde la cámara, al terminar ofrece la siguiente. */
  async function agregar(archivos, desdeCamara) {
    if (ocupado || !archivos.length) return;
    ocupado = true;
    try {
      for (let k = 0; k < archivos.length; k += 1) {
        estado(`Preparando la foto ${archivos.length > 1 ? `${k + 1} de ${archivos.length}` : ''}…`);
        const original = archivos[k];
        const r = await editor({ original, esquinas: null, filtro: localStorage.getItem(FILTRO_KEY) || 'escaner', giro: 0, siguiente: desdeCamara });
        if (!r) continue;
        escaneo = await updateEscaneo(id, { paginas: [...escaneo.paginas, { id: uuid(), original, ...r.pagina }] });
        if (r.otra) { pintar(); ocupado = false; container.querySelector('#in-camara').click(); return; }
      }
    } catch (err) {
      console.error(err);
      toast('No se pudo procesar la foto.');
    } finally {
      ocupado = false;
    }
    pintar();
  }

  async function editarExistente(i) {
    if (ocupado) return;
    ocupado = true;
    try {
      const p = escaneo.paginas[i];
      const r = await editor({ original: p.original, esquinas: p.esquinas, filtro: p.filtro, giro: p.giro || 0, siguiente: false });
      if (r) {
        const paginas = [...escaneo.paginas];
        paginas[i] = { ...p, ...r.pagina };
        escaneo = await updateEscaneo(id, { paginas });
      }
    } catch (err) {
      console.error(err);
      toast('No se pudo procesar la página.');
    } finally {
      ocupado = false;
    }
    pintar();
  }

  /**
   * Editor a pantalla completa: 4 esquinas que se arrastran, filtro y giro.
   * Resuelve { pagina, otra } o null si se cancela.
   */
  async function editor({ original, esquinas, filtro, giro, siguiente }) {
    const base = await cargarImagen(original, 1400);
    let esq = esquinas ? esquinas.map((p) => [...p]) : detectarEsquinas(base);
    const urlBase = await new Promise((r) => base.toBlob((b) => r(URL.createObjectURL(b)), 'image/jpeg', 0.85));

    return new Promise((resolve) => {
      const capa = document.createElement('div');
      capa.className = 'esc-editor';
      capa.innerHTML = `
        <div class="esc-editor-barra">
          <button type="button" class="btn btn-secondary" data-acc="cancelar">Cancelar</button>
          <span>Ajusta las esquinas</span>
          <button type="button" class="btn btn-secondary" data-acc="todo" title="Usar la foto completa">⛶</button>
        </div>
        <div class="esc-editor-zona">
          <div class="esc-editor-lienzo">
            <img alt="" draggable="false" />
            <svg preserveAspectRatio="none" viewBox="0 0 1 1"><polygon points="" /></svg>
            ${[0, 1, 2, 3].map((i) => `<span class="esc-esquina" data-i="${i}"></span>`).join('')}
          </div>
        </div>
        <div class="esc-editor-opciones">
          <div class="esc-filtros">${FILTROS.map((f) => `<button type="button" class="esc-filtro${f.id === filtro ? ' activo' : ''}" data-filtro="${f.id}">${f.nombre}</button>`).join('')}</div>
          <div class="esc-editor-botones">
            <button type="button" class="btn btn-secondary" data-acc="girar" title="Girar">↻ Girar${giro ? ` (${giro * 90}°)` : ''}</button>
            ${siguiente ? '<button type="button" class="btn btn-secondary" data-acc="otra">✔ y otra foto</button>' : ''}
            <button type="button" class="btn btn-primary" data-acc="listo">✔ Listo</button>
          </div>
          <p class="esc-editor-estado" hidden></p>
        </div>`;
      document.body.appendChild(capa);
      const lienzo = capa.querySelector('.esc-editor-lienzo');
      const img = capa.querySelector('img');
      const poligono = capa.querySelector('polygon');
      const puntos = [...capa.querySelectorAll('.esc-esquina')];

      // El lienzo toma la proporción de la foto y cabe en la pantalla.
      const ajustarTamano = () => {
        const zona = capa.querySelector('.esc-editor-zona');
        const maxW = zona.clientWidth - 24; const maxH = zona.clientHeight - 24;
        const k = Math.min(maxW / base.width, maxH / base.height);
        lienzo.style.width = `${Math.floor(base.width * k)}px`;
        lienzo.style.height = `${Math.floor(base.height * k)}px`;
      };
      const dibujar = () => {
        puntos.forEach((el, i) => { el.style.left = `${esq[i][0] * 100}%`; el.style.top = `${esq[i][1] * 100}%`; });
        poligono.setAttribute('points', esq.map(([x, y]) => `${x},${y}`).join(' '));
      };
      img.src = urlBase;
      requestAnimationFrame(() => { ajustarTamano(); dibujar(); });
      window.addEventListener('resize', ajustarTamano);

      puntos.forEach((el) => {
        el.addEventListener('pointerdown', (ev) => {
          ev.preventDefault();
          el.setPointerCapture(ev.pointerId);
          el.classList.add('moviendo');
          const i = Number(el.dataset.i);
          const mover = (e) => {
            const r = lienzo.getBoundingClientRect();
            esq[i] = [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))];
            dibujar();
          };
          const soltar = () => {
            el.classList.remove('moviendo');
            el.removeEventListener('pointermove', mover);
            el.removeEventListener('pointerup', soltar);
            el.removeEventListener('pointercancel', soltar);
          };
          el.addEventListener('pointermove', mover);
          el.addEventListener('pointerup', soltar);
          el.addEventListener('pointercancel', soltar);
        });
      });

      capa.querySelectorAll('[data-filtro]').forEach((b) => b.addEventListener('click', () => {
        filtro = b.dataset.filtro;
        capa.querySelectorAll('[data-filtro]').forEach((o) => o.classList.toggle('activo', o === b));
      }));

      const cerrar = (valor) => {
        window.removeEventListener('resize', ajustarTamano);
        URL.revokeObjectURL(urlBase);
        capa.remove();
        resolve(valor);
      };

      capa.addEventListener('click', async (ev) => {
        const acc = ev.target.closest('[data-acc]')?.dataset.acc;
        if (!acc) return;
        if (acc === 'cancelar') { cerrar(null); return; }
        if (acc === 'todo') { esq = [[0, 0], [1, 0], [1, 1], [0, 1]]; dibujar(); return; }
        if (acc === 'girar') {
          giro = (giro + 1) % 4;
          ev.target.closest('[data-acc]').textContent = `↻ Girar${giro ? ` (${giro * 90}°)` : ''}`;
          return;
        }
        // listo / otra: procesar con la foto en resolución completa.
        const est = capa.querySelector('.esc-editor-estado');
        est.hidden = false; est.textContent = 'Escaneando…';
        capa.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        await new Promise((r) => setTimeout(r, 30));
        try {
          localStorage.setItem(FILTRO_KEY, filtro);
          const r = await procesarPagina(original, { esquinas: esq, filtro, giro });
          cerrar({ pagina: { blob: r.blob, ancho: r.ancho, alto: r.alto, esquinas: esq, filtro, giro }, otra: acc === 'otra' });
        } catch (err) {
          console.error(err);
          est.textContent = 'No se pudo procesar. Prueba de nuevo.';
          capa.querySelectorAll('button').forEach((b) => { b.disabled = false; });
        }
      });
    });
  }

  /** Arma el PDF (una página por hoja, tamaño carta/A4 según la proporción) y lo comparte o descarga. */
  async function armarPdf() {
    const { jsPDF } = window.jspdf;
    let doc = null;
    for (const p of escaneo.paginas) {
      const horizontal = p.ancho > p.alto;
      // Ancho de página fijo (A4: 210 mm) y alto según la proporción de la hoja escaneada.
      const anchoMm = horizontal ? 297 : 210;
      const altoMm = Math.round((anchoMm * p.alto) / p.ancho);
      const formato = [anchoMm, altoMm];
      if (!doc) doc = new jsPDF({ unit: 'mm', format: formato, orientation: horizontal ? 'landscape' : 'portrait', compress: true });
      else doc.addPage(formato, horizontal ? 'landscape' : 'portrait');
      const datos = new Uint8Array(await p.blob.arrayBuffer());
      doc.addImage(datos, 'JPEG', 0, 0, anchoMm, altoMm, undefined, 'FAST');
    }
    return doc.output('blob');
  }

  async function entregarPdf(compartir) {
    if (ocupado || !escaneo.paginas.length) return;
    ocupado = true;
    estado('Armando el PDF…');
    try {
      const blob = await armarPdf();
      const nombre = `${(escaneo.nombre || 'Escaneo').replace(/[\\/:*?"<>|]+/g, '-').replace(/[.\s]+$/, '').trim()}.pdf`;
      const archivo = new File([blob], nombre, { type: 'application/pdf' });
      if (compartir && navigator.canShare?.({ files: [archivo] })) {
        try {
          await navigator.share({ files: [archivo], title: escaneo.nombre });
        } catch (err) {
          if (err?.name !== 'AbortError') throw err;
        }
      } else {
        if (compartir) toast('Este navegador no permite compartir: se descarga el PDF.');
        const u = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = u; a.download = nombre;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(u), 10000);
      }
      estado(`${escaneo.paginas.length} página(s). PDF listo (${(blob.size / 1024 / 1024).toFixed(1).replace('.', ',')} MB).`);
    } catch (err) {
      console.error(err);
      toast('No se pudo armar el PDF.');
      estado('No se pudo armar el PDF.');
    } finally {
      ocupado = false;
    }
  }

  pintar();
  if (abrirCamara) container.querySelector('#in-camara')?.click();
}
