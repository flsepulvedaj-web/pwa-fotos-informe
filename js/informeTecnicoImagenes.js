// Informes técnicos (Banco), etapa 3: imágenes del IT.
//
// - Render, tipologías y plantas: la IA dice de qué PDF y qué página sacarlas;
//   aquí se dibuja esa página (pdf.js) y se encaja en el tamaño de la imagen
//   del modelo, para que no se deforme.
// - Plano de ubicación y vista aérea: se ubica la dirección (OpenStreetMap) y
//   se arma la imagen con mapas de OpenStreetMap y fotos satelitales de Esri,
//   con su atribución y un marcador en el terreno.

import { geocode } from './osm.js';

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

let pdfjsPromesa = null;
function cargarPdfjs() {
  if (!pdfjsPromesa) {
    pdfjsPromesa = import(/* webpackIgnore: true */ PDFJS).then((m) => {
      m.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      return m;
    }).catch((err) => { pdfjsPromesa = null; throw err; });
  }
  return pdfjsPromesa;
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();

/** Busca un archivo de la carpeta por el nombre que dio la IA (puede venir con " (tipo)" al final). */
export function buscarArchivo(archivos, nombre) {
  const n = norm(nombre).replace(/\s*\([^)]*\)\s*$/, '');
  if (!n) return null;
  return archivos.find((a) => norm(a.nombre) === n)
    || archivos.find((a) => n.includes(norm(a.nombre)) || norm(a.nombre).includes(n))
    || null;
}

function canvasABytes(canvas, tipo) {
  return new Promise((ok) => canvas.toBlob(async (b) => ok(b ? new Uint8Array(await b.arrayBuffer()) : null), tipo, 0.88));
}

/** Encaja una imagen (canvas o imagen) dentro de ancho × alto, con fondo blanco y sin deformarla. */
async function encajar(fuente, ancho, alto, tipo, ajuste = 'contener') {
  const lienzo = document.createElement('canvas');
  lienzo.width = ancho; lienzo.height = alto;
  const ctx = lienzo.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, ancho, alto);
  const w = fuente.width; const h = fuente.height;
  const k = ajuste === 'cubrir' ? Math.max(ancho / w, alto / h) : Math.min(ancho / w, alto / h);
  ctx.drawImage(fuente, (ancho - w * k) / 2, (alto - h * k) / 2, w * k, h * k);
  return canvasABytes(lienzo, tipo);
}

const tipoDe = (ruta) => (/\.jpe?g$/i.test(ruta) ? 'image/jpeg' : 'image/png');

// ---------------------------------------------------------------------------
// Páginas de PDF

const documentosPdf = new Map();

async function paginaPdf(archivo, pagina, anchoObjetivo, altoObjetivo) {
  const pdfjs = await cargarPdfjs();
  if (!documentosPdf.has(archivo.nombre)) {
    const datos = new Uint8Array(await archivo.blob.arrayBuffer());
    documentosPdf.set(archivo.nombre, pdfjs.getDocument({ data: datos }).promise);
  }
  const doc = await documentosPdf.get(archivo.nombre);
  const n = Math.min(Math.max(1, Math.round(Number(pagina) || 1)), doc.numPages);
  const pag = await doc.getPage(n);
  const base = pag.getViewport({ scale: 1 });
  // El doble del tamaño final (máx. 4000 px) para que los planos se lean.
  const escala = Math.min(2 * Math.max(anchoObjetivo / base.width, altoObjetivo / base.height), 4000 / Math.max(base.width, base.height));
  const vista = pag.getViewport({ scale: escala });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vista.width); canvas.height = Math.round(vista.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  // intent 'print': dibuja aunque la pestaña esté en segundo plano (no espera requestAnimationFrame).
  await pag.render({ canvasContext: ctx, viewport: vista, intent: 'print' }).promise;
  return canvas;
}

// ---------------------------------------------------------------------------
// Mapas

