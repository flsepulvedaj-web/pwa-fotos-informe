const CACHE_VERSION = 'v194';
const CACHE_NAME = `fotos-informe-shell-${CACHE_VERSION}`;

const APP_SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/styles.css',
  './js/app.js',
  './js/db.js',
  './js/router.js',
  './js/utils.js',
  './js/pdfExport.js',
  './js/protocolPdfExport.js',
  './js/signaturePad.js',
  './js/reportFormats.js',
  './js/protocolTemplates.js',
  './js/aiAvance.js',
  './js/qcDates.js',
  './js/qcStore.js',
  './js/qcTemplates.js',
  './js/qcPlanParser.js',
  './js/qcSync.js',
  './js/qcEntregas.js',
  './js/qcObservaciones.js',
  './js/qcFirma.js',
  './js/qcExport.js',
  './js/qcInformePdf.js',
  './js/aiPhotoReport.js',
  './js/controlChecklistTemplates.js',
  './js/controlScheduleParser.js',
  './js/controlDashboard.js',
  './js/checklistItems.js',
  './js/controlSync.js',
  './js/costosDashboard.js',
  './js/costosSync.js',
  './js/rdiDashboard.js',
  './js/rdiSync.js',
  './js/directorioSync.js',
  './js/informeSemanalPdfExport.js',
  './js/controlReset.js',
  './js/driveLinkSection.js',
  './js/mppBackend.js',
  './js/costosPresupuestoParser.js',
  './js/costosEstadoPagoParser.js',
  './js/ganttChart.js',
  './js/checklistPdfExport.js',
  './js/permissions.js',
  './js/phoneTilt.js',
  './js/obraSync.js',
  './js/tasacionExcelParser.js',
  './js/osm.js',
  './js/tasacionMarket.js',
  './js/tasacionRender.js',
  './js/tasacionUF.js',
  './js/tasacionSync.js',
  './templates/tasacion-template.html',
  './js/googleDrive.js',
  './js/sync.js',
  './js/views/homeView.js',
  './js/views/foldersView.js',
  './js/views/cameraView.js',
  './js/views/photoView.js',
  './js/views/allPhotosView.js',
  './js/views/qcHomeView.js',
  './js/views/qcProjectView.js',
  './js/views/qcObservacionesView.js',
  './js/views/qcFirmaView.js',
  './js/views/reunionesView.js',
  './js/reunionGrabadora.js',
  './js/reunionSync.js',
  './js/reunionTranscriptor.js',
  './js/reunionFlotante.js',
  './js/reunionTranscripcionSubida.js',
  './js/reunionMinuta.js',
  './js/minutaWord.js',
  './js/zipArchivos.js',
  './plantillas/minuta-len.docx',
  './js/views/exportView.js',
  './js/views/protocolHomeView.js',
  './js/views/protocolObraView.js',
  './js/views/protocolFormView.js',
  './js/views/protocolDraftsView.js',
  './js/views/controlHomeView.js',
  './js/views/controlObraView.js',
  './js/views/controlSSMAView.js',
  './js/views/controlChecklistView.js',
  './js/views/checklistCameraView.js',
  './js/views/controlAvanceView.js',
  './js/views/costosObraView.js',
  './js/views/rdiObraView.js',
  './js/views/subcontratosView.js',
  './js/views/organismosView.js',
  './js/views/informeSemanalObraView.js',
  './js/views/informeSemanalFormView.js',
  './js/views/costosContratoView.js',
  './js/views/costosModificacionesView.js',
  './js/views/costosFacturacionView.js',
  './js/views/costosReembolsosView.js',
  './js/views/permissionsAdminView.js',
  './js/views/bancoHomeView.js',
  './js/views/proyectosHomeView.js',
  './js/views/tasacionHomeView.js',
  './js/views/informeTecnicoView.js',
  './js/informeTecnicoDocs.js',
  './js/informeTecnicoExcel.js',
  './js/informeTecnicoIA.js',
  './js/informeTecnicoAdelanto.js',
  './js/views/informeAdelantoView.js',
  './js/informeTecnicoHojas.js',
  './js/informeTecnicoImagenes.js',
  './js/escanerProceso.js',
  './js/views/escanerView.js',
  './js/views/tasacionEstudioView.js',
  './vendor/jspdf.umd.min.js',
  './vendor/xlsx.full.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/watermark-logo.png',
  './icons/logo-len-blanco.png',
  './icons/logo-vizor-v.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        // `cache: 'reload'` salta la copia que guarda el navegador (GitHub Pages
        // la deja 10 minutos): sin esto una versión nueva podía quedar con
        // archivos viejos adentro.
        Promise.all(
          APP_SHELL.map(async (url) => {
            const res = await fetch(new Request(url, { cache: 'reload' }));
            if (!res.ok) throw new Error(`No se pudo descargar ${url}`);
            await cache.put(url, res);
          })
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET' || !request.url.startsWith(self.location.origin)) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;

      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => {
          if (request.mode === 'navigate') {
            return caches.match('./index.html');
          }
          return Response.error();
        });
    })
  );
});
