import { getSignedInEmail } from '../googleDrive.js';
import { modulesForEmail, getCachedPermissions } from '../permissions.js';
import { navigate } from '../router.js';

/**
 * Macro módulo "Banco": agrupa Avance de obra (el ex-módulo "Proyectos",
 * renombrado) + los futuros Informes técnicos y Research.
 */
export async function renderBancoHomeView(container) {
  const email = await getSignedInEmail();
  const allowed = modulesForEmail(email, getCachedPermissions());

  const fotosOk = allowed.includes('fotos');
  const estudioMercadoOk = allowed.includes('estudio-mercado');
  const informesOk = allowed.includes('informes-tecnicos');
  const escanerOk = allowed.includes('escaner');
  const sections = [
    { id: 'fotos', route: fotosOk ? '/fotos' : null, icon: '📷', title: 'Avance de obra', desc: 'Fotos de obra → informe PDF', ready: fotosOk },
    { id: 'estudio-mercado', route: estudioMercadoOk ? '/banco/estudio-mercado' : null, icon: '📊', title: 'Estudio de mercado', desc: 'Defensa de tasación por tipología', ready: estudioMercadoOk },
    { id: 'informes-tecnicos', route: informesOk ? '/banco/informes-tecnicos' : null, icon: '📄', title: 'Informes técnicos', desc: 'IT del banco desde la carpeta del proyecto', ready: informesOk },
    { id: 'escaner', route: escanerOk ? '/banco/escaner' : null, icon: '🖨️', title: 'Escáner', desc: 'Fotos de documentos → PDF escaneado', ready: escanerOk },
    { id: 'research', route: null, icon: '🔬', title: 'Research', desc: 'Próximamente', ready: false },
  ];

  container.innerHTML = `
    <header class="app-header">
      <button class="icon-btn" id="btn-back-home" title="Volver al inicio">←</button>
      <span class="header-title">Banco</span>
    </header>
    <main class="view-content">
      <section class="control-section-grid">
        ${sections.map((s) => `
          <button type="button" class="module-card control-section-card${s.ready ? '' : ' control-section-soon'}" data-route="${s.route || ''}">
            <span class="module-icon">${s.icon}</span>
            <span class="module-title">${s.title}</span>
            <span class="module-desc">${s.ready ? s.desc : 'Próximamente'}</span>
          </button>
        `).join('')}
      </section>
    </main>
  `;

  container.querySelector('#btn-back-home').addEventListener('click', () => navigate('/'));

  container.querySelectorAll('.control-section-card').forEach((card) => {
    card.addEventListener('click', () => {
      if (card.dataset.route) navigate(card.dataset.route);
      // Los "Próximamente" no tienen ruta — no hacen nada al tocarlos.
    });
  });
}
