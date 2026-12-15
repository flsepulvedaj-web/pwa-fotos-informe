// Módulo Informes técnicos (Banco).
// Etapa 1: subir la carpeta de antecedentes que manda la inmobiliaria,
// reconocer cada documento, mostrar qué falta para el IT de ITAU y armar el
// mensaje para pedírselo.
// Etapa 2: Vizor lee los documentos (IA) y llena el Excel del IT a partir de
// un IT terminado que se sube como modelo (formato y estilo de los textos).
// Etapa 3: al descargar, se llenan también las hojas de apoyo (venta,
// presupuesto, gastos generales, curva, resumen económico) desde los Excel
// del cliente y las imágenes (render, ubicación, tipologías y plantas).
import {
  createInformeTecnico,
  getInformeTecnico,
  getAllInformesTecnicos,
  updateInformeTecnico,
  deleteInformeTecnico,
  addInformeTecnicoArchivos,
  getInformeTecnicoArchivos,
  updateInformeTecnicoArchivo,
  deleteInformeTecnicoArchivo,
} from '../db.js';
import { getSignedInEmail } from '../googleDrive.js';
import { modulesForEmail, getCachedPermissions } from '../permissions.js';
import { navigate } from '../router.js';
import { toast, escapeHTML, confirmDialog, promptDialog } from '../utils.js';
import {
  DOC_TIPOS,
  TIPO_OTRO,
  tipoPorId,
  adivinarTipo,
  esArchivoBasura,
  avisoFormato,
  revisarAntecedentes,
  mensajeFaltantes,
  datosDesdeCarpeta,
} from '../informeTecnicoDocs.js';
import { leerModeloIT, armarExcelIT, imagenPendienteNavegador, TEXTOS_IT } from '../informeTecnicoExcel.js';
import { prepararDocumentos, pedirInformeIA, MODELOS_IT, costoLectura } from '../informeTecnicoIA.js';
import { preparadorImagenes } from '../informeTecnicoImagenes.js';
import { crearAdelanto } from './informeAdelantoView.js';
import { fetchUFHoy } from '../tasacionUF.js';

const tamano = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fechaCorta = (t) => new Date(t).toLocaleDateString('es-CL');

// ---- IT modelo (se guarda solo en este equipo, junto a los archivos de los informes) ----

const MODELO_ID = '__modelo_it__';

async function obtenerModelo() {
  return (await getInformeTecnicoArchivos(MODELO_ID))[0] || null;
}

async function guardarModelo(file) {
  const info = await leerModeloIT(await file.arrayBuffer());
  if (info.ejemplos.length < 5) throw new Error('Ese IT casi no tiene textos. Sube un IT terminado como modelo.');
  for (const viejo of await getInformeTecnicoArchivos(MODELO_ID)) await deleteInformeTecnicoArchivo(viejo.id);
  await addInformeTecnicoArchivos(MODELO_ID, [{
    nombre: file.name, ruta: file.name, size: file.size, mime: file.type, blob: file, tipo: 'modelo',
    modeloNumero: info.numero, modeloProyecto: info.proyecto,
  }]);
  return info;
}

/** Botón + input para subir el IT modelo. alListo se llama después de guardarlo. */
function activarSubidaModelo(container, alListo) {
  const input = container.querySelector('#input-modelo');
  container.querySelector('#btn-modelo')?.addEventListener('click', () => input.click());
  input?.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const info = await guardarModelo(file);
      toast(`Modelo guardado: ${[info.numero, info.proyecto].filter(Boolean).join(' · ') || file.name}`);
      alListo();
    } catch (err) {
      console.error(err);
      toast(err.message || 'No se pudo leer ese Excel.');
    }
  });
}