const FUENTES = {
  mapa: { url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, atribucion: '© OpenStreetMap', zoom: 16 },
  satelite: { url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`, atribucion: 'Imagen: Esri, Maxar, Earthstar Geographics', zoom: 19 },
};

function cargarImagen(url) {
  return new Promise((ok, mal) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => ok(img);
    img.onerror = () => mal(new Error(`No cargó ${url}`));
    img.src = url;
  });
}

async function mapa({ lat, lon }, ancho, alto, tipo, fuente) {
  const f = FUENTES[fuente];
  const z = f.zoom;
  const n = 2 ** z;
  const xc = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const yc = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  // Lienzo del tamaño de la imagen del modelo (las teselas son de 256 px).
  const canvas = document.createElement('canvas');
  canvas.width = ancho; canvas.height = alto;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e8e8e8'; ctx.fillRect(0, 0, ancho, alto);
  const x0 = xc * 256 - ancho / 2; const y0 = yc * 256 - alto / 2;
  const pedidos = [];
  for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + ancho) / 256); tx += 1) {
    for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + alto) / 256); ty += 1) {
      pedidos.push(cargarImagen(f.url(z, ((tx % n) + n) % n, ty)).then((img) => ctx.drawImage(img, tx * 256 - x0, ty * 256 - y0)).catch(() => {}));
    }
  }
  await Promise.all(pedidos);
  // Marcador
  const cx = ancho / 2; const cy = alto / 2;
  ctx.fillStyle = '#d62828'; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(cx, cy - 26, 14, Math.PI, 0); ctx.lineTo(cx, cy); ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(cx, cy - 26, 5, 0, 2 * Math.PI); ctx.fill();
  // Atribución (la piden OpenStreetMap y Esri)
  ctx.font = '14px sans-serif';
  const w = ctx.measureText(f.atribucion).width + 12;
  ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.fillRect(ancho - w, alto - 22, w, 22);
  ctx.fillStyle = '#333333'; ctx.fillText(f.atribucion, ancho - w + 6, alto - 6);
  return canvasABytes(canvas, tipo);
}

/** "6", "6-9" o "6, 7, 8" → [6, 7, 8, 9] (máximo 6 páginas). */
function paginas(texto) {
  const out = [];
  for (const parte of String(texto || '').split(/[,;y]+/)) {
    const m = /(\d+)\s*(?:-|a|al)\s*(\d+)/.exec(parte);
    if (m) for (let p = Number(m[1]); p <= Number(m[2]) && out.length < 6; p += 1) out.push(p);
    else if (/\d+/.test(parte)) out.push(Number(/\d+/.exec(parte)[0]));
  }
  return out.slice(0, 6);
}

/** Varias páginas una al lado de la otra, a la misma altura. */
function juntarLadoALado(lienzos) {
  if (lienzos.length === 1) return lienzos[0];
  const alto = Math.min(...lienzos.map((c) => c.height));
  const anchos = lienzos.map((c) => Math.round((c.width * alto) / c.height));
  const canvas = document.createElement('canvas');
  canvas.width = anchos.reduce((a, b) => a + b, 0); canvas.height = alto;
  const ctx = canvas.getContext('2d');
  let x = 0;
  lienzos.forEach((c, i) => { ctx.drawImage(c, x, 0, anchos[i], alto); x += anchos[i]; });
  return canvas;
}

/** Dirección "Andes N°2407, esquina General Bulnes" → "Andes 2407". */
function direccionSimple(direccion) {
  return String(direccion || '').split(/,|\/|\besq(uina)?\b/i)[0].replace(/N[°º.]?\s*(?=\d)/i, ' ').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------

/**
 * Devuelve la función que entrega cada imagen del IT (la llama armarExcelIT).
 * Las que no se pueden armar devuelven null (quedan como "imagen pendiente").
 */
export function preparadorImagenes({ resultado, archivos, alAvanzar = () => {} }) {
  const img = resultado?.imagenes || {};
  let punto;
  const ubicar = async () => {
    if (punto === undefined) {
      const id = resultado?.identificacion || {};
      const calle = direccionSimple(id.direccion);
      punto = null;
      if (calle) {
        try { punto = await geocode([calle, id.comuna, 'Chile'].filter(Boolean).join(', ')); } catch (err) { console.error('Geocodificación', err); }
      }
    }
    return punto;
  };
  return async ({ espacio, indice, ancho, alto, ruta }) => {
    const tipo = tipoDe(ruta);
    try {
      if (espacio === 'aereo' || espacio === 'ubicacion') {
        alAvanzar(espacio === 'aereo' ? 'Armando la vista aérea…' : 'Armando el plano de ubicación…');
        const p = await ubicar();
        return p ? await mapa(p, ancho, alto, tipo, espacio === 'aereo' ? 'satelite' : 'mapa') : null;
      }
      const ref = espacio === 'planta' ? img.plantas?.[indice] : img[espacio];
      const archivo = ref?.archivo ? buscarArchivo(archivos, ref.archivo) : null;
      if (!archivo || !/\.pdf$/i.test(archivo.nombre) || !archivo.blob) return null;
      alAvanzar(`Sacando ${espacio === 'planta' ? `la planta ${indice + 1}` : espacio === 'render' ? 'la imagen del proyecto' : 'las tipologías'} de ${archivo.nombre}…`);
      const lista = paginas(ref.pagina);
      if (!lista.length) lista.push(1);
      const lienzos = [];
      for (const p of espacio === 'tipologias' ? lista : lista.slice(0, 1)) lienzos.push(await paginaPdf(archivo, p, ancho / lista.length, alto));
      return await encajar(juntarLadoALado(lienzos), ancho, alto, tipo);
    } catch (err) {
      console.error('Imagen del IT', espacio, indice, err);
      return null;
    }
  };
}
