// Informes técnicos (Banco): qué antecedentes necesita el IT de ITAU, cómo se
// reconoce cada archivo de la carpeta que manda la inmobiliaria y qué falta
// pedirle. Etapa 1: se reconoce por el NOMBRE del archivo (rápido y sin
// internet); Pancho puede corregir el tipo a mano. En la etapa 2, al leer el
// contenido, se confirma.

/**
 * Antecedentes que usa el IT. `para` = qué parte del Excel se llena con él.
 * `pedir` = cómo se le pide a la inmobiliaria si falta.
 */
export const DOC_TIPOS = [
  { id: 'solicitud', nombre: 'Solicitud ATRI', obligatorio: true, para: 'Cliente, RUT, ejecutivo y banca', pedir: 'Solicitud de informe (formulario ATRI) con los datos del cliente' },
  { id: 'permiso', nombre: 'Permiso de edificación', obligatorio: true, para: 'N° y fecha del permiso, superficies y unidades aprobadas', pedir: 'Permiso de edificación aprobado' },
  { id: 'modificacion', nombre: 'Modificación de permiso', obligatorio: false, para: 'Modificaciones aprobadas (solo si hay)', pedir: 'Resoluciones de modificación del permiso, si existen' },
  { id: 'reduccion', nombre: 'Reducción a escritura del permiso', obligatorio: false, para: 'Respaldo del permiso', pedir: 'Reducción a escritura pública del permiso' },
  { id: 'contrato', nombre: 'Contrato de construcción', obligatorio: true, para: 'Constructora, RUT y plazo de obra', pedir: 'Contrato de construcción firmado (constructora, monto y plazo)' },
  { id: 'presupuesto', nombre: 'Presupuesto de construcción', obligatorio: true, para: 'Cuadro de costos y cuantías', pedir: 'Presupuesto detallado de construcción, en Excel' },
  { id: 'lista', nombre: 'Lista de precios', obligatorio: true, para: 'Mix de unidades y precios de venta', pedir: 'Lista de precios por unidad (departamentos, estacionamientos, bodegas y locales), en Excel' },
  { id: 'flujo', nombre: 'Flujo financiero', obligatorio: true, para: 'Costos indirectos, rentabilidad y cronograma', pedir: 'Flujo financiero del proyecto con costos indirectos, en Excel' },
  { id: 'eett', nombre: 'Especificaciones técnicas', obligatorio: true, para: 'Especificaciones técnicas resumidas', pedir: 'Especificaciones técnicas de arquitectura (EETT)' },
  { id: 'planos', nombre: 'Planos de arquitectura', obligatorio: true, para: 'Cuadro de superficies y planimetría', pedir: 'Planos de arquitectura con cuadro de superficies, en PDF' },
  { id: 'tasacion', nombre: 'Tasación del terreno', obligatorio: true, para: 'Valor del terreno', pedir: 'Tasación del terreno' },
  { id: 'presentacion', nombre: 'Presentación o folleto', obligatorio: false, para: 'Imágenes del proyecto', pedir: 'Presentación o folleto comercial del proyecto' },
  { id: 'programa', nombre: 'Programa de obra (Gantt)', obligatorio: false, para: 'Cronograma, si el flujo no lo trae', pedir: 'Programa de obra (carta Gantt)' },
  { id: 'ceec', nombre: 'Tabla CEEC', obligatorio: false, para: 'Descuento de IVA (CEEC)', pedir: 'Tabla de cálculo del crédito especial (CEEC)' },
  { id: 'cip', nombre: 'Certificado de informaciones previas', obligatorio: false, para: 'Normativa y zona del plano regulador', pedir: 'Certificado de informaciones previas (CIP)' },
];

export const TIPO_OTRO = { id: 'otro', nombre: 'Otro / no se usa', obligatorio: false, para: '', pedir: '' };

export function tipoPorId(id) {
  return DOC_TIPOS.find((t) => t.id === id) || TIPO_OTRO;
}

const sinTildes = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// El orden importa: lo más específico primero (ej. "reducción a escritura del
// permiso" no es el permiso; "plano" va al final porque aparece en muchos nombres).
const REGLAS = [
  ['solicitud', /solicitud|\batri\b/],
  ['reduccion', /reduccion|escritura publica/],
  ['modificacion', /modificaci|mod\.? ?(de )?permiso/],
  ['cip', /informaciones previas|\bcip\b/],
  ['ceec', /ceec/],
  ['tasacion', /tasacion|\btma ?\d/],
  ['contrato', /contrato/],
  ['lista', /lista de precio|lista precio|precios/],
  ['flujo', /flujo/],
  ['presupuesto', /\bppto\b|presupuesto/],
  ['eett', /\beett\b|\bet\b|especificacion/],
  ['planos', /arquitectura|lamina|\bplanos?\b/],
  ['permiso', /permiso|\bp\.?e\.?\b/],
  ['programa', /gantt|cronograma|programa de obra|carta/],
  ['presentacion', /present[a-z]*cion|folleto|brochure|catalogo/],
  ['planos', /plano|planta|arquitectura|lamina|elevaci|corte|subterr/],
];

