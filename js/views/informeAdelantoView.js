// Tarjeta "Adelantar el informe" (Informes técnicos): EETT contra presupuesto
// y descripción del sector. No necesita el IT modelo ni la lectura completa.
import { updateInformeTecnico } from '../db.js';
import { toast, escapeHTML, confirmDialog } from '../utils.js';
import { MODELOS_IT, prepararDocumentos, costoLectura } from '../informeTecnicoIA.js';
import { compararEETT, estimarCostoEETT, describirSector, ubicarTerreno, buscarCercanias, TEXTOS_EETT, ESTADOS_EETT } from '../informeTecnicoAdelanto.js';

const usd = (n) => (n < 0.01 ? 'menos de US$ 0,01' : `US$ ${n.toFixed(2).replace('.', ',')}`);
const fecha = (t) => new Date(t).toLocaleDateString('es-CL');
const enlace = (url, texto) => (/^https?:\/\//i.test(url || '')
  ? `<a href="${escapeHTML(url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(texto || url)}</a>` : escapeHTML(texto || ''));
const numeradas = (l) => l.map((c, i) => `${i + 1}. ${c.replace(/^\s*\d+[.)]\s*/, '')}`).join('\n\n');
const textoEETT = (r) => TEXTOS_EETT.filter(([k]) => r.textos[k]).map(([k, t]) => `${t}\n${r.textos[k]}`).join('\n\n');

/** Correo para la inmobiliaria, con el formato que usa el área: saludo, presentación, lista numerada y cierre. */
function armarCorreo(informe, puntos, d) {
  const quien = d.nombre ? `Mi nombre es ${d.nombre}${d.cargo ? `, ${d.cargo}` : ''} de LEN Ingeniería` : 'Le escribo de LEN Ingeniería';
  return [
    `${d.saludo}${d.contacto ? ` ${d.contacto}` : ''}, buen día.`,
    `${quien}, la empresa asignada por Banco Itaú para llevar a cabo el informe técnico del proyecto “${informe.nombre || '[nombre del proyecto]'}”.`,
    'Para comenzar con la evaluación y asegurar un análisis completo, agradecería mucho tu apoyo con los siguientes antecedentes:',
    numeradas(puntos),
    'Eso sería por el momento. Desde ya, muchas gracias por tu tiempo y disposición.',
    'Saludos;',
  ].join('\n\n');
}

const REMITENTE = 'it-correo-remitente'; // nombre y cargo quedan solo en este equipo

const COLUMNAS = [
  ['Partida', (f) => f.partida],
  ['Resultado', (f) => ESTADOS_EETT[f.estado] || f.estado],
  ['EETT', (f) => [f.eett_dice, f.eett_seccion && `(${f.eett_seccion})`].filter(Boolean).join(' ')],
  ['Presupuesto', (f) => [f.presupuesto_dice, f.presupuesto_item && `(ítem ${f.presupuesto_item})`].filter(Boolean).join(' ')],
  ['Comentario', (f) => [f.comentario, f.aviso].filter(Boolean).join(' ')],
];

/**
 * @param {object} c { id, container, enPantalla, informe(), guardado(informe), archivos(), faltantes(), pintar() }
 * @returns {{ html: () => string, activar: () => void }}
 */
