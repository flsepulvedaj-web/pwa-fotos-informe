export function uuid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function formatDate(timestamp) {
  const d = new Date(timestamp);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function dataURLToBlob(dataURL) {
  return fetch(dataURL).then((res) => res.blob());
}

export function canvasToBlob(canvas, type = 'image/jpeg', quality = 0.9) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Reduce una foto importada (ej. de la galería, tomada con la cámara nativa
 * del teléfono en resolución completa) a un tamaño liviano, para que los
 * informes de 200+ fotos no pesen kilos. Mantiene la orientación EXIF
 * correcta dibujándola en un canvas (el navegador ya la rota solo al
 * decodificarla ahí). No agranda fotos que ya sean chicas.
 */
export function downscaleImageBlob(blob, maxDim = 1600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale);
      const h = Math.round(img.naturalHeight * scale);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      canvas.getContext('2d').drawImage(img, 0, 0, w, h);
      canvasToBlob(canvas, 'image/jpeg', quality).then(resolve);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer la imagen'));
    };
    img.src = url;
  });
}

/**
 * Rota una foto 90° (izquierda o derecha) y devuelve el blob resultante —
 * para el botón "Rotar" manual: la corrección automática de la cámara (ver
 * cameraView.js) depende de sensores del teléfono que no siempre están
 * disponibles (ej. con la rotación automática del sistema desactivada, algo
 * bastante común), así que esto es el respaldo que SIEMPRE funciona, sin
 * depender de nada del teléfono.
 */
export function rotateImageBlob(blob, direction = 'right', quality = 0.9) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const canvas = document.createElement('canvas');
      canvas.width = h;
      canvas.height = w;
      const ctx = canvas.getContext('2d');
      if (direction === 'right') {
        ctx.translate(canvas.width, 0);
        ctx.rotate(Math.PI / 2);
      } else {
        ctx.translate(0, canvas.height);
        ctx.rotate(-Math.PI / 2);
      }
      ctx.drawImage(img, 0, 0, w, h);
      canvasToBlob(canvas, 'image/jpeg', quality).then(resolve);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo leer la imagen'));
    };
    img.src = url;
  });
}

export function escapeHTML(str) {
  const div = document.createElement('div');
  div.textContent = str ?? '';
  return div.innerHTML;
}

/**
 * Modal genérico con uno o más campos de texto.
 * fields: [{ name, label, placeholder, value, type: 'text'|'textarea'|'select'|'date'|'number'|'email', options (solo select: [{value,label}]), maxlength }]
 * Devuelve un objeto { [name]: value } al confirmar, o null si se cancela.
 */
export function promptDialog({ title, fields, confirmLabel = 'Guardar', cancelLabel = 'Cancelar' }) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';

    const fieldsHTML = fields
      .map((f, i) => {
        const id = `field-${i}`;
        const label = `<label for="${id}">${escapeHTML(f.label)}</label>`;
        if (f.type === 'textarea') {
          return `${label}<textarea id="${id}" placeholder="${escapeHTML(f.placeholder || '')}" maxlength="${f.maxlength || 500}">${escapeHTML(f.value || '')}</textarea>`;
        }
        if (f.type === 'select') {
          const options = (f.options || [])
            .map((o) => `<option value="${escapeHTML(o.value)}" ${o.value === f.value ? 'selected' : ''}>${escapeHTML(o.label)}</option>`)
            .join('');
          return `${label}<select id="${id}">${options}</select>`;
        }
        // 'date', 'number' y 'email' usan el input nativo del teléfono.
        const inputType = ['date', 'number', 'email'].includes(f.type) ? f.type : 'text';
        return `${label}<input id="${id}" type="${inputType}" placeholder="${escapeHTML(f.placeholder || '')}" value="${escapeHTML(f.value || '')}" maxlength="${f.maxlength || 100}" />`;
      })
      .join('');

    overlay.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true">
        <h2>${escapeHTML(title)}</h2>
        <form class="modal-form">
          ${fieldsHTML}
          <div class="modal-actions">
            <button type="button" class="btn btn-secondary" data-action="cancel">${escapeHTML(cancelLabel)}</button>
            <button type="submit" class="btn btn-primary" data-action="confirm">${escapeHTML(confirmLabel)}</button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(overlay);

    const form = overlay.querySelector('.modal-form');
    const firstInput = overlay.querySelector('input, textarea');
    if (firstInput) firstInput.focus();

    function cleanup() {
      overlay.remove();
    }

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        cleanup();
        resolve(null);
      }
    });

    overlay.querySelector('[data-action="cancel"]').addEventListener('click', () => {
      cleanup();
      resolve(null);
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = {};
      fields.forEach((f, i) => {
        values[f.name] = overlay.querySelector(`#field-${i}`).value.trim();
      });
      cleanup();
      resolve(values);
    });
  });
}

