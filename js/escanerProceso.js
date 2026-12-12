// Escáner de documentos: procesamiento de la foto en el teléfono (sin internet).
// 1) detectarEsquinas: busca la hoja en la foto (zona clara más grande).
// 2) enderezar: corrige la perspectiva con las 4 esquinas (homografía).
// 3) aplicarFiltro: deja el fondo blanco y el texto nítido ("escáner").

const MAX_LADO = 3000; // tamaño máximo de trabajo (px del lado mayor): ~250 dpi en una hoja carta

/** Carga un blob de imagen como ImageBitmap/Image, ya reducido a MAX_LADO. Devuelve un canvas. */
export async function cargarImagen(blob, maxLado = MAX_LADO) {
  let fuente;
  try {
    fuente = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    fuente = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = URL.createObjectURL(blob);
    });
  }
  const w = fuente.width;
  const h = fuente.height;
  const k = Math.min(1, maxLado / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  canvas.getContext('2d').drawImage(fuente, 0, 0, canvas.width, canvas.height);
  if (fuente.close) fuente.close();
  return canvas;
}

/** Gira un canvas en múltiplos de 90° (sentido horario). */
export function girar(canvas, cuartos) {
  const q = ((cuartos % 4) + 4) % 4;
  if (!q) return canvas;
  const out = document.createElement('canvas');
  out.width = q % 2 ? canvas.height : canvas.width;
  out.height = q % 2 ? canvas.width : canvas.height;
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((q * Math.PI) / 2);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

/** Umbral de Otsu sobre un histograma de 256 niveles. */
function otsu(hist, total) {
  let suma = 0;
  for (let i = 0; i < 256; i += 1) suma += i * hist[i];
  let sumaB = 0;
  let wB = 0;
  let mejor = 0;
  let umbral = 128;
  for (let i = 0; i < 256; i += 1) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumaB += i * hist[i];
    const mB = sumaB / wB;
    const mF = (suma - sumaB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > mejor) { mejor = v; umbral = i; }
  }
  return umbral;
}

/**
 * Esquinas de la hoja en la foto, en fracciones (0..1): [sup-izq, sup-der, inf-der, inf-izq].
 * Busca la zona clara conectada más grande (el papel suele ser más claro que la mesa).
 * Si no encuentra algo razonable, devuelve un margen del 4%.
 */
export function detectarEsquinas(canvas) {
  const porDefecto = [[0.04, 0.04], [0.96, 0.04], [0.96, 0.96], [0.04, 0.96]];
  const W = 360;
  const k = W / Math.max(canvas.width, canvas.height);
  const w = Math.max(8, Math.round(canvas.width * k));
  const h = Math.max(8, Math.round(canvas.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.filter = 'blur(2px)';
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const gris = new Uint8Array(w * h);
  const hist = new Array(256).fill(0);
  for (let i = 0, p = 0; i < gris.length; i += 1, p += 4) {
    const g = (d[p] * 0.299 + d[p + 1] * 0.587 + d[p + 2] * 0.114) | 0;
    gris[i] = g;
    hist[g] += 1;
  }
  const t = otsu(hist, gris.length);
  // Componente clara más grande (BFS).
  const visto = new Uint8Array(w * h);
  const cola = new Int32Array(w * h);
  let mejor = null;
  for (let s = 0; s < gris.length; s += 1) {
    if (visto[s] || gris[s] <= t) continue;
    let ini = 0; let fin = 0;
    cola[fin++] = s; visto[s] = 1;
    let n = 0;
    let tl = [0, 0, Infinity]; let br = [0, 0, -Infinity]; let tr = [0, 0, -Infinity]; let bl = [0, 0, Infinity];
    let tocaBorde = 0;
    while (ini < fin) {
      const p = cola[ini++];
      const x = p % w; const y = (p / w) | 0;
      n += 1;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) tocaBorde += 1;
      const sum = x + y; const dif = x - y;
      if (sum < tl[2]) tl = [x, y, sum];
      if (sum > br[2]) br = [x, y, sum];
      if (dif > tr[2]) tr = [x, y, dif];
      if (dif < bl[2]) bl = [x, y, dif];
      if (x > 0) { const q = p - 1; if (!visto[q] && gris[q] > t) { visto[q] = 1; cola[fin++] = q; } }
      if (x < w - 1) { const q = p + 1; if (!visto[q] && gris[q] > t) { visto[q] = 1; cola[fin++] = q; } }
      if (y > 0) { const q = p - w; if (!visto[q] && gris[q] > t) { visto[q] = 1; cola[fin++] = q; } }
      if (y < h - 1) { const q = p + w; if (!visto[q] && gris[q] > t) { visto[q] = 1; cola[fin++] = q; } }
    }
    if (!mejor || n > mejor.n) mejor = { n, tl, tr, br, bl, tocaBorde };
  }
  if (!mejor) return porDefecto;
  const frac = mejor.n / (w * h);
  // Muy chico (no encontró la hoja) o casi toda la foto pegada a los bordes (la hoja llena la foto).
  if (frac < 0.12 || (frac > 0.9 && mejor.tocaBorde > (w + h) * 0.8)) return porDefecto;
  const esq = [mejor.tl, mejor.tr, mejor.br, mejor.bl].map(([x, y]) => [Math.min(1, Math.max(0, x / (w - 1))), Math.min(1, Math.max(0, y / (h - 1)))]);
  // Área del cuadrilátero (fórmula del zapato): si es muy chica, no sirve.
  let area = 0;
  for (let i = 0; i < 4; i += 1) { const [x1, y1] = esq[i]; const [x2, y2] = esq[(i + 1) % 4]; area += x1 * y2 - x2 * y1; }
  if (Math.abs(area) / 2 < 0.1) return porDefecto;
  return esq;
}

/** Resuelve el sistema lineal A·x = b (eliminación de Gauss). */
function resolver(A, b) {
  const n = b.length;
  const M = A.map((fila, i) => [...fila, b[i]]);
  for (let c = 0; c < n; c += 1) {
    let piv = c;
    for (let r = c + 1; r < n; r += 1) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r += 1) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k += 1) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((fila, i) => fila[n] / fila[i]);
}