export function crearAdelanto(c) {
  let tipo = localStorage.getItem('it-tipo-adelanto') || 'economico';
  let enCurso = null; // 'eett' | 'sector'
  const mensaje = { eett: '', sector: '' };
  let formulario = null; // lo escrito en el formulario del sector
  const quitados = new Set(); // consultas que la persona sacó del correo
  let correo = { saludo: 'Estimada/o', contacto: '', nombre: '', cargo: '' };
  try { correo = { ...correo, ...JSON.parse(localStorage.getItem(REMITENTE) || '{}') }; } catch { /* dato dañado: se parte de cero */ }

  /** Todo lo que se puede preguntar: documentos que faltan, EETT contra presupuesto y alertas del sector. */
  function puntosCorreo() {
    const { eett, sector } = datos();
    if (!eett && !sector) return [];
    return [
      ...c.faltantes().map((x) => `Enviar: ${x}.`),
      ...(eett?.resultado.consultas || []),
      ...(sector?.resultado.alertas || []).filter((a) => a.que_pedir).map((a) => `${a.tema}: ${a.que_pedir}`),
    ];
  }
  const asunto = () => [c.informe().numero, (c.informe().nombre || '').toUpperCase()].filter(Boolean).join(' ');
  const cuerpoCorreo = () => armarCorreo(c.informe(), puntosCorreo().filter((p) => !quitados.has(p)), correo);

  function htmlCorreo() {
    const puntos = puntosCorreo();
    if (!puntos.length) return '<p class="qc-hint">Aparece cuando termines el paso 1 o el 2, con las consultas que encuentre Vizor.</p>';
    return `
      <p class="qc-hint">Vizor no lo envía: revísalo, cópialo y mándalo desde tu correo. Desmarca lo que no quieras preguntar.</p>
      <ul class="it-dudas it-puntos">${puntos.map((p, i) => `<li><label><input type="checkbox" data-punto="${i}"${quitados.has(p) ? '' : ' checked'}> ${escapeHTML(p)}</label></li>`).join('')}</ul>
      <div class="it-sector-campos">
        <label>Saludo<select data-correo="saludo">${['Estimada/o', 'Estimada', 'Estimado', 'Estimados'].map((x) => `<option${x === correo.saludo ? ' selected' : ''}>${x}</option>`).join('')}</select></label>
        <label>Contacto de la inmobiliaria<input type="text" data-correo="contacto" value="${escapeHTML(correo.contacto)}"></label>
        <label>Tu nombre<input type="text" data-correo="nombre" value="${escapeHTML(correo.nombre)}"></label>
        <label>Tu cargo<input type="text" data-correo="cargo" value="${escapeHTML(correo.cargo)}" placeholder="Ej.: jefa del Área de Proyectos Inmobiliarios"></label>
      </div>
      <p><strong>Asunto:</strong> ${escapeHTML(asunto())}</p>
      <textarea class="it-mensaje" id="ad-correo" rows="16">${escapeHTML(cuerpoCorreo())}</textarea>
      <button type="button" class="btn btn-primary" data-copiar="correo">📋 Copiar correo</button>
      <button type="button" class="btn btn-secondary" data-copiar="asunto">Copiar asunto</button>`;
  }

  const datos = () => c.informe().adelanto || {};
  const costoDe = (x) => {
    const n = costoLectura(x.modelo, x.uso);
    return n === null ? '' : ` Costo aproximado: ${usd(n)}.`;
  };

  function datosSector() {
    const { eett, sector } = datos();
    const ident = c.informe().ia?.resultado?.identificacion || {};
    const p = eett?.resultado?.proyecto || {};
    return formulario || {
      direccion: sector?.direccion || ident.direccion || p.direccion || '',
      comuna: sector?.comuna || ident.comuna || p.comuna || '',
      unidades: sector?.unidades || p.tipo_unidades || '',
    };
  }

  const progreso = (k) => `<p class="it-progreso" id="ad-prog-${k}"${mensaje[k] ? '' : ' hidden'}>${escapeHTML(mensaje[k])}</p>`;

  function htmlEETT(e) {
    if (!e) return '';
    const r = e.resultado;
    const orden = Object.keys(ESTADOS_EETT);
    const filas = [...r.comparacion].sort((a, b) => (orden.includes(a.estado) ? orden.indexOf(a.estado) : 9) - (orden.includes(b.estado) ? orden.indexOf(b.estado) : 9));
    const distintas = filas.filter((f) => f.estado !== 'coincide').length;
    return `
      <p class="it-estado it-estado-ok">Comparado el ${fecha(e.generadoEn)}: ${distintas} punto(s) por revisar.${costoDe(e)} Es un borrador: revísalo contra los documentos.</p>
      <p class="qc-hint">Leído: ${e.leidos.map(escapeHTML).join(' · ')}</p>
      ${(e.avisos || []).map((a) => `<p class="it-check-aviso">${escapeHTML(a)}</p>`).join('')}
      <details class="it-detalle" open><summary>Comparación (${filas.length})</summary>
        <div class="it-tabla-marco"><table class="it-tabla">
          <thead><tr>${COLUMNAS.map(([t]) => `<th>${t}</th>`).join('')}</tr></thead>
          <tbody>${filas.map((f) => `<tr class="it-fila-${f.estado === 'coincide' ? 'ok' : 'ojo'}">${COLUMNAS.map(([, v]) => `<td>${escapeHTML(v(f) || '')}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>
        <button type="button" class="btn btn-secondary" data-copiar="tabla">📋 Copiar tabla (para Excel)</button>
      </details>
      ${r.errores_eett.length ? `<details class="it-detalle"><summary>Errores dentro de las EETT (${r.errores_eett.length})</summary><ul class="it-dudas">${r.errores_eett.map((x) => `<li>${escapeHTML(x)}</li>`).join('')}</ul></details>` : ''}
      <details class="it-detalle"><summary>Textos de las EETT para el informe</summary>
        ${TEXTOS_EETT.map(([k, t]) => `<h4>${t}</h4><p class="it-texto">${escapeHTML(r.textos[k] || 'Sin texto.')}</p>`).join('')}
        <button type="button" class="btn btn-secondary" data-copiar="eett">📋 Copiar textos</button>
      </details>
`;
  }

  function htmlSector(s) {
    if (!s) return '';
    const r = s.resultado;
    return `
      <p class="it-estado it-estado-ok">Descrito el ${fecha(s.generadoEn)}.${costoDe(s)} Es un borrador: revísalo.</p>
      ${s.punto ? `<p class="qc-hint">${enlace(`https://www.google.com/maps?q=${s.punto.lat},${s.punto.lon}`, 'Ver en el mapa el punto que usó Vizor')}. Si no es el terreno, las distancias no sirven.</p>` : ''}
      ${s.aviso ? `<p class="it-check-aviso">${escapeHTML(s.aviso)}</p>` : ''}
      <textarea class="it-mensaje" id="ad-descripcion" rows="10">${escapeHTML(r.descripcion)}</textarea>
      <button type="button" class="btn btn-secondary" data-copiar="sector">📋 Copiar descripción</button>
      <h4>Alertas del entorno</h4>
      ${r.alertas.length ? `<ul class="it-dudas">${r.alertas.map((a) => `<li><strong>${escapeHTML(a.tema)}:</strong> ${escapeHTML(a.detalle)}${a.que_pedir ? ` <em>Pedir: ${escapeHTML(a.que_pedir)}</em>` : ''} ${a.fuente_url === 'mapa' ? '(según el mapa)' : enlace(a.fuente_url, 'fuente')}</li>`).join('')}</ul>`
    : '<p class="qc-hint">Vizor no encontró alertas. Eso no asegura que no existan: confirma el plan regulador y el certificado de informaciones previas.</p>'}
      ${r.por_confirmar.length ? `<h4>Por confirmar</h4><ul class="it-dudas">${r.por_confirmar.map((x) => `<li>${escapeHTML(x)}</li>`).join('')}</ul>` : ''}
      ${s.cercanias?.length ? `<details class="it-detalle"><summary>Distancias medidas (línea recta)</summary><ul class="it-dudas">${s.cercanias.map((x) => `<li>${escapeHTML(x.grupo)}: ${escapeHTML(x.nombre)}, ${x.aprox ? 'unos ' : ''}${x.metros} m${x.aprox ? ' (aproximado)' : ''}</li>`).join('')}</ul></details>` : ''}
      ${r.fuentes.length ? `<details class="it-detalle"><summary>Fuentes (${r.fuentes.length})</summary><ul class="it-dudas">${r.fuentes.map((f) => `<li>${enlace(f.url, f.titulo)}</li>`).join('')}</ul></details>` : ''}`;
  }

  function html() {
    const { eett, sector } = datos();
    const archivos = c.archivos();
    const faltan = [['eett', 'las especificaciones técnicas (EETT)'], ['presupuesto', 'el presupuesto']]
      .filter(([t]) => !archivos.some((a) => a.tipo === t)).map(([, n]) => n);
    const f = datosSector();
    const off = enCurso ? ' disabled' : '';
    return `
      <section class="qc-card" id="adelanto">
        <h3>Adelantar el informe</h3>
        <p class="qc-hint">Tareas cortas que se pueden hacer desde ya, sin el IT modelo.</p>
        <label class="qc-hint">Lectura
          <select id="ad-tipo"${off}>${Object.entries(MODELOS_IT).map(([k, m]) => `<option value="${k}"${k === tipo ? ' selected' : ''}>${m.nombre}</option>`).join('')}</select>
        </label>
        <h4>1. EETT contra presupuesto</h4>
        ${faltan.length ? `<p class="it-check-aviso">Falta ${faltan.join(' y ')}. Agrega el archivo o corrige su tipo en la lista de archivos.</p>` : ''}
        <div class="qc-card-actions"><button type="button" class="btn ${eett ? 'btn-secondary' : 'btn-primary'}" id="ad-eett"${faltan.length ? ' disabled' : off}>🔎 ${eett ? 'Volver a comparar' : 'Comparar EETT con el presupuesto'}</button></div>
        ${progreso('eett')}${htmlEETT(eett)}
        <h4>2. Descripción del sector</h4>
        <div class="it-sector-campos">
          <label>Dirección (calle y número)<input type="text" id="ad-direccion" value="${escapeHTML(f.direccion)}"></label>
          <label>Comuna<input type="text" id="ad-comuna" value="${escapeHTML(f.comuna)}"></label>
          <label>Tipo de unidades (opcional)<input type="text" id="ad-unidades" value="${escapeHTML(f.unidades)}" placeholder="Ej.: estudios y departamentos de 1 dormitorio"></label>
        </div>
        <div class="qc-card-actions"><button type="button" class="btn ${sector ? 'btn-secondary' : 'btn-primary'}" id="ad-sector"${off}>📍 ${sector ? 'Volver a describir' : 'Describir el sector'}</button></div>
        ${progreso('sector')}${htmlSector(sector)}
        <h4>3. Correo para la inmobiliaria</h4>
        ${htmlCorreo()}
      </section>`;
  }

  function avisar(k, msg) {
    mensaje[k] = msg;
    const el = c.container.querySelector(`#ad-prog-${k}`);
    if (el && c.enPantalla()) { el.hidden = !msg; el.textContent = msg; }
  }

  /** Corre una tarea; si falla, el motivo queda escrito en la tarjeta. */
  async function correr(k, tarea) {
    if (enCurso) return;
    enCurso = k;
    avisar(k, 'Preparando…');
    if (c.enPantalla()) c.pintar();
    let error = '';
    try {
      const r = await tarea((m) => avisar(k, m));
      if (r) {
        c.guardado(await updateInformeTecnico(c.id, { adelanto: { ...datos(), [k]: r } }));
        toast('Listo. Revisa el resultado.');
      }
    } catch (err) {
      console.error(err);
      error = err.message || 'No se pudo completar.';
      toast(error);
    } finally {
      enCurso = null;
      mensaje[k] = error ? `⚠️ ${error}` : '';
      if (c.enPantalla()) c.pintar();
    }
  }

  const comparar = () => correr('eett', async (avance) => {
    const elegidos = c.archivos().filter((a) => a.tipo === 'eett' || a.tipo === 'presupuesto');
    const { documentos, omitidos } = await prepararDocumentos(elegidos, avance);
    const leidos = new Set(documentos.map((d) => elegidos.find((a) => a.nombre === d.nombre)?.tipo));
    if (!leidos.has('eett') || !leidos.has('presupuesto')) {
      throw new Error(`No se pudo leer ${leidos.has('eett') ? 'el presupuesto' : 'las EETT'}. ${omitidos.join(' · ')}`);
    }
    const avisos = omitidos.map((o) => `No se leyó ${o}`);
    for (const d of documentos) {
      if (d.texto?.includes('[… recortado')) avisos.push(`${d.nombre} es muy largo y se leyó solo una parte: si algo aparece como faltante, confírmalo en el archivo.`);
    }
    const costo = estimarCostoEETT(documentos, tipo);
    const ok = await confirmDialog(`Vizor va a leer solo: ${documentos.map((d) => d.nombre).join(', ')}. ${costo === null ? 'Hay documentos en PDF, así que el costo depende de sus páginas.' : `Costo estimado: ${usd(costo)}.`} Tarda unos minutos.`, 'Comparar');
    if (!ok) return null;
    return { ...(await compararEETT({ informe: c.informe(), documentos, tipo }, avance)), avisos };
  });

  function sector() {
    const { direccion, comuna, unidades } = Object.fromEntries(Object.entries(datosSector()).map(([k, v]) => [k, v.trim()]));
    if (!direccion || !comuna) { toast('Escribe la dirección y la comuna.'); return; }
    correr('sector', async (avance) => {
      const ok = await confirmDialog(`Vizor va a medir distancias en el mapa y buscar en internet sobre ${direccion}, ${comuna}. Solo se usan la dirección, la comuna, el nombre del proyecto y el tipo de unidades; no se manda ningún documento. Costo estimado: ${tipo === 'completo' ? 'alrededor de 1 dólar' : 'entre 10 y 30 centavos de dólar'}.`, 'Describir');
      if (!ok) return null;
      avance('Ubicando el terreno en el mapa…');
      const punto = await ubicarTerreno(direccion, comuna);
      if (!punto) throw new Error('No se encontró esa dirección en el mapa. Escribe solo la calle y el número, y revisa la comuna.');
      let aviso = punto.source === 'photon' ? 'La ubicación en el mapa es aproximada: revisa el punto.' : '';
      avance('Midiendo distancias…');
      const { cercanias, fallaron } = await buscarCercanias(punto);
      if (fallaron.length) aviso = `${aviso} El mapa no respondió para: ${fallaron.join(', ')}. Esas distancias faltan.`.trim();
      const r = await describirSector({ proyecto: c.informe().nombre, direccion, comuna, unidades, punto, cercanias, tipo }, avance);
      formulario = null;
      return { ...r, unidades, aviso };
    });
  }

  async function copiar(que) {
    const { eett, sector: s } = datos();
    const q = (sel) => c.container.querySelector(sel)?.value || '';
    let texto = '';
    if (que === 'tabla') {
      const limpio = (v) => String(v || '').replace(/\s+/g, ' ').replace(/^[=+@-]/, "'$&");
      texto = [COLUMNAS.map(([t]) => t), ...eett.resultado.comparacion.map((f) => COLUMNAS.map(([, v]) => limpio(v(f))))].map((l) => l.join('\t')).join('\n');
    } else if (que === 'eett') texto = textoEETT(eett.resultado);
    else if (que === 'correo') texto = q('#ad-correo');
    else if (que === 'asunto') texto = asunto();
    else if (que === 'sector') texto = q('#ad-descripcion') || s.resultado.descripcion;
    try {
      await navigator.clipboard.writeText(texto);
      toast('Copiado.');
    } catch {
      toast('No se pudo copiar. Selecciona el texto y usa Ctrl+C.');
    }
  }

  function activar() {
    const el = c.container.querySelector('#adelanto');
    el.querySelector('#ad-tipo').addEventListener('change', (e) => { tipo = e.target.value; localStorage.setItem('it-tipo-adelanto', tipo); });
    el.querySelector('#ad-eett').addEventListener('click', comparar);
    el.querySelector('#ad-sector').addEventListener('click', sector);
    for (const k of ['direccion', 'comuna', 'unidades']) {
      el.querySelector(`#ad-${k}`).addEventListener('input', (e) => { formulario = { ...datosSector(), [k]: e.target.value }; });
    }
    const rehacer = () => { el.querySelector('#ad-correo').value = cuerpoCorreo(); };
    const puntos = puntosCorreo();
    el.querySelectorAll('[data-punto]').forEach((x) => x.addEventListener('change', () => {
      const p = puntos[Number(x.dataset.punto)];
      if (x.checked) quitados.delete(p); else quitados.add(p);
      rehacer();
    }));
    el.querySelectorAll('[data-correo]').forEach((x) => x.addEventListener('change', () => {
      correo = { ...correo, [x.dataset.correo]: x.value.trim() };
      localStorage.setItem(REMITENTE, JSON.stringify({ nombre: correo.nombre, cargo: correo.cargo }));
      rehacer();
    }));
    el.querySelectorAll('[data-copiar]').forEach((b) => b.addEventListener('click', () => copiar(b.dataset.copiar)));
  }

  return { html, activar };
}