function htmlModelo(modelo) {
  return `
    <p class="qc-hint">Vizor usa un IT terminado como modelo: copia su formato y escribe los textos con el mismo estilo. El modelo queda guardado solo en este equipo.</p>
    ${modelo ? `<p class="it-modelo-actual">📄 <strong>${escapeHTML([modelo.modeloNumero, modelo.modeloProyecto].filter(Boolean).join(' · ') || modelo.nombre)}</strong> <span class="it-archivo-meta">subido el ${fechaCorta(modelo.addedAt)}</span></p>` : ''}
    <input type="file" id="input-modelo" accept=".xlsx,.xlsm" hidden />
    <button type="button" class="btn ${modelo ? 'btn-secondary' : 'btn-primary'}" id="btn-modelo">${modelo ? 'Cambiar modelo' : '📄 Subir IT modelo (Excel)'}</button>`;
}

async function conAcceso(container, volverA) {
  const email = await getSignedInEmail();
  if (modulesForEmail(email, getCachedPermissions()).includes('informes-tecnicos')) return true;
  container.innerHTML = `
    <header class="app-header"><button class="icon-btn" id="btn-back">←</button><span class="header-title">Informes técnicos</span></header>
    <main class="view-content"><div class="empty-state"><p>No tienes acceso a Informes técnicos.</p><p>Pídele acceso a Pancho.</p></div></main>`;
  container.querySelector('#btn-back').addEventListener('click', () => navigate(volverA));
  return false;
}

// ---- Lectura de carpetas (botón o arrastrando) ----

/** Archivos elegidos con <input webkitdirectory>: { carpeta, archivos: [{ file, ruta }] }. */
function desdeInput(fileList) {
  const files = [...fileList];
  const primera = files[0]?.webkitRelativePath?.split('/')[0] || '';
  return {
    carpeta: primera,
    archivos: files.map((file) => {
      const partes = (file.webkitRelativePath || file.name).split('/');
      return { file, ruta: (primera && partes[0] === primera ? partes.slice(1) : partes).join('/') };
    }),
  };
}