/** Tipo probable de un archivo, por su nombre y la carpeta donde viene. */
export function adivinarTipo(nombre, ruta = '') {
  const base = sinTildes(nombre).replace(/\.[a-z0-9]+$/, '').replace(/[_]+/g, ' ');
  for (const [tipo, re] of REGLAS) if (re.test(base)) return tipo;
  // Lo que viene dentro de una subcarpeta "PLANOS" es plano aunque el nombre no lo diga.
  if (/(^|\/)planos?(\/|$)/.test(sinTildes(ruta))) return 'planos';
  return 'otro';
}

/** Archivos que no son antecedentes (los que crea Windows, etc.). */
export function esArchivoBasura(nombre) {
  return /^(desktop\.ini|thumbs\.db|\.ds_store)$/i.test(nombre) || nombre.startsWith('~$');
}

/** Aviso si Vizor no va a poder leer el archivo tal como viene. */
export function avisoFormato(nombre) {
  const ext = (nombre.split('.').pop() || '').toLowerCase();
  if (ext === 'doc') return 'Word antiguo (.doc): Vizor no lo puede leer. Guárdalo como PDF o .docx, o pídelo así.';
  if (ext === 'ppt') return 'PowerPoint antiguo (.ppt): Vizor no lo puede leer. Mejor en PDF.';
  if (ext === 'pptx') return 'PowerPoint: Vizor lee solo el texto. Si es un plano, mejor en PDF.';
  if (ext === 'dwg') return 'AutoCAD: para el informe se necesita en PDF.';
  if (ext === 'rar' || ext === 'zip' || ext === '7z') return 'Comprimido: descomprímelo y sube los archivos.';
  return '';
}

/** Estado del checklist: qué antecedentes están, cuáles faltan y cuáles no se pueden leer. */
export function revisarAntecedentes(archivos) {
  const porTipo = new Map();
  for (const a of archivos) {
    if (!porTipo.has(a.tipo)) porTipo.set(a.tipo, []);
    porTipo.get(a.tipo).push(a);
  }
  const items = DOC_TIPOS.map((t) => {
    const docs = porTipo.get(t.id) || [];
    const legibles = docs.filter((d) => !avisoFormato(d.nombre));
    const estado = !docs.length ? 'falta' : legibles.length ? 'ok' : 'ilegible';
    return { ...t, docs, estado };
  });
  const faltanObligatorios = items.filter((i) => i.obligatorio && i.estado !== 'ok');
  return { items, faltanObligatorios, otros: porTipo.get('otro') || [] };
}

/**
 * Texto listo para copiar y mandarle a la inmobiliaria.
 * extras = otras cosas que pedir (las que detecta Vizor al leer los documentos).
 */
export function mensajeFaltantes(informe, revision, extras = []) {
  const pedir = revision.items.filter((i) => i.estado !== 'ok' && (i.obligatorio || i.id === 'modificacion'));
  if (!pedir.length && !extras.length) return '';
  const lineas = pedir.map((i) => {
    if (i.estado === 'ilegible') return `- ${i.pedir} (lo que nos enviaron viene en un formato que no podemos abrir; por favor en PDF)`;
    if (i.id === 'modificacion') return `- ${i.pedir} (si no hay, por favor confirmarlo)`;
    return `- ${i.pedir}`;
  });
  for (const e of extras) lineas.push(`- ${e}`);
  const proyecto = informe.nombre ? ` del proyecto ${informe.nombre}` : '';
  return `Estimados:\n\nPara elaborar el informe técnico${proyecto} necesitamos los siguientes antecedentes:\n\n${lineas.join('\n')}\n\nQuedamos atentos. Saludos.`;
}

/** N° de informe y nombre del proyecto a partir del nombre de la carpeta (ej. "Archivos de … - IT260059 Edificio Andes"). */
export function datosDesdeCarpeta(nombreCarpeta) {
  const s = (nombreCarpeta || '').trim();
  const m = s.match(/\b(IT\d{5,})\b\s*[-–]?\s*(.*)$/i);
  if (m) return { numero: m[1].toUpperCase(), nombre: m[2].trim() };
  return { numero: '', nombre: s.replace(/^archivos de .*? - /i, '').trim() };
}
