import { blobToDataURL } from './utils.js';
import { labelForPhoto } from './reportFormats.js';

const PHOTOS_PER_PAGE = 8;
const GRID_COLS = 2;
const GRID_ROWS = 4;
const BANNER_COLOR = [226, 107, 10]; // naranjo del formato "Fotografías Desarrollo de Obras"

// Colores del informe. "banco" es el formato original (naranjo); los otros
// sirven para mandar el informe a clientes que no son el banco.
export const REPORT_STYLES = [
  { id: 'banco', label: 'Naranjo (formato banco)' },
  { id: 'len', label: 'LEN (azul y amarillo, con logo LEN)' },
  { id: 'vizor', label: 'Vizor (gris oscuro y naranjo, con logo Vizor)' },
  { id: 'neutro', label: 'Neutro (azul, sin logo)' },
];
const LEN_AZUL = [33, 48, 82]; // banda de la plantilla de LEN
const LEN_AMARILLO = [244, 186, 67];
const VIZOR_FONDO = [27, 36, 45]; // fondo del ícono de Vizor
const VIZOR_NARANJO = [255, 76, 2]; // la "V" del logo
const NEUTRO_AZUL = [28, 43, 74]; // azul de la app
const NEUTRO_ACENTO = [242, 169, 59];

// Estilos con banda de marca (logo + franja diagonal + línea abajo).
const MARCAS = {
  len: { fondo: LEN_AZUL, acento: LEN_AMARILLO, texto: LEN_AZUL, logo: './icons/logo-len-blanco.png', pie: 'LEN Ingeniería' },
  vizor: { fondo: VIZOR_FONDO, acento: VIZOR_NARANJO, texto: VIZOR_FONDO, logo: './icons/logo-vizor-v.png', pie: 'Vizor Reports' },
};

export function getStyleById(id) {
  return REPORT_STYLES.find((s) => s.id === id) || REPORT_STYLES[0];
}

const logosCache = new Map();
function cargarLogo(url) {
  if (!logosCache.has(url)) {
    logosCache.set(url, fetch(url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error('sin logo'))))
      .then(blobToDataURL)
      .then((dataUrl) => getImageDimensions(dataUrl).then((dims) => ({ dataUrl, dims })))
      .catch(() => { logosCache.delete(url); return null; }));
  }
  return logosCache.get(url);
}

// Exportadas para reusarlas en protocolPdfExport.js — no vale la pena un
// archivo aparte solo por estas dos funciones.
export function getImageDimensions(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = reject;
    img.src = dataUrl;
  });
}

export function drawContainedImage(doc, dataUrl, dims, boxX, boxY, boxW, boxH, format = 'JPEG') {
  let w = boxW;
  let h = (dims.height / dims.width) * w;
  if (h > boxH) {
    h = boxH;
    w = (dims.width / dims.height) * h;
  }
  const x = boxX + (boxW - w) / 2;
  const y = boxY + (boxH - h) / 2;
  doc.addImage(dataUrl, format, x, y, w, h, undefined, 'MEDIUM');
}