/** Lo que se arrastró a la zona: una carpeta (se recorre entera) o archivos sueltos. */
async function desdeArrastre(dataTransfer) {
  const entradas = [...dataTransfer.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  const archivos = [];
  const leerArchivo = (entry) => new Promise((res, rej) => entry.file(res, rej));
  const leerCarpeta = (entry) =>
    new Promise((res, rej) => {
      const lector = entry.createReader();
      const todas = [];
      const tanda = () => lector.readEntries((lote) => { if (!lote.length) res(todas); else { todas.push(...lote); tanda(); } }, rej);
      tanda();
    });
  async function recorrer(entry, prefijo) {
    if (entry.isFile) archivos.push({ file: await leerArchivo(entry), ruta: prefijo + entry.name });
    else for (const hijo of await leerCarpeta(entry)) await recorrer(hijo, `${prefijo}${entry.name}/`);
  }
  // Si se arrastró UNA carpeta, su nombre es el del proyecto y no va en las rutas.
  if (entradas.length === 1 && entradas[0].isDirectory) {
    for (const hijo of await leerCarpeta(entradas[0])) await recorrer(hijo, '');
    return { carpeta: entradas[0].name, archivos };
  }
  for (const e of entradas) await recorrer(e, '');
  return { carpeta: '', archivos };
}

function prepararArchivos(lista) {
  return lista
    .filter(({ file }) => !esArchivoBasura(file.name))
    .map(({ file, ruta }) => ({
      nombre: file.name,
      ruta,
      size: file.size,
      mime: file.type,
      blob: file,
      tipo: adivinarTipo(file.name, ruta),
      tipoManual: false,
    }));
}

function activarZona(zona, alSoltar) {
  zona.addEventListener('dragover', (e) => { e.preventDefault(); zona.classList.add('it-zona-activa'); });
  zona.addEventListener('dragleave', () => zona.classList.remove('it-zona-activa'));
  zona.addEventListener('drop', async (e) => {
    e.preventDefault();
    zona.classList.remove('it-zona-activa');
    try {
      await alSoltar(await desdeArrastre(e.dataTransfer));
    } catch (err) {
      console.error(err);
      toast('No se pudieron leer los archivos arrastrados.');
    }
  });
}

// ---- Lista de informes ----

export async function renderInformesTecnicosView(container) {
  if (!(await conAcceso(container, '/banco'))) return;
  const informes = await getAllInformesTecnicos();
  const modelo = await obtenerModelo();

  container.innerHTML = `
    <header class="app-header">
      <button class="icon-btn" id="btn-back" title="Volver a Banco">←</button>
      <span class="header-title">Informes técnicos</span>
    </header>
    <main class="view-content">
      <section class="qc-card">
        <h3>Nuevo informe</h3>
        <p class="qc-hint">Sube la carpeta con los antecedentes que mandó la inmobiliaria (permiso, presupuesto, lista de precios, planos…). Vizor revisa qué documentos hay y qué falta para el IT.</p>
        <div class="it-zona" id="zona">
          <p>Arrastra aquí la carpeta del proyecto</p>
          <input type="file" id="input-carpeta" webkitdirectory multiple hidden />
          <button type="button" class="btn btn-primary" id="btn-carpeta">📁 Elegir carpeta</button>
        </div>
      </section>
      <section class="qc-card">
        <h3>IT modelo</h3>
        ${htmlModelo(modelo)}
      </section>
      ${informes.length ? `<section class="qc-project-list">${informes.map((i) => `
        <div class="it-fila">
          <button type="button" class="qc-project-card" data-id="${i.id}">
            <span class="qc-project-name">${escapeHTML([i.numero, i.nombre].filter(Boolean).join(' · ') || 'Sin nombre')}</span>
            <span class="qc-project-meta">Creado el ${fechaCorta(i.createdAt)}</span>
          </button>
          <button type="button" class="obra-delete-btn" data-borrar="${i.id}" title="Eliminar">🗑️</button>
        </div>`).join('')}</section>` : '<div class="empty-state"><p>Todavía no hay informes técnicos.</p></div>'}
    </main>`;

  container.querySelector('#btn-back').addEventListener('click', () => navigate('/banco'));
  container.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => navigate(`/banco/informes-tecnicos/${b.dataset.id}`)));
  container.querySelectorAll('[data-borrar]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!(await confirmDialog('¿Eliminar este informe y los archivos que se subieron a Vizor? Tu carpeta original no se toca.'))) return;
      await deleteInformeTecnico(b.dataset.borrar);
      renderInformesTecnicosView(container);
    })
  );

  async function crear({ carpeta, archivos }) {
    const lista = prepararArchivos(archivos);
    if (!lista.length) {
      toast('La carpeta no trae archivos.');
      return;
    }
    toast(`Guardando ${lista.length} archivos…`);
    const informe = await createInformeTecnico({ ...datosDesdeCarpeta(carpeta), carpeta });
    await addInformeTecnicoArchivos(informe.id, lista);
    navigate(`/banco/informes-tecnicos/${informe.id}`);
  }

  const input = container.querySelector('#input-carpeta');
  container.querySelector('#btn-carpeta').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const elegido = desdeInput(input.files);
    input.value = '';
    crear(elegido);
  });
  activarZona(container.querySelector('#zona'), crear);
  activarSubidaModelo(container, () => renderInformesTecnicosView(container));
}

// ---- Un informe ----