/** Homografía que lleva los puntos "de" a los puntos "a" (4 pares). */
function homografia(de, a) {
  const A = []; const b = [];
  for (let i = 0; i < 4; i += 1) {
    const [x, y] = de[i]; const [u, v] = a[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = resolver(A, b);
  return [...h, 1];
}

const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/**
 * Corrige la perspectiva: recorta el cuadrilátero de las esquinas (fracciones 0..1)
 * y lo deja rectangular. Devuelve un canvas.
 */
export function enderezar(canvas, esquinas) {
  const W = canvas.width; const H = canvas.height;
  const P = esquinas.map(([x, y]) => [x * (W - 1), y * (H - 1)]);
  let ancho = Math.max(dist(P[0], P[1]), dist(P[3], P[2]));
  let alto = Math.max(dist(P[0], P[3]), dist(P[1], P[2]));
  const k = Math.min(1, MAX_LADO / Math.max(ancho, alto));
  ancho = Math.max(20, Math.round(ancho * k));
  alto = Math.max(20, Math.round(alto * k));
  // Homografía inversa: de cada pixel de salida al punto de la foto.
  const h = homografia([[0, 0], [ancho - 1, 0], [ancho - 1, alto - 1], [0, alto - 1]], P);
  const src = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const out = document.createElement('canvas');
  out.width = ancho; out.height = alto;
  const octx = out.getContext('2d');
  const img = octx.createImageData(ancho, alto);
  const dst = img.data;
  for (let y = 0; y < alto; y += 1) {
    for (let x = 0; x < ancho; x += 1) {
      const z = h[6] * x + h[7] * y + 1;
      const sx = (h[0] * x + h[1] * y + h[2]) / z;
      const sy = (h[3] * x + h[4] * y + h[5]) / z;
      const o = (y * ancho + x) * 4;
      if (sx < 0 || sy < 0 || sx > W - 1 || sy > H - 1) { dst[o] = dst[o + 1] = dst[o + 2] = 255; dst[o + 3] = 255; continue; }
      // Interpolación bilineal.
      const x0 = sx | 0; const y0 = sy | 0;
      const x1 = Math.min(x0 + 1, W - 1); const y1 = Math.min(y0 + 1, H - 1);
      const fx = sx - x0; const fy = sy - y0;
      const i00 = (y0 * W + x0) * 4; const i10 = (y0 * W + x1) * 4; const i01 = (y1 * W + x0) * 4; const i11 = (y1 * W + x1) * 4;
      for (let c = 0; c < 3; c += 1) {
        const a = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * fx;
        const b = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * fx;
        dst[o + c] = a + (b - a) * fy;
      }
      dst[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

export const FILTROS = [
  { id: 'escaner', nombre: 'Escáner (B/N)' },
  { id: 'color', nombre: 'Color' },
  { id: 'gris', nombre: 'Gris' },
  { id: 'original', nombre: 'Original' },
];

/** Iluminación de fondo (versión muy suavizada de la imagen en gris), del mismo tamaño. */
function fondo(canvas) {
  const w = canvas.width; const h = canvas.height;
  const chico = document.createElement('canvas');
  const k = 64 / Math.max(w, h);
  chico.width = Math.max(4, Math.round(w * k)); chico.height = Math.max(4, Math.round(h * k));
  const cctx = chico.getContext('2d');
  cctx.drawImage(canvas, 0, 0, chico.width, chico.height);
  // "Cierre" claro: el máximo local quita el texto oscuro y deja el papel.
  const d = cctx.getImageData(0, 0, chico.width, chico.height);
  const g = new Uint8ClampedArray(chico.width * chico.height);
  for (let i = 0, p = 0; i < g.length; i += 1, p += 4) g[i] = d.data[p] * 0.299 + d.data[p + 1] * 0.587 + d.data[p + 2] * 0.114;
  const m = new Uint8ClampedArray(g.length);
  const R = 2;
  for (let y = 0; y < chico.height; y += 1) {
    for (let x = 0; x < chico.width; x += 1) {
      let mx = 0;
      for (let dy = -R; dy <= R; dy += 1) {
        const yy = Math.min(chico.height - 1, Math.max(0, y + dy));
        for (let dx = -R; dx <= R; dx += 1) {
          const xx = Math.min(chico.width - 1, Math.max(0, x + dx));
          const v = g[yy * chico.width + xx];
          if (v > mx) mx = v;
        }
      }
      m[y * chico.width + x] = mx;
    }
  }
  for (let i = 0, p = 0; i < m.length; i += 1, p += 4) { d.data[p] = d.data[p + 1] = d.data[p + 2] = m[i]; d.data[p + 3] = 255; }
  cctx.putImageData(d, 0, 0);
  const grande = document.createElement('canvas');
  grande.width = w; grande.height = h;
  const gctx = grande.getContext('2d');
  gctx.imageSmoothingEnabled = true;
  gctx.imageSmoothingQuality = 'high';
  gctx.filter = 'blur(6px)';
  gctx.drawImage(chico, 0, 0, w, h);
  return gctx.getImageData(0, 0, w, h).data;
}

/** Aplica el filtro elegido. Devuelve un canvas nuevo. */
export function aplicarFiltro(canvas, filtro) {
  if (filtro === 'original') return canvas;
  const w = canvas.width; const h = canvas.height;
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const bg = fondo(canvas);
  for (let p = 0; p < d.length; p += 4) {
    const b = Math.max(40, bg[p]);
    if (filtro === 'color') {
      // Divide por la iluminación: papel blanco parejo, colores de la tinta se mantienen.
      for (let c = 0; c < 3; c += 1) {
        let v = (d[p + c] / b) * 255;
        v = (v - 30) * (255 / 205); // un poco más de contraste
        d[p + c] = v;
      }
    } else {
      const g = d[p] * 0.299 + d[p + 1] * 0.587 + d[p + 2] * 0.114;
      let v = (g / b) * 255;
      if (filtro === 'escaner') {
        // Curva fuerte: el papel queda blanco y el texto negro, sin perder trazos finos.
        v = (v - 150) * (255 / 80);
        v = v < 0 ? 0 : v > 255 ? 255 : v;
        v = 255 * Math.pow(v / 255, 1.3);
      } else {
        v = (v - 40) * (255 / 215);
      }
      d[p] = d[p + 1] = d[p + 2] = v;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/** Procesa una página completa: gira, endereza y filtra. Devuelve un blob JPEG. */
export async function procesarPagina(original, { esquinas, filtro = 'escaner', giro = 0 }) {
  const base = await cargarImagen(original);
  const recta = enderezar(base, esquinas);
  const girada = girar(recta, giro);
  const final = aplicarFiltro(girada, filtro);
  const calidad = filtro === 'escaner' || filtro === 'gris' ? 0.8 : 0.85;
  const blob = await new Promise((r) => final.toBlob(r, 'image/jpeg', calidad));
  return { blob, ancho: final.width, alto: final.height };
}