export function confirmDialog(message, confirmLabel = 'Eliminar') {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal" role="alertdialog" aria-modal="true">
        <p class="modal-message${/[\r\n]/.test(message) ? ' modal-message-lines' : ''}">${escapeHTML(message)}</p>
        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-action="cancel">Cancelar</button>
          <button type="button" class="btn ${/eliminar|borrar|reiniciar|quitar|restablecer/i.test(confirmLabel) ? 'btn-danger' : 'btn-primary'}" data-action="confirm">${escapeHTML(confirmLabel)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    function cleanup(result) {
      overlay.remove();
      resolve(result);
    }

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) cleanup(false);
    });
    overlay.querySelector('[data-action="cancel"]').addEventListener('click', () => cleanup(false));
    overlay.querySelector('[data-action="confirm"]').addEventListener('click', () => cleanup(true));
  });
}

/**
 * Muestra una foto en grande (pantalla completa, con fondo oscuro) al
 * tocarla en cualquier grilla de miniaturas de la app — antes la única
 * forma de ver una foto en tamaño real era entrar a la carpeta de Drive.
 * Reusable: no depende de ningún módulo en particular, solo necesita la
 * URL de la imagen (un object URL, típicamente).
 */
export function openPhotoLightbox(url) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay photo-lightbox-overlay';
  overlay.innerHTML = `
    <button type="button" class="photo-lightbox-close" aria-label="Cerrar">✕</button>
    <img src="${url}" alt="Foto" class="photo-lightbox-img" />
  `;
  document.body.appendChild(overlay);

  function cleanup() {
    overlay.remove();
  }
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('.photo-lightbox-close')) cleanup();
  });
}

/**
 * ¿"a" y "b" son nombres de obra parecidos? Compara por PALABRAS en común,
 * no por texto exacto — así detecta cosas como "589 loncoche" vs "File 589
 * Loncoche" (mismas palabras clave, distinto orden/mayúsculas/alguna
 * palabra de más o de menos), que fue justo el caso real que generó obras
 * duplicadas por error (alguien no vio la obra ya creada y tipeó el nombre
 * de nuevo, ligeramente distinto). Umbral: al menos el 60% de las palabras
 * del nombre más corto tienen que aparecer también en el más largo.
 */
export function areObraNamesSimilar(a, b) {
  const tokenize = (s) => new Set(s.toLowerCase().trim().split(/\s+/).filter(Boolean));
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (!ta.size || !tb.size) return false;
  const [smaller, larger] = ta.size <= tb.size ? [ta, tb] : [tb, ta];
  let overlap = 0;
  for (const t of smaller) if (larger.has(t)) overlap++;
  return overlap / smaller.size >= 0.6;
}

/** Primera obra existente "parecida" a `name`, o null. */
export function findSimilarObra(name, obras) {
  return obras.find((o) => areObraNamesSimilar(o.name, name)) || null;
}

/** `n` elementos al azar de `arr`, sin repetir — o el arreglo completo
 * (en su propio orden al azar) si tiene `n` o menos. Fisher-Yates parcial:
 * no hace falta mezclar el resto del arreglo, solo hasta juntar `n`. */
export function sampleRandom(arr, n) {
  const copy = [...arr];
  const count = Math.min(n, copy.length);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(Math.random() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

export function toast(message) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = message;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('visible'));
  setTimeout(() => {
    el.classList.remove('visible');
    setTimeout(() => el.remove(), 300);
  }, 2200);
}