export async function renderInformeTecnicoView(container, id) {
  if (!(await conAcceso(container, '/banco'))) return;
  let informe = await getInformeTecnico(id);
  if (!informe) return navigate('/banco/informes-tecnicos');
  let archivos = await getInformeTecnicoArchivos(id);
  let modelo = await obtenerModelo();
  let trabajando = false;
  let progreso = '';
  let errorLectura = '';
  let tipoLectura = localStorage.getItem('it-tipo-lectura') || 'economico';

  const adelanto = crearAdelanto({
    id, container, enPantalla: () => enPantalla(), pintar: () => pintar(),
    informe: () => informe, guardado: (x) => { informe = x; }, archivos: () => archivos,
    faltantes: () => revisarAntecedentes(archivos).faltanObligatorios.filter((i) => i.id !== 'solicitud').map((i) => i.pedir),
  });

  const opcionesTipo = (actual) =>
    [...DOC_TIPOS, TIPO_OTRO].map((t) => `<option value="${t.id}"${t.id === actual ? ' selected' : ''}>${escapeHTML(t.nombre)}</option>`).join('');

  function pintar() {
    const revision = revisarAntecedentes(archivos);
    const obligatorios = revision.items.filter((i) => i.obligatorio);
    const okObligatorios = obligatorios.filter((i) => i.estado === 'ok').length;
    const ia = informe.ia || null;
    const extras = (ia?.resultado?.faltantes || []).map((x) => (x.para_que ? `${x.que} (${x.para_que})` : x.que)).filter(Boolean);
    const mensaje = mensajeFaltantes(informe, revision, extras);
    const estadoGeneral = revision.faltanObligatorios.length
      ? `<p class="it-estado it-estado-parcial">Con lo que hay se puede armar un <strong>informe preliminar</strong>. Faltan ${revision.faltanObligatorios.length} antecedente(s) obligatorio(s).</p>`
      : '<p class="it-estado it-estado-ok">Están todos los antecedentes obligatorios: se puede armar el <strong>informe completo</strong>.</p>';
    const icono = { ok: '✅', falta: '❌', ilegible: '⚠️' };

    container.innerHTML = `
      <header class="app-header">
        <button class="icon-btn" id="btn-back" title="Volver">←</button>
        <span class="header-title">${escapeHTML([informe.numero, informe.nombre].filter(Boolean).join(' · ') || 'Informe técnico')}</span>
        <button class="icon-btn" id="btn-editar" title="Editar N° y nombre">✏️</button>
      </header>
      <main class="view-content" data-informe="${id}">
        <section class="qc-card">
          <h3>Antecedentes: ${okObligatorios} de ${obligatorios.length} obligatorios</h3>
          ${estadoGeneral}
          <ul class="it-checklist">
            ${revision.items.map((i) => `
              <li class="it-check it-check-${i.estado}${i.obligatorio ? '' : ' it-check-opcional'}">
                <span class="it-check-icono">${i.estado === 'falta' && !i.obligatorio ? '➖' : icono[i.estado]}</span>
                <span class="it-check-texto">
                  <span><strong>${escapeHTML(i.nombre)}</strong>${i.obligatorio ? '' : ' <span class="it-tag">opcional</span>'}</span>
                  <span class="it-check-para">${escapeHTML(i.para)}</span>
                  ${i.docs.length ? `<span class="it-check-docs">${i.docs.map((d) => escapeHTML(d.nombre)).join(' · ')}</span>` : ''}
                  ${i.estado === 'ilegible' ? '<span class="it-check-aviso">Viene en un formato que Vizor no puede leer.</span>' : ''}
                </span>
              </li>`).join('')}
          </ul>
        </section>

        ${mensaje ? `
        <section class="qc-card">
          <h3>Pedir a la inmobiliaria</h3>
          <p class="qc-hint">Texto listo para copiar en el correo. Puedes editarlo antes.</p>
          <textarea class="it-mensaje" id="mensaje" rows="10">${escapeHTML(mensaje)}</textarea>
          <div class="qc-card-actions"><button type="button" class="btn btn-secondary" id="btn-copiar">📋 Copiar</button></div>
        </section>` : ''}

        <section class="qc-card">
          <div class="qc-card-header">
            <h3>Archivos (${archivos.length})</h3>
            <button type="button" class="btn btn-secondary" id="btn-agregar">➕ Agregar</button>
          </div>
          <p class="qc-hint">Vizor reconoce cada archivo por su nombre. Si se equivocó, cámbiale el tipo.</p>
          <input type="file" id="input-agregar" multiple hidden />
          <div class="it-zona it-zona-chica" id="zona"><p>Arrastra aquí archivos que lleguen después</p></div>
          <ul class="it-archivos">
            ${archivos.map((a) => {
              const aviso = avisoFormato(a.nombre);
              return `
              <li class="it-archivo">
                <button type="button" class="link-btn it-archivo-nombre" data-abrir="${a.id}" title="Abrir">${escapeHTML(a.ruta || a.nombre)}</button>
                <span class="it-archivo-meta">${tamano(a.size)}</span>
                <select class="it-tipo" data-tipo="${a.id}">${opcionesTipo(a.tipo)}</select>
                <button type="button" class="icon-btn" data-quitar="${a.id}" title="Quitar">🗑️</button>
                ${aviso ? `<span class="it-check-aviso">${escapeHTML(aviso)}</span>` : ''}
              </li>`;
            }).join('')}
          </ul>
        </section>

        ${adelanto.html()}

        <section class="qc-card">
          <h3>Armar el IT con Vizor</h3>
          ${!modelo ? htmlModelo(null) : `
            <p class="qc-hint">Vizor lee los documentos (PDF, Excel y Word) y llena el Excel del IT con los datos y los textos, con el estilo del modelo <strong>${escapeHTML([modelo.modeloNumero, modelo.modeloProyecto].filter(Boolean).join(' · ') || modelo.nombre)}</strong>. Tarda unos minutos. Todo queda como borrador para que lo revises.</p>
            ${ia ? `<p class="it-estado it-estado-ok">Documentos leídos el ${fechaCorta(ia.generadoEn)} (${ia.leidos?.length || 0} archivos)${ia.modelo ? ` con ${/haiku/.test(ia.modelo) ? 'lectura económica (Haiku)' : /opus/.test(ia.modelo) ? 'lectura completa (Opus)' : escapeHTML(ia.modelo)}` : ''}${costoLectura(ia.modelo, ia.uso) !== null ? `. Costo aproximado: US$ ${costoLectura(ia.modelo, ia.uso).toFixed(2).replace('.', ',')}` : ''}.</p>` : ''}
            <fieldset class="it-modelo">
              <legend>Tipo de lectura</legend>
              ${Object.entries(MODELOS_IT).map(([k, m]) => `<label><input type="radio" name="it-modelo" value="${k}"${k === tipoLectura ? ' checked' : ''}> ${m.nombre}: ${m.aprox}</label>`).join('')}
            </fieldset>
            <div class="qc-card-actions">
              <button type="button" class="btn ${ia ? 'btn-secondary' : 'btn-primary'}" id="btn-leer"${trabajando ? ' disabled' : ''}>🤖 ${ia ? 'Volver a leer los documentos' : 'Leer documentos y armar el IT'}</button>
              ${ia ? `<button type="button" class="btn btn-primary" id="btn-descargar"${trabajando ? ' disabled' : ''}>⬇️ Descargar IT (Excel)</button>` : ''}
            </div>
            <p class="it-progreso" id="it-progreso"${progreso ? '' : ' hidden'}>${escapeHTML(progreso)}</p>
            ${ia?.omitidos?.length ? `<p class="it-check-aviso">No se leyeron: ${ia.omitidos.map(escapeHTML).join(' · ')}</p>` : ''}`}
        </section>
        ${ia ? htmlRevision(ia, informe.excel) : ''}
      </main>`;

    container.querySelector('#btn-back').addEventListener('click', () => navigate('/banco/informes-tecnicos'));
    activarSubidaModelo(container, async () => { modelo = await obtenerModelo(); pintar(); });
    adelanto.activar();
    container.querySelector('#btn-leer')?.addEventListener('click', leerDocumentos);
    container.querySelectorAll('input[name="it-modelo"]').forEach((r) => r.addEventListener('change', () => {
      tipoLectura = r.value;
      localStorage.setItem('it-tipo-lectura', tipoLectura);
    }));
    container.querySelector('#btn-descargar')?.addEventListener('click', descargarExcel);
    container.querySelector('#btn-editar').addEventListener('click', async () => {
      const r = await promptDialog({
        title: 'Datos del informe',
        fields: [
          { name: 'numero', label: 'N° de informe', value: informe.numero || '' },
          { name: 'nombre', label: 'Nombre del proyecto', value: informe.nombre || '' },
        ],
      });
      if (!r) return;
      informe = await updateInformeTecnico(id, { numero: (r.numero || '').trim(), nombre: (r.nombre || '').trim() });
      pintar();
    });
    container.querySelector('#btn-copiar')?.addEventListener('click', async () => {
      const texto = container.querySelector('#mensaje').value;
      try {
        await navigator.clipboard.writeText(texto);
        toast('Copiado.');
      } catch {
        container.querySelector('#mensaje').select();
        toast('Selecciona y copia con Ctrl+C.');
      }
    });
    container.querySelectorAll('[data-tipo]').forEach((sel) =>
      sel.addEventListener('change', async () => {
        await updateInformeTecnicoArchivo(sel.dataset.tipo, { tipo: sel.value, tipoManual: true });
        archivos = await getInformeTecnicoArchivos(id);
        pintar();
      })
    );
    container.querySelectorAll('[data-quitar]').forEach((b) =>
      b.addEventListener('click', async () => {
        const a = archivos.find((x) => x.id === b.dataset.quitar);
        if (!(await confirmDialog(`¿Quitar "${a?.nombre}" de este informe? Tu archivo original no se toca.`, 'Quitar'))) return;
        await deleteInformeTecnicoArchivo(b.dataset.quitar);
        archivos = await getInformeTecnicoArchivos(id);
        pintar();
      })
    );
    container.querySelectorAll('[data-abrir]').forEach((b) =>
      b.addEventListener('click', () => {
        const a = archivos.find((x) => x.id === b.dataset.abrir);
        if (!a?.blob) return;
        const url = URL.createObjectURL(a.blob);
        const link = document.createElement('a');
        link.href = url;
        // PDF e imágenes se abren en otra pestaña; lo demás se descarga con su nombre.
        if (/pdf|image/.test(a.mime || '')) link.target = '_blank';
        else link.download = a.nombre;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      })
    );

    async function agregar({ archivos: nuevos }) {
      const lista = prepararArchivos(nuevos);
      if (!lista.length) return;
      await addInformeTecnicoArchivos(id, lista);
      informe = await updateInformeTecnico(id, {});
      archivos = await getInformeTecnicoArchivos(id);
      toast(`Se agregaron ${lista.length} archivo(s).`);
      pintar();
    }
    const input = container.querySelector('#input-agregar');
    container.querySelector('#btn-agregar').addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const elegidos = [...input.files].map((file) => ({ file, ruta: file.name }));
      input.value = '';
      agregar({ archivos: elegidos });
    });
    activarZona(container.querySelector('#zona'), agregar);
  }

  /** Sigue en pantalla este informe (la persona pudo irse a otra vista mientras la IA trabajaba). */
  const enPantalla = () => !!container.querySelector(`[data-informe="${id}"]`);
  function mostrarProgreso(msg) {
    progreso = msg;
    const el = container.querySelector('#it-progreso');
    if (el && enPantalla()) { el.hidden = false; el.textContent = msg; }
  }

  async function leerDocumentos() {
    if (trabajando) return;
    const leibles = archivos.filter((a) => a.tipo !== 'otro').length;
    const ok = await confirmDialog(`Vizor va a leer ${leibles} documento(s) con la IA y armar el IT. Lectura ${MODELOS_IT[tipoLectura].nombre.toLowerCase()}: tarda unos minutos y cuesta ${MODELOS_IT[tipoLectura].aprox}. Puedes seguir usando la app mientras tanto.`, 'Leer documentos');
    if (!ok) return;
    trabajando = true;
    errorLectura = '';
    progreso = 'Preparando los documentos…';
    pintar();
    try {
      const { ejemplos } = await leerModeloIT(await modelo.blob.arrayBuffer());
      const { documentos, omitidos } = await prepararDocumentos(archivos, mostrarProgreso);
      const revision = revisarAntecedentes(archivos);
      const r = await pedirInformeIA({
        informe, documentos, omitidos, ejemplos,
        faltanEnCarpeta: revision.faltanObligatorios.map((i) => i.nombre),
        tipo: tipoLectura,
      }, mostrarProgreso);
      informe = await updateInformeTecnico(id, {
        ia: { ...r, omitidos, leidos: documentos.map((d) => d.nombre), generadoEn: Date.now() },
      });
      toast('Listo: Vizor armó el IT. Revisa los datos y descarga el Excel.');
    } catch (err) {
      console.error(err);
      errorLectura = err.message || 'No se pudieron leer los documentos.';
      toast(errorLectura);
    } finally {
      trabajando = false;
      // Si falló, el mensaje queda en pantalla (no solo en el aviso que desaparece).
      progreso = errorLectura ? `⚠️ No se pudo leer: ${errorLectura}` : '';
      if (enPantalla()) pintar();
    }
  }

  async function descargarExcel() {
    if (trabajando || !informe.ia) return;
    trabajando = true;
    mostrarProgreso('Armando el Excel…');
    try {
      let uf = (await fetchUFHoy())?.valor ?? null;
      if (!uf) {
        // mindicador.cl no respondió: se pide a mano (va en la celda E5 del IT)
        const r = await promptDialog({
          title: 'Valor de la UF',
          fields: [{ name: 'uf', label: 'No se pudo obtener la UF de hoy. Escríbela (ej. 40.123,45) o déjala vacía.', value: '' }],
        });
        const txt = String(r?.uf || '').trim().replace(/\./g, '').replace(',', '.');
        uf = txt && Number.isFinite(Number(txt)) ? Number(txt) : null;
      }
      // Excel del cliente (para copiar sus tablas a las hojas de apoyo)
      const libros = {};
      for (const a of archivos) {
        if (!a.blob || !/\.(xlsx|xlsm|xls)$/i.test(a.nombre)) continue;
        mostrarProgreso(`Abriendo ${a.nombre}…`);
        try { libros[a.nombre] = window.XLSX.read(await a.blob.arrayBuffer(), { type: 'array', cellDates: true }); } catch (err) { console.error('Excel del cliente', a.nombre, err); }
      }
      const resultado = informe.ia.resultado;
      const { bytes, avisos } = await armarExcelIT(await modelo.blob.arrayBuffer(), resultado, {
        numero: informe.numero, fecha: new Date(), uf, libros, conAvisos: true,
        imagenPendiente: imagenPendienteNavegador,
        imagenPara: preparadorImagenes({ resultado, archivos, alAvanzar: mostrarProgreso }),
      });
      if (!resultado.tablas) avisos.unshift('Esta lectura se hizo antes de que Vizor llenara las hojas de costos y las imágenes: vuelve a leer los documentos para tenerlas.');
      if (!uf) avisos.unshift('No se pudo obtener la UF de hoy: escríbela en la celda E5 del IT y en W6 de PPTO.');
      informe = await updateInformeTecnico(id, { excel: { avisos, generadoEn: Date.now() } });
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${[informe.numero, informe.nombre].filter(Boolean).join(' ') || 'Informe técnico'}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      toast(avisos.length ? `IT descargado. Quedaron ${avisos.length} pendientes: míralos en "Revisar antes de enviar".` : 'IT descargado.');
    } catch (err) {
      console.error(err);
      toast(err.message || 'No se pudo armar el Excel.');
    } finally {
      trabajando = false;
      progreso = '';
      if (enPantalla()) pintar();
    }
  }

  pintar();
}