// Encabezado de marca (LEN o Vizor): banda de color como la de los documentos
// de LEN (logo a la izquierda, franja diagonal de acento a la derecha y línea
// de acento abajo), con el título adentro; debajo la obra / N° de informe.
function drawHeaderMarca(doc, { obra, reportNumber, period }, pageW, margin, marca, logo, estilo) {
  const contentW = pageW - margin * 2;
  const top = margin;
  const bandH = 13;
  doc.setFillColor(...marca.fondo);
  doc.rect(margin, top, contentW, bandH, 'F');
  doc.setFillColor(...marca.acento);
  const right = margin + contentW;
  // franja diagonal
  doc.triangle(right - 20, top + bandH, right - 14, top + bandH, right - 9, top, 'F');
  doc.triangle(right - 20, top + bandH, right - 9, top, right - 15, top, 'F');
  // línea inferior hasta la franja
  doc.rect(margin, top + bandH - 0.9, contentW - 19.5, 0.9, 'F');
  if (logo && estilo === 'vizor') {
    // La "V" naranja + "VIZOR Reports" en letras.
    const h = 9;
    const w = h * (logo.dims.width / logo.dims.height);
    doc.addImage(logo.dataUrl, 'PNG', margin + 3.5, top + (bandH - h) / 2 - 0.4, w, h, 'logo-vizor', 'FAST');
    doc.setFont(undefined, 'bold');
    doc.setFontSize(12);
    doc.setTextColor(255, 255, 255);
    doc.text('VIZOR', margin + 5 + w, top + bandH / 2 + 0.4);
    doc.setFont(undefined, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(170, 176, 184);
    doc.text('Reports', margin + 5 + w, top + bandH / 2 + 3.6);
  } else if (logo) {
    const h = 7.2;
    const w = h * (logo.dims.width / logo.dims.height);
    doc.addImage(logo.dataUrl, 'PNG', margin + 3.5, top + (bandH - h) / 2 - 0.3, w, h, 'logo-len', 'FAST');
  }
  doc.setFont(undefined, 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(255, 255, 255);
  doc.text('FOTOGRAFÍAS DESARROLLO DE OBRAS', margin + contentW / 2 + 6, top + bandH / 2 + 1.6, { align: 'center' });

  let y = top + bandH + 5.5;
  doc.setFontSize(10);
  doc.setTextColor(...marca.texto);
  doc.text(`OBRA: ${obra || 'Sin nombre'}`, margin, y);
  doc.setFont(undefined, 'normal');
  doc.text(`Informe de Avance N° ${reportNumber || '-'} de ${period || '-'}`, right, y, { align: 'right' });
  y += 5;

  doc.setFontSize(8);
  doc.setTextColor(90);
  const subtitle = 'Corresponde a fotografías tomadas en terreno durante la visita que representan el avance informado.';
  const subtitleLines = doc.splitTextToSize(subtitle, contentW);
  doc.text(subtitleLines, margin + contentW / 2, y, { align: 'center' });
  doc.setTextColor(0);
  y += subtitleLines.length * 3.6 + 3;
  return y;
}

function drawHeader(doc, { obra, reportNumber, period }, pageW, margin, style = 'banco') {
  const contentW = pageW - margin * 2;
  const neutro = style === 'neutro';
  let y = margin + 4;

  doc.setFont(undefined, 'bold');
  doc.setFontSize(10);
  if (neutro) doc.setTextColor(...NEUTRO_AZUL);
  else doc.setTextColor(0);
  doc.text(`OBRA: ${obra || 'Sin nombre'}`, margin, y);

  const infoLine = `Informe de Avance N° ${reportNumber || '-'} de ${period || '-'}`;
  doc.setFont(undefined, 'normal');
  doc.text(infoLine, margin + contentW, y, { align: 'right' });

  y += 5;
  doc.setFillColor(...(neutro ? NEUTRO_AZUL : BANNER_COLOR));
  doc.rect(margin, y, contentW, 7, 'F');
  if (neutro) {
    doc.setFillColor(...NEUTRO_ACENTO);
    doc.rect(margin, y + 7, contentW, 0.8, 'F');
  }
  doc.setFont(undefined, 'bold');
  doc.setFontSize(11);
  doc.setTextColor(255, 255, 255);
  doc.text('FOTOGRAFÍAS DESARROLLO DE OBRAS', margin + contentW / 2, y + 4.8, { align: 'center' });
  doc.setTextColor(0);
  doc.setFont(undefined, 'normal');
  y += 11;

  doc.setFontSize(8);
  doc.setTextColor(90);
  const subtitle = 'Corresponde a fotografías tomadas en terreno durante la visita que representan el avance informado.';
  const subtitleLines = doc.splitTextToSize(subtitle, contentW);
  doc.text(subtitleLines, margin + contentW / 2, y, { align: 'center' });
  doc.setTextColor(0);
  y += subtitleLines.length * 3.6 + 3;

  return y;
}

/**
 * Construye el informe PDF en el formato oficial "Fotografías Desarrollo de
 * Obras": encabezado con obra / N° de informe / período, y una grilla de
 * 2×4 (8 fotos) por página, repitiendo el encabezado en cada una. La
 * cantidad de páginas se calcula sola según cuántas fotos vengan.
 *
 * `format` (de `reportFormats.js`) decide el texto de cada casillero: si la
 * posición dentro del bloque de 8 tiene un texto fijo lo usa siempre (sin
 * importar la foto), y si es libre usa `photo.title`. `onProgress(pageIndex,
 * totalPages)` es opcional, para mostrar avance en exportaciones grandes.
 */
export async function buildObraReportPDF({ obra, reportNumber, period, photos, format, style = 'banco' }, onProgress) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 8;
  const contentW = pageW - margin * 2;

  const totalPages = Math.max(1, Math.ceil(photos.length / PHOTOS_PER_PAGE));
  const colGap = 4;
  const rowGap = 4;
  const colW = (contentW - colGap * (GRID_COLS - 1)) / GRID_COLS;
  const imageH = 48;
  const captionH = 10;
  const rowH = imageH + captionH;
  style = getStyleById(style).id;
  const marca = MARCAS[style] || null;
  const logo = marca ? await cargarLogo(marca.logo) : null;
  // Color del "Imagen N:" de cada foto.
  const labelColor = marca ? marca.texto : style === 'neutro' ? NEUTRO_AZUL : [0, 0, 0];

  for (let page = 0; page < totalPages; page++) {
    if (page > 0) doc.addPage();
    const info = { obra, reportNumber, period };
    const gridTop = (marca
      ? drawHeaderMarca(doc, info, pageW, margin, marca, logo, style)
      : drawHeader(doc, info, pageW, margin, style)) + 2;

    const pagePhotos = photos.slice(page * PHOTOS_PER_PAGE, page * PHOTOS_PER_PAGE + PHOTOS_PER_PAGE);
    for (let i = 0; i < pagePhotos.length; i++) {
      const photo = pagePhotos[i];
      const col = i % GRID_COLS;
      const row = Math.floor(i / GRID_COLS);
      const cellX = margin + col * (colW + colGap);
      const cellY = gridTop + row * (rowH + rowGap);
      const imgNumber = page * PHOTOS_PER_PAGE + i + 1;

      doc.setDrawColor(150);
      doc.rect(cellX, cellY, colW, imageH);
      try {
        const dataUrl = await blobToDataURL(photo.blob);
        const dims = await getImageDimensions(dataUrl);
        drawContainedImage(doc, dataUrl, dims, cellX + 0.8, cellY + 0.8, colW - 1.6, imageH - 1.6);
      } catch (err) {
        console.error('Error agregando imagen al PDF:', err);
      }

      const capY = cellY + imageH;
      doc.rect(cellX, capY, colW, captionH);
      doc.setFontSize(8.5);
      doc.setFont(undefined, 'bold');
      doc.setTextColor(...labelColor);
      doc.text(`Imagen ${imgNumber}:`, cellX + 1.5, capY + 4);
      doc.setTextColor(0);
      doc.setFont(undefined, 'normal');
      const caption = labelForPhoto(format, i, photo) ?? (photo.title || '');
      const captionLines = doc.splitTextToSize(caption, colW - 3);
      doc.text(captionLines.slice(0, 2), cellX + 1.5, capY + 8);
    }

    doc.setFontSize(7.5);
    if (marca) {
      doc.setFillColor(...marca.acento);
      doc.rect(margin, pageH - 7.5, contentW, 0.5, 'F');
      doc.setTextColor(...marca.texto);
      doc.text(marca.pie, margin, pageH - 4);
    }
    doc.setTextColor(130);
    doc.text(`Página ${page + 1} de ${totalPages}`, pageW - margin, pageH - 4, { align: 'right' });
    doc.setTextColor(0);

    if (onProgress) onProgress(page + 1, totalPages);
  }

  return doc.output('blob');
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function sanitizeFilename(name) {
  return (name || 'informe').replace(/[\\/:*?"<>|]+/g, '-').trim() || 'informe';
}
