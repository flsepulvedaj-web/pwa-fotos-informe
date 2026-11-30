// Leer y escribir archivos .zip (un .docx es un .zip) en el navegador, sin
// librerías. Lee entradas "stored" y "deflate"; escribe "stored" (sin comprimir),
// que Word abre sin problemas.

const u16 = (v, o) => v.getUint16(o, true);
const u32 = (v, o) => v.getUint32(o, true);

/** Devuelve un Map nombre → Uint8Array con todas las entradas del zip. */
export async function leerZip(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (u32(view, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('El archivo no es un .zip/.docx válido.');
  const total = u16(view, eocd + 10);
  let p = u32(view, eocd + 16);
  const salida = new Map();
  for (let n = 0; n < total; n++) {
    if (u32(view, p) !== 0x02014b50) break;
    const metodo = u16(view, p + 10);
    const tamComprimido = u32(view, p + 20);
    const largoNombre = u16(view, p + 28);
    const largoExtra = u16(view, p + 30);
    const largoComentario = u16(view, p + 32);
    const local = u32(view, p + 42);
    const nombre = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + largoNombre));
    const inicio = local + 30 + u16(view, local + 26) + u16(view, local + 28);
    const datos = bytes.subarray(inicio, inicio + tamComprimido);
    if (!nombre.endsWith('/')) {
      if (metodo === 0) salida.set(nombre, datos.slice());
      else if (metodo === 8) {
        const flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        salida.set(nombre, new Uint8Array(await new Response(flujo).arrayBuffer()));
      } else throw new Error(`Compresión no soportada en ${nombre}.`);
    }
    p += 46 + largoNombre + largoExtra + largoComentario;
  }
  return salida;
}

let tablaCrc = null;
function crc32(datos) {
  if (!tablaCrc) {
    tablaCrc = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      tablaCrc[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < datos.length; i++) crc = tablaCrc[(crc ^ datos[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Arma un zip (sin comprimir) desde un Map nombre → Uint8Array | string. Devuelve un Uint8Array. */
export function escribirZip(entradas) {
  const cod = new TextEncoder();
  const partes = [];
  const central = [];
  let offset = 0;
  // Fecha fija (1-1-2026): no importa para Word y deja el archivo reproducible.
  const hora = 0;
  const fecha = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const [nombre, contenido] of entradas) {
    const datos = typeof contenido === 'string' ? cod.encode(contenido) : contenido;
    const nombreBytes = cod.encode(nombre);
    const crc = crc32(datos);
    const cab = new DataView(new ArrayBuffer(30));
    cab.setUint32(0, 0x04034b50, true);
    cab.setUint16(4, 20, true);
    cab.setUint16(6, 0x0800, true); // nombres en UTF-8
    cab.setUint16(8, 0, true); // stored
    cab.setUint16(10, hora, true);
    cab.setUint16(12, fecha, true);
    cab.setUint32(14, crc, true);
    cab.setUint32(18, datos.length, true);
    cab.setUint32(22, datos.length, true);
    cab.setUint16(26, nombreBytes.length, true);
    cab.setUint16(28, 0, true);
    partes.push(new Uint8Array(cab.buffer), nombreBytes, datos);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, hora, true);
    cen.setUint16(14, fecha, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, datos.length, true);
    cen.setUint32(24, datos.length, true);
    cen.setUint16(28, nombreBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nombreBytes);
    offset += 30 + nombreBytes.length + datos.length;
  }
  const tamCentral = central.reduce((s, b) => s + b.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true);
  fin.setUint16(8, entradas.size, true);
  fin.setUint16(10, entradas.size, true);
  fin.setUint32(12, tamCentral, true);
  fin.setUint32(16, offset, true);
  const todo = [...partes, ...central, new Uint8Array(fin.buffer)];
  const salida = new Uint8Array(todo.reduce((s, b) => s + b.length, 0));
  let i = 0;
  for (const b of todo) { salida.set(b, i); i += b.length; }
  return salida;
}