// ---- Revisión de lo que llenó la IA ----

const ETIQUETAS = {
  identificacion: ['Identificación', {
    cliente: 'Cliente', rut_cliente: 'RUT cliente', proyecto: 'Proyecto', direccion: 'Dirección', constructora: 'Constructora',
    rut_constructora: 'RUT constructora', comuna: 'Comuna', region: 'Región', ejecutivo: 'Ejecutivo', banca: 'Banca', rol: 'Rol', clasificacion: 'Clasificación',
  }],
  permiso: ['Permiso de edificación', { numero: 'N°', fecha: 'Fecha', acogido_a: 'Acogido a', superficie_aprobada_m2: 'Sup. aprobada (m²)' }],
  superficies: ['Superficies', {
    fuente: 'Fuente', terreno_bruto_m2: 'Terreno bruto (m²)', terreno_cedido_m2: 'Terreno cedido (m²)', construida_total_m2: 'Construida total (m²)',
    comun_sobre_cota_m2: 'Común sobre cota (m²)', bajo_cota_m2: 'Bajo cota (m²)', unidades: 'Unidades', estacionamientos: 'Estacionamientos',
    bodegas: 'Bodegas', otros: 'Otros', pisos: 'Pisos', sistema_estructural_principal: 'Sistema estructural', sistema_estructural_secundario: 'Sistema secundario',
  }],
};

