// Módulo Informes técnicos (Banco). Etapa 1: subir la carpeta de antecedentes
// que manda la inmobiliaria, reconocer cada documento, mostrar qué falta para
// el IT de ITAU y armar el mensaje para pedírselo.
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

const tamano = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fechaCorta = (t) => new Date(t).toLocaleDateString('es-CL');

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
}

// ---- Un informe ----

export async function renderInformeTecnicoView(container, id) {
  if (!(await conAcceso(container, '/banco'))) return;
  let informe = await getInformeTecnico(id);
  if (!informe) return navigate('/banco/informes-tecnicos');
  let archivos = await getInformeTecnicoArchivos(id);

  const opcionesTipo = (actual) =>
    [...DOC_TIPOS, TIPO_OTRO].map((t) => `<option value="${t.id}"${t.id === actual ? ' selected' : ''}>${escapeHTML(t.nombre)}</option>`).join('');

  function pintar() {
    const revision = revisarAntecedentes(archivos);
    const obligatorios = revision.items.filter((i) => i.obligatorio);
    const okObligatorios = obligatorios.filter((i) => i.estado === 'ok').length;
    const mensaje = mensajeFaltantes(informe, revision);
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
      <main class="view-content">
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

        <section class="qc-card">
          <h3>Próximo paso</h3>
          <p class="qc-hint">Leer los documentos y llenar el Excel del IT. Esa parte viene en la siguiente etapa.</p>
        </section>
      </main>`;

    container.querySelector('#btn-back').addEventListener('click', () => navigate('/banco/informes-tecnicos'));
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

  pintar();
}

export const _paraPruebas = { prepararArchivos, tipoPorId };