function htmlRevision(ia, excel) {
  const r = ia.resultado || {};
  const tablas = Object.entries(ETIQUETAS).map(([grupo, [titulo, campos]]) => `
    <h4>${titulo}</h4>
    <dl class="it-datos">${Object.entries(campos).map(([k, et]) => {
      const v = String(r[grupo]?.[k] ?? '').trim();
      return `<dt>${et}</dt><dd${v ? '' : ' class="it-vacio"'}>${v ? escapeHTML(v) : 'sin dato'}</dd>`;
    }).join('')}</dl>`).join('');
  const avance = (r.cronograma?.avance_acumulado_pct || []).filter((x) => String(x).trim());
  const textos = TEXTOS_IT.map((t) => {
    const v = String(r.textos?.[t.clave] || '').trim();
    return `<h4>${t.titulo}</h4>${v ? v.split(/\n+/).map((p) => `<p class="it-texto${/\[COMPLETAR/.test(p) ? ' it-texto-completar' : ''}">${escapeHTML(p)}</p>`).join('') : '<p class="it-vacio">Sin texto.</p>'}`;
  }).join('');
  return `
    <section class="qc-card">
      <h3>Revisar antes de enviar</h3>
      ${r.dudas?.length ? `<ul class="it-dudas">${r.dudas.map((d) => `<li>${escapeHTML(d)}</li>`).join('')}</ul>` : '<p class="qc-hint">Vizor no dejó dudas anotadas.</p>'}
      <p class="qc-hint">Los textos marcados con [COMPLETAR] necesitan tu análisis (costos del evaluador, comparables, sensibilización). Los precios del evaluador (columna V de VENTA) quedan iguales a los del cliente hasta que estén las muestras comparables (próxima etapa).</p>
      ${excel?.avisos?.length ? `<h4>Pendientes del último Excel (${fechaCorta(excel.generadoEn)})</h4><ul class="it-dudas">${excel.avisos.map((d) => `<li>${escapeHTML(d)}</li>`).join('')}</ul>` : ''}
      <details class="it-detalle"><summary>Datos que llenó Vizor</summary>${tablas}
        <h4>Cronograma del cliente</h4><p class="qc-hint">${avance.length ? `${avance.length} meses: ${avance.map((x) => `${escapeHTML(String(x))}%`).join(' · ')}` : 'Sin avance mensual.'}</p>
      </details>
      <details class="it-detalle"><summary>Textos del informe</summary>${textos}</details>
    </section>`;
}

export const _paraPruebas = { prepararArchivos, tipoPorId };
