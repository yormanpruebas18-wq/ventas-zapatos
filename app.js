const SUPABASE_URL = 'https://dilvqaitpmdzbdtttvud.supabase.co';
const SUPABASE_KEY = 'sb_publishable_mj6X0zefPnhlqEHfh09Y3w_TX4h6WFs';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

if (window.ChartDataLabels) {
  Chart.register(ChartDataLabels);
}

let perfilActual = null;
let catalogoLista = [];
let publicacionesLista = [];
let cierresLista = [];
let logsErrores = [];
let logsOk = [];
let charts = {};
let canalRealtime = null;
let canalPresencia = null;
let recargaRealtimePendiente = null;

document.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  const hoy = new Date().toISOString().split('T')[0];
  document.getElementById('pub-fecha').value = hoy;
  document.getElementById('cie-fecha').value = hoy;

  activarFormatoMiles();
  agregarFilaDetalle();

  // Escuchar si el usuario entra desde un enlace de recuperación de contraseña por correo
  db.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      document.getElementById('auth-screen').style.display = 'flex';
      document.getElementById('app-shell').style.display = 'none';
      document.getElementById('form-login').style.display = 'none';
      document.getElementById('form-recuperar').style.display = 'none';
      document.getElementById('form-nueva-clave').style.display = 'block';
    }
  });

  // Verificar si ya hay sesión activa
  const { data: { session } } = await db.auth.getSession();
  if (session && session.user) {
    await cargarPerfilYEntrar(session.user.id);
  }
});

// Normalizar clave corta ('123' -> '123456') para cumplir mínimo 6 caracteres de Supabase
function normalizarClave(rawPass) {
  return rawPass === '123' ? '123456' : rawPass.padEnd(6, '0');
}

// LOGIN
document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const userInput = document.getElementById('login-usuario').value.trim().toLowerCase();
  const passInput = document.getElementById('login-pass').value.trim();
  const msg = document.getElementById('login-msg');
  const btn = document.getElementById('btn-login');

  msg.className = 'auth-msg';
  msg.textContent = 'Verificando credenciales...';
  btn.disabled = true;

  try {
    // 1. Buscar correo asociado al usuario corto ('yorman' o 'juan')
    const { data: perfil, error: errPerfil } = await db
      .from('perfiles_usuarios')
      .select('*')
      .eq('usuario', userInput)
      .single();

    if (errPerfil || !perfil) {
      msg.className = 'auth-msg err';
      msg.textContent = 'Usuario no válido. Usa "yorman" o "juan".';
      return;
    }

    // 2. Iniciar sesión con Supabase Auth
    const { data: authData, error: errAuth } = await db.auth.signInWithPassword({
      email: perfil.correo,
      password: normalizarClave(passInput)
    });

    if (errAuth) {
      msg.className = 'auth-msg err';
      msg.textContent = 'Contraseña incorrecta.';
      return;
    }

    perfilActual = perfil;
    entrarAlSistema();
  } finally {
    btn.disabled = false;
  }
});

async function cargarPerfilYEntrar(userId) {
  const { data: perfil } = await db
    .from('perfiles_usuarios')
    .select('*')
    .eq('id', userId)
    .single();

  if (perfil) {
    perfilActual = perfil;
    entrarAlSistema();
  }
}

function entrarAlSistema() {
  document.getElementById('auth-screen').style.display = 'none';
  document.getElementById('app-shell').style.display = 'flex';
  document.getElementById('usuario-activo-label').textContent = perfilActual.nombre_completo;

  // Preseleccionar al usuario logueado en los formularios
  document.getElementById('pub-responsable').value = perfilActual.nombre_completo;
  document.getElementById('cie-responsable').value = perfilActual.nombre_completo;

  lucide.createIcons();
  registrarLogOk('AUTH', `Sesión iniciada por ${perfilActual.nombre_completo}.`);
  actualizarPresenciaEquipo();
  activarRealtime();
  activarPresencia();
  cargarTodo();
}

function activarRealtime() {
  if (canalRealtime) return;

  let canal = db.channel('cambios-en-vivo');
  ['catalogo', 'publicaciones', 'cierres_diarios'].forEach(tabla => {
    canal = canal.on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: tabla
    }, payload => {
      registrarLogOk('REALTIME', `${payload.eventType} en ${payload.table}; sincronizando datos.`);
      clearTimeout(recargaRealtimePendiente);
      recargaRealtimePendiente = setTimeout(() => {
        cargarTodo().catch(error => registrarLogError('REALTIME', 'No se pudieron sincronizar los datos', error.message));
      }, 120);
    });
  });

  canalRealtime = canal.subscribe(status => {
    if (status === 'SUBSCRIBED') registrarLogOk('REALTIME', 'Suscripción a cambios en vivo activa.');
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      registrarLogError('REALTIME', 'No se pudo conectar al canal de cambios', status);
    }
  });
}

function actualizarPresenciaEquipo(estado = {}) {
  const presentes = Object.values(estado).flat();
  document.querySelectorAll('[data-presence-user]').forEach(elemento => {
    const usuario = elemento.dataset.presenceUser.toLowerCase();
    const nombre = elemento.dataset.presenceName.toLowerCase();
    const enLinea = presentes.some(presencia =>
      String(presencia.usuario || '').toLowerCase() === usuario ||
      String(presencia.nombre_completo || '').toLowerCase() === nombre
    );

    elemento.classList.toggle('online', enLinea);
    elemento.classList.toggle('offline', !enLinea);
    elemento.querySelector('.presence-status').textContent = enLinea ? 'En línea' : 'Desconectado';
  });
}

function activarPresencia() {
  if (!perfilActual || canalPresencia) return;

  const canal = db.channel('sala-equipo', {
    config: { presence: { key: perfilActual.nombre_completo } }
  });
  canalPresencia = canal;

  canal
    .on('presence', { event: 'sync' }, () => actualizarPresenciaEquipo(canal.presenceState()))
    .on('presence', { event: 'join' }, () => actualizarPresenciaEquipo(canal.presenceState()))
    .on('presence', { event: 'leave' }, () => actualizarPresenciaEquipo(canal.presenceState()))
    .subscribe(async status => {
      if (status === 'SUBSCRIBED' && perfilActual) {
        const resultado = await canal.track({
          usuario: perfilActual.usuario,
          nombre_completo: perfilActual.nombre_completo
        });
        if (resultado !== 'ok') registrarLogError('PRESENCE', 'No se pudo publicar la presencia', resultado);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        registrarLogError('PRESENCE', 'No se pudo conectar al canal del equipo', status);
      }
    });
}

async function detenerCanalesTiempoReal() {
  clearTimeout(recargaRealtimePendiente);
  recargaRealtimePendiente = null;
  const canales = [canalRealtime, canalPresencia].filter(Boolean);
  canalRealtime = null;
  canalPresencia = null;
  await Promise.allSettled(canales.map(canal => db.removeChannel(canal)));
  actualizarPresenciaEquipo();
}

async function cerrarSesion() {
  await detenerCanalesTiempoReal();
  await db.auth.signOut();
  perfilActual = null;
  document.getElementById('app-shell').style.display = 'none';
  document.getElementById('auth-screen').style.display = 'flex';
  document.getElementById('login-pass').value = '';
  document.getElementById('login-msg').textContent = '';
}

// RECUPERACIÓN Y CAMBIO DE CONTRASEÑA POR CORREO
function mostrarRecuperacion() {
  document.getElementById('form-login').style.display = 'none';
  document.getElementById('form-recuperar').style.display = 'block';
  document.getElementById('rec-msg').textContent = '';
}

function volverLogin() {
  document.getElementById('form-recuperar').style.display = 'none';
  document.getElementById('form-nueva-clave').style.display = 'none';
  document.getElementById('form-login').style.display = 'block';
}

document.getElementById('form-recuperar').addEventListener('submit', async (e) => {
  e.preventDefault();
  const userInput = document.getElementById('rec-usuario').value.trim().toLowerCase();
  const msg = document.getElementById('rec-msg');

  const { data: perfil } = await db
    .from('perfiles_usuarios')
    .select('*')
    .eq('usuario', userInput)
    .single();

  if (!perfil) {
    msg.className = 'auth-msg err';
    msg.textContent = 'Usuario no encontrado. Escribe "yorman" o "juan".';
    return;
  }

  const { error } = await db.auth.resetPasswordForEmail(perfil.correo, {
    redirectTo: window.location.origin + window.location.pathname
  });

  if (error) {
    msg.className = 'auth-msg err';
    msg.textContent = 'Error enviando correo: ' + error.message;
  } else {
    msg.className = 'auth-msg ok';
    msg.textContent = `Enlace enviado a ${perfil.correo}. Revisa tu bandeja o spam.`;
  }
});

document.getElementById('form-nueva-clave').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nuevaRaw = document.getElementById('nueva-clave-input').value.trim();
  const msg = document.getElementById('nueva-msg');

  if (nuevaRaw.length < 3) {
    msg.className = 'auth-msg err';
    msg.textContent = 'Mínimo 3 caracteres.';
    return;
  }

  const { error } = await db.auth.updateUser({ password: normalizarClave(nuevaRaw) });
  if (error) {
    msg.className = 'auth-msg err';
    msg.textContent = 'Error al actualizar: ' + error.message;
  } else {
    msg.className = 'auth-msg ok';
    msg.textContent = 'Contraseña actualizada. Ya puedes ingresar.';
    setTimeout(() => volverLogin(), 1500);
  }
});

// FORMATO DE MILES
function activarFormatoMiles() {
  document.querySelectorAll('.input-money').forEach(input => {
    input.addEventListener('input', (e) => {
      const limpio = e.target.value.replace(/\D/g, '');
      e.target.value = limpio ? parseInt(limpio, 10).toLocaleString('es-CO') : '';
    });
  });
}

function leerNumeroLimpio(id) {
  const val = document.getElementById(id).value.replace(/\./g, '').replace(/\D/g, '');
  return val ? parseFloat(val) : 0;
}

// CONSOLA CMD
function horaActual() {
  return new Date().toLocaleTimeString('es-CO', { hour12: false });
}

function registrarLogError(modulo, mensaje, detalle = '') {
  const linea = `[${horaActual()}] [ERROR] [${modulo}] ${mensaje} ${detalle ? '| ' + detalle : ''}`;
  logsErrores.unshift(linea);
  document.getElementById('badge-err').textContent = logsErrores.length;
  document.getElementById('consola-errores').innerHTML = logsErrores.map(l => `<div class="cmd-line err">${l}</div>`).join('');
}

function registrarLogOk(modulo, mensaje) {
  const linea = `[${horaActual()}] [OK] [${modulo}] ${mensaje}`;
  logsOk.unshift(linea);
  document.getElementById('badge-ok').textContent = logsOk.length;
  document.getElementById('consola-ok').innerHTML = logsOk.map(l => `<div class="cmd-line ok">${l}</div>`).join('');
}

function copiarLogs(tipo) {
  const texto = tipo === 'errores' ? logsErrores.join('\n') : logsOk.join('\n');
  navigator.clipboard.writeText(texto || 'Sin registros aún.');
  registrarLogOk('CLIPBOARD', `Logs de ${tipo} copiados.`);
}

// NAVEGACIÓN
function cambiarModulo(id, btn) {
  document.querySelectorAll('.modulo').forEach(m => m.classList.remove('active'));
  document.querySelectorAll('.menu-btn, .submenu-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('mod-' + id).classList.add('active');
  btn.classList.add('active');
}

function toggleSubmenu() {
  document.getElementById('submenu-cmd').classList.toggle('open');
}

// CARGA GENERAL
async function cargarTodo() {
  const resp = document.getElementById('filtro-responsable').value;
  const dias = parseInt(document.getElementById('filtro-periodo').value);
  const limite = new Date();
  limite.setDate(limite.getDate() - dias);
  const fechaStr = limite.toISOString().split('T')[0];

  const resCat = await db.from('catalogo').select('*').order('codigo', { ascending: true });
  if (resCat.error) registrarLogError('CATALOGO', 'Error leyendo catálogo', resCat.error.message);
  else {
    catalogoLista = resCat.data || [];
    filtrarCatalogoPorCodigo();
    actualizarDatalistCatalogo();
  }

  let qPub = db.from('publicaciones').select('*').order('created_at', { ascending: false });
  if (resp !== 'TODOS') qPub = qPub.eq('responsable', resp);
  const resPub = await qPub;
  if (resPub.error) registrarLogError('PUBLICACIONES', 'Error leyendo publicaciones', resPub.error.message);
  else {
    publicacionesLista = resPub.data || [];
    filtrarPublicaciones();
  }

  let qCie = db.from('cierres_diarios').select('*').gte('fecha', fechaStr).order('fecha', { ascending: true });
  if (resp !== 'TODOS') qCie = qCie.eq('responsable', resp);
  const resCie = await qCie;
  if (resCie.error) registrarLogError('CIERRES', 'Error leyendo cierres', resCie.error.message);
  else {
    cierresLista = resCie.data || [];
    renderizarCierres();
    actualizarDashboard();
  }
}

// DASHBOARD: 3 GRÁFICAS CON AIRE SUPERIOR Y ALERTA SEMANAL
function actualizarDashboard() {
  let msgs = 0, pares = 0, bruto = 0, ganancia = 0;
  const porFecha = {};

  cierresLista.forEach(c => {
    msgs += Number(c.total_mensajes || 0);
    pares += Number(c.total_pares || 0);
    bruto += Number(c.total_vendido || 0);
    ganancia += Number(c.ganancia_real || 0);

    if (!porFecha[c.fecha]) porFecha[c.fecha] = { msgs: 0, pares: 0, bruto: 0, ganancia: 0 };
    porFecha[c.fecha].msgs += Number(c.total_mensajes || 0);
    porFecha[c.fecha].pares += Number(c.total_pares || 0);
    porFecha[c.fecha].bruto += Number(c.total_vendido || 0);
    porFecha[c.fecha].ganancia += Number(c.ganancia_real || 0);
  });

  document.getElementById('kpi-mensajes').textContent = msgs.toLocaleString('es-CO');
  document.getElementById('kpi-ventas').textContent = pares.toLocaleString('es-CO');
  document.getElementById('kpi-bruto').textContent = '$' + bruto.toLocaleString('es-CO');
  document.getElementById('kpi-ganancia').textContent = '$' + ganancia.toLocaleString('es-CO');

  const fechas = Object.keys(porFecha).sort();

  // Gráfica 1 Unificada: Mensajes vs Pares Vendidos
  crearGrafica('chartActividad', fechas, [
    { label: 'Mensajes Recibidos', data: fechas.map(f => porFecha[f].msgs), backgroundColor: '#6D8F87', borderRadius: 6 },
    { label: 'Pares Vendidos', data: fechas.map(f => porFecha[f].pares), backgroundColor: '#D4B483', borderRadius: 6 }
  ], false);

  // Gráfica 2: Ventas vs Ganancia Real
  crearGrafica('chartDinero', fechas, [
    { label: 'Venta Total ($)', data: fechas.map(f => porFecha[f].bruto), backgroundColor: '#A9D6C5', borderRadius: 6 },
    { label: 'Ganancia Real ($)', data: fechas.map(f => porFecha[f].ganancia), backgroundColor: '#6D8F87', borderRadius: 6 }
  ], true);

  // Gráfica 3: Ritmo Semanal de Publicación y Alerta Crítica
  calcularRitmoPublicaciones();
}

function calcularRitmoPublicaciones() {
  const hoy = new Date();
  const hace7 = new Date();
  hace7.setDate(hoy.getDate() - 7);
  const hace14 = new Date();
  hace14.setDate(hoy.getDate() - 14);

  let semanaActual = 0;
  let semanaAnterior = 0;

  publicacionesLista.forEach(p => {
    const f = new Date(p.fecha_publicacion + 'T00:00:00');
    if (f >= hace7 && f <= hoy) semanaActual++;
    else if (f >= hace14 && f < hace7) semanaAnterior++;
  });

  const banner = document.getElementById('alerta-ritmo');
  if (semanaActual < semanaAnterior) {
    const dif = semanaAnterior - semanaActual;
    banner.className = 'ritmo-banner ritmo-critico';
    banner.textContent = `ALERTA CRÍTICA: Bajaron ${dif} pub(s) frente a la semana pasada (${semanaActual} vs ${semanaAnterior}). ¡Aumentar actividad!`;
  } else if (semanaActual === 0 && semanaAnterior === 0) {
    banner.className = 'ritmo-banner ritmo-critico';
    banner.textContent = 'ALERTA CRÍTICA: 0 publicaciones registradas en los últimos 14 días.';
  } else {
    banner.className = 'ritmo-banner ritmo-ok';
    banner.textContent = `RITMO ÓPTIMO: ${semanaActual} pub(s) esta semana vs ${semanaAnterior} la semana anterior.`;
  }

  crearGrafica('chartRitmo', ['Semana Anterior', 'Esta Semana'], [
    {
      label: 'Publicaciones Subidas',
      data: [semanaAnterior, semanaActual],
      backgroundColor: ['#BFE7D2', semanaActual < semanaAnterior ? '#9B2C2C' : '#6D8F87'],
      borderRadius: 8
    }
  ], false);
}

function crearGrafica(canvasId, labels, datasets, esDinero) {
  const ctx = document.getElementById(canvasId).getContext('2d');
  if (charts[canvasId]) charts[canvasId].destroy();

  charts[canvasId] = new Chart(ctx, {
    type: 'bar',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'top',
          labels: {
            color: '#1C2926',
            font: { size: 11, weight: '600' },
            padding: 16
          }
        },
        datalabels: {
          anchor: 'end',
          align: 'top',
          offset: 4,
          color: '#1C2926',
          font: { weight: '700', size: 10 },
          formatter: (val) => {
            if (val === 0) return '';
            return esDinero ? '$' + Math.round(val / 1000) + 'k' : val;
          }
        },
        tooltip: {
          callbacks: {
            label: (ctx) => `${ctx.dataset.label}: ${esDinero ? '$' : ''}${ctx.parsed.y.toLocaleString('es-CO')}`
          }
        }
      },
      scales: {
        x: { ticks: { color: '#526661', font: { size: 10 } }, grid: { display: false } },
        y: {
          beginAtZero: true,
          grace: '28%', // Espacio superior extra para que el número nunca choque con la leyenda
          ticks: {
            color: '#526661',
            font: { size: 11, weight: '600' },
            precision: 0,
            callback: (value) => esDinero ? '$' + value.toLocaleString('es-CO') : value
          }
        }
      }
    }
  });
}

// COMPRESIÓN WEBP Y CATÁLOGO (CREAR, EDITAR Y ELIMINAR)
function validarMaxFotos(input) {
  if (input.files.length > 3) {
    alert('Máximo puedes seleccionar 3 imágenes por referencia.');
    input.value = '';
  }
}

function comprimirAWebP(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target.result;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_WIDTH = 600;
        const scale = MAX_WIDTH / img.width;
        canvas.width = img.width > MAX_WIDTH ? MAX_WIDTH : img.width;
        canvas.height = img.width > MAX_WIDTH ? img.height * scale : img.height;

        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => resolve(blob), 'image/webp', 0.68);
      };
    };
  });
}

function editarReferenciaCatalogo(id) {
  const item = catalogoLista.find(c => String(c.id) === String(id));
  if (!item) return;

  document.getElementById('cat-edit-id').value = item.id;
  document.getElementById('cat-codigo').value = item.codigo;
  document.getElementById('cat-modelo').value = item.modelo;
  document.getElementById('cat-costo').value = Number(item.costo).toLocaleString('es-CO');
  document.getElementById('cat-venta').value = Number(item.precio_venta).toLocaleString('es-CO');
  document.getElementById('cat-fotos').value = '';

  const titulo = document.getElementById('titulo-form-catalogo');
  if (titulo) titulo.innerHTML = `<i data-lucide="edit-3"></i> Editando: ${item.codigo}`;

  const btnGuardar = document.getElementById('btn-guardar-cat');
  btnGuardar.innerHTML = '<i data-lucide="check"></i> Actualizar Referencia';

  const btnCancelar = document.getElementById('btn-cancelar-edicion-cat');
  if (btnCancelar) btnCancelar.style.display = 'inline-flex';

  lucide.createIcons();
  document.getElementById('form-catalogo').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function cancelarEdicionCatalogo() {
  const form = document.getElementById('form-catalogo');
  form.reset();
  document.getElementById('cat-edit-id').value = '';

  const titulo = document.getElementById('titulo-form-catalogo');
  if (titulo) titulo.innerHTML = '<i data-lucide="plus-square"></i> Registrar Referencia';

  const btnGuardar = document.getElementById('btn-guardar-cat');
  btnGuardar.innerHTML = '<i data-lucide="save"></i> Guardar en Catálogo';

  const btnCancelar = document.getElementById('btn-cancelar-edicion-cat');
  if (btnCancelar) btnCancelar.style.display = 'none';

  lucide.createIcons();
}

async function eliminarReferenciaCatalogo(id, codigo) {
  const confirmar = confirm(`¿Seguro que deseas eliminar la referencia ${codigo} del catálogo?`);
  if (!confirmar) return;

  const { error } = await db.from('catalogo').delete().eq('id', id);
  if (error) {
    registrarLogError('CATALOGO', `Error eliminando ${codigo}`, error.message);
    alert('No se pudo eliminar la referencia: ' + error.message);
  } else {
    registrarLogOk('CATALOGO', `Referencia ${codigo} eliminada del catálogo.`);
    if (document.getElementById('cat-edit-id').value === String(id)) {
      cancelarEdicionCatalogo();
    }
    cargarTodo();
  }
}

document.getElementById('form-catalogo').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('btn-guardar-cat');
  const editId = document.getElementById('cat-edit-id').value.trim();
  btn.disabled = true;
  btn.textContent = editId ? 'Actualizando referencia...' : 'Comprimiendo y subiendo...';

  const codigo = document.getElementById('cat-codigo').value.trim().toUpperCase();
  const files = document.getElementById('cat-fotos').files;
  const urlsFotos = [];

  try {
    for (let i = 0; i < files.length; i++) {
      const blobWebp = await comprimirAWebP(files[i]);
      const nombreArchivo = `${codigo}_${Date.now()}_${i}.webp`;

      const { error: upErr } = await db.storage.from('zapatos-fotos').upload(nombreArchivo, blobWebp, {
        contentType: 'image/webp'
      });

      if (upErr) registrarLogError('STORAGE', `Error subiendo foto ${i + 1}`, upErr.message);
      else {
        const { data: pubUrl } = db.storage.from('zapatos-fotos').getPublicUrl(nombreArchivo);
        urlsFotos.push(pubUrl.publicUrl);
      }
    }

    if (editId) {
      const existente = catalogoLista.find(c => String(c.id) === String(editId));
      const imagenesFinales = urlsFotos.length > 0
        ? urlsFotos
        : (existente && Array.isArray(existente.imagenes) ? existente.imagenes : []);

      const datosActualizados = {
        codigo: codigo,
        modelo: document.getElementById('cat-modelo').value.trim(),
        costo: leerNumeroLimpio('cat-costo'),
        precio_venta: leerNumeroLimpio('cat-venta'),
        imagenes: imagenesFinales
      };

      const { error } = await db.from('catalogo').update(datosActualizados).eq('id', editId);
      if (error) registrarLogError('CATALOGO', `Error actualizando ${codigo}`, error.message);
      else {
        registrarLogOk('CATALOGO', `Referencia ${codigo} actualizada correctamente.`);
        cancelarEdicionCatalogo();
        cargarTodo();
      }
    } else {
      const item = {
        codigo: codigo,
        modelo: document.getElementById('cat-modelo').value.trim(),
        costo: leerNumeroLimpio('cat-costo'),
        precio_venta: leerNumeroLimpio('cat-venta'),
        imagenes: urlsFotos
      };

      const { error } = await db.from('catalogo').insert([item]);
      if (error) registrarLogError('CATALOGO', `Error guardando ${codigo}`, error.message);
      else {
        registrarLogOk('CATALOGO', `Referencia ${codigo} guardada (${urlsFotos.length} fotos WebP).`);
        e.target.reset();
        cargarTodo();
      }
    }
  } finally {
    btn.disabled = false;
    const sigueEditando = document.getElementById('cat-edit-id').value.trim() !== '';
    btn.innerHTML = sigueEditando
      ? '<i data-lucide="check"></i> Actualizar Referencia'
      : '<i data-lucide="save"></i> Guardar en Catálogo';
    lucide.createIcons();
  }
});

function filtrarCatalogoPorCodigo() {
  const filtroCod = document.getElementById('buscar-solo-codigo').value.trim().toUpperCase();
  const tbody = document.getElementById('tabla-catalogo');
  tbody.innerHTML = '';

  catalogoLista
    .filter(c => c.codigo.toUpperCase().includes(filtroCod))
    .forEach(c => {
      const ganancia = Number(c.precio_venta) - Number(c.costo);
      const margen = c.precio_venta > 0 ? Math.round((ganancia / c.precio_venta) * 100) : 0;
      const fotos = Array.isArray(c.imagenes) ? c.imagenes : [];

      tbody.innerHTML += `
        <tr>
          <td><span class="pill-code">${c.codigo}</span></td>
          <td>${c.modelo}</td>
          <td>$${Number(c.costo).toLocaleString('es-CO')}</td>
          <td>$${Number(c.precio_venta).toLocaleString('es-CO')}</td>
          <td><strong>$${ganancia.toLocaleString('es-CO')}</strong></td>
          <td>${margen}%</td>
          <td>
            <button class="btn-mini" onclick='verFotosZapato("${c.codigo}", "${c.modelo}", ${JSON.stringify(fotos)})'>
              Ver imagen (${fotos.length})
            </button>
          </td>
          <td>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button type="button" class="btn-mini" onclick="editarReferenciaCatalogo('${c.id}')">Editar</button>
              <button type="button" class="btn-mini" style="background:#FEE2E2; color:#9B2C2C; border-color:#FCA5A5;" onclick="eliminarReferenciaCatalogo('${c.id}', '${c.codigo}')">Eliminar</button>
            </div>
          </td>
        </tr>
      `;
    });
}

function verFotosZapato(codigo, modelo, fotos) {
  document.getElementById('modal-titulo').textContent = `${codigo} — ${modelo}`;
  const galeria = document.getElementById('modal-galeria');
  galeria.innerHTML = (!fotos || fotos.length === 0)
    ? '<p style="color:#526661;">Esta referencia no tiene imágenes cargadas.</p>'
    : fotos.map(url => `<img src="${url}" alt="${codigo}">`).join('');
  document.getElementById('modal-fotos').style.display = 'flex';
}

function cerrarModal(e, modalId) {
  if (e.target.id === modalId) document.getElementById(modalId).style.display = 'none';
}

function actualizarDatalistCatalogo() {
  const datalist = document.getElementById('lista-catalogo-auto');
  datalist.innerHTML = catalogoLista.map(c =>
    `<option value="${c.codigo}">${c.modelo} — Venta: $${Number(c.precio_venta).toLocaleString('es-CO')}</option>`
  ).join('');
}

function autocompletarPubDesdeLista() {
  const val = document.getElementById('pub-buscador-cat').value.trim().toUpperCase();
  const encontrado = catalogoLista.find(c => c.codigo.toUpperCase() === val || c.modelo.toUpperCase() === val);
  if (encontrado) {
    document.getElementById('pub-codigo').value = encontrado.codigo;
    document.getElementById('pub-modelo').value = encontrado.modelo;
  }
}

// PUBLICACIONES CON 4 ACCIONES (Activar, Desactivar, Marcar Eliminada, Eliminar del Sistema)
document.getElementById('form-publicacion').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pub = {
    codigo: document.getElementById('pub-codigo').value.trim().toUpperCase(),
    modelo: document.getElementById('pub-modelo').value.trim(),
    responsable: document.getElementById('pub-responsable').value,
    cuenta_fb: 'Julián Silva',
    fecha_publicacion: document.getElementById('pub-fecha').value,
    estado: 'Activa'
  };

  const { error } = await db.from('publicaciones').insert([pub]);
  if (error) registrarLogError('PUBLICACIONES', `Error al registrar ${pub.codigo}`, error.message);
  else {
    registrarLogOk('PUBLICACIONES', `Publicación ${pub.codigo} creada por ${pub.responsable}.`);
    document.getElementById('pub-buscador-cat').value = '';
    document.getElementById('pub-codigo').value = '';
    document.getElementById('pub-modelo').value = '';
    cargarTodo();
  }
});

function filtrarPublicaciones() {
  const txt = document.getElementById('buscar-pub').value.toLowerCase();
  const est = document.getElementById('filtro-estado-pub').value;
  const tbody = document.getElementById('tabla-publicaciones');
  tbody.innerHTML = '';

  publicacionesLista
    .filter(p => (p.codigo.toLowerCase().includes(txt) || p.modelo.toLowerCase().includes(txt)) && (est === 'TODAS' || p.estado === est))
    .forEach(p => {
      let badgeClass = 'badge-ok';
      if (p.estado === 'Desactivada') badgeClass = 'badge-warn';
      if (p.estado === 'Eliminada') badgeClass = 'badge-del';

      tbody.innerHTML += `
        <tr>
          <td><span class="pill-code">${p.codigo}</span></td>
          <td>${p.modelo}</td>
          <td>${p.responsable}</td>
          <td>${p.fecha_publicacion}</td>
          <td><span class="badge ${badgeClass}">${p.estado}</span></td>
          <td>
            <select class="select-accion" onchange="ejecutarAccionPub(this, ${p.id}, '${p.codigo}')">
              <option value="">Seleccionar...</option>
              <option value="Activa">Activar</option>
              <option value="Desactivada">Desactivar</option>
              <option value="Eliminada">Marcar Eliminada</option>
              <option value="BORRAR_DEFINITIVO">Eliminar del sistema</option>
            </select>
          </td>
        </tr>
      `;
    });
}

async function ejecutarAccionPub(selectEl, id, codigo) {
  const accion = selectEl.value;
  if (!accion) return;

  if (accion === 'BORRAR_DEFINITIVO') {
    const confirmar = confirm(`¿Seguro que deseas BORRAR POR COMPLETO la publicación ${codigo} del sistema? Esta acción no se puede deshacer.`);
    if (!confirmar) {
      selectEl.value = '';
      return;
    }
    const { error } = await db.from('publicaciones').delete().eq('id', id);
    if (error) registrarLogError('PUBLICACIONES', `Fallo borrando ${codigo}`, error.message);
    else {
      registrarLogOk('PUBLICACIONES', `Publicación ${codigo} eliminada definitivamente del sistema.`);
      cargarTodo();
    }
    return;
  }

  const { error } = await db.from('publicaciones').update({
    estado: accion,
    fecha_eliminacion: accion === 'Eliminada' ? new Date().toISOString().split('T')[0] : null
  }).eq('id', id);

  if (error) registrarLogError('PUBLICACIONES', `Fallo actualizando ${codigo}`, error.message);
  else {
    registrarLogOk('PUBLICACIONES', `${codigo} actualizada a estado: ${accion}.`);
    cargarTodo();
  }
}

// CIERRE DIARIO MAESTRO - DETALLE
function agregarFilaDetalle() {
  const contenedor = document.getElementById('contenedor-filas-detalle');
  const div = document.createElement('div');
  div.className = 'fila-item';
  div.innerHTML = `
    <div>
      <small>Código Zapato</small>
      <input type="text" class="det-codigo" list="lista-catalogo-auto" placeholder="Ej: ZAP-001" oninput="recalcularTotalesCierre()" required>
    </div>
    <div>
      <small>Mensajes</small>
      <input type="number" class="det-msgs" min="0" value="0" oninput="recalcularTotalesCierre()" required>
    </div>
    <div>
      <small>Pares Vend.</small>
      <input type="number" class="det-pares" min="0" value="0" oninput="recalcularTotalesCierre()" required>
    </div>
    <button type="button" class="btn-del-row" onclick="eliminarFilaDetalle(this)">X</button>
  `;
  contenedor.appendChild(div);
}

function eliminarFilaDetalle(btn) {
  const contenedor = document.getElementById('contenedor-filas-detalle');
  if (contenedor.children.length > 1) {
    btn.parentElement.remove();
    recalcularTotalesCierre();
  }
}

function recalcularTotalesCierre() {
  let totalMsgs = 0, totalPares = 0, totalVenta = 0, totalGanancia = 0;

  document.querySelectorAll('.fila-item').forEach(fila => {
    const cod = fila.querySelector('.det-codigo').value.trim().toUpperCase();
    const msgs = parseInt(fila.querySelector('.det-msgs').value) || 0;
    const pares = parseInt(fila.querySelector('.det-pares').value) || 0;

    totalMsgs += msgs;
    totalPares += pares;

    const itemCat = catalogoLista.find(c => c.codigo.toUpperCase() === cod);
    if (itemCat && pares > 0) {
      const ventaUnit = Number(itemCat.precio_venta);
      const gananciaUnit = ventaUnit - Number(itemCat.costo);
      totalVenta += ventaUnit * pares;
      totalGanancia += gananciaUnit * pares;
    }
  });

  document.getElementById('cie-total-msgs').value = totalMsgs.toLocaleString('es-CO');
  document.getElementById('cie-total-pares').value = totalPares.toLocaleString('es-CO');
  document.getElementById('cie-total-venta').value = '$' + totalVenta.toLocaleString('es-CO');
  document.getElementById('cie-total-ganancia').value = '$' + totalGanancia.toLocaleString('es-CO');
}

document.getElementById('form-cierre').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('btn-guardar-cierre');
  btn.disabled = true;
  btn.textContent = 'Guardando cierre...';

  try {
    const filas = document.querySelectorAll('.fila-item');
    const detalles = [];
    let totalMsgs = 0, totalPares = 0, totalVenta = 0, totalGanancia = 0;

    for (const fila of filas) {
      const cod = fila.querySelector('.det-codigo').value.trim().toUpperCase();
      const msgs = parseInt(fila.querySelector('.det-msgs').value) || 0;
      const pares = parseInt(fila.querySelector('.det-pares').value) || 0;

      if (!cod) continue;

      const itemCat = catalogoLista.find(c => c.codigo.toUpperCase() === cod);
      if (!itemCat) {
        alert(`El código "${cod}" no existe en el Catálogo. Regístralo primero en Catálogo y Costos.`);
        registrarLogError('CIERRES', `Código inexistente en cierre: ${cod}`);
        return;
      }

      const subVenta = Number(itemCat.precio_venta) * pares;
      const subGanancia = (Number(itemCat.precio_venta) - Number(itemCat.costo)) * pares;

      totalMsgs += msgs;
      totalPares += pares;
      totalVenta += subVenta;
      totalGanancia += subGanancia;

      detalles.push({
        codigo_zapato: itemCat.codigo,
        modelo: itemCat.modelo,
        mensajes: msgs,
        pares_vendidos: pares,
        subtotal_venta: subVenta,
        subtotal_ganancia: subGanancia
      });
    }

    if (detalles.length === 0) {
      alert('Agrega al menos una referencia válida.');
      return;
    }

    const maestro = {
      fecha: document.getElementById('cie-fecha').value,
      responsable: document.getElementById('cie-responsable').value,
      cuenta_fb: 'Julián Silva',
      total_mensajes: totalMsgs,
      total_pares: totalPares,
      total_vendido: totalVenta,
      ganancia_real: totalGanancia,
      notas: document.getElementById('cie-notas').value.trim()
    };

    const { data: cierreCreado, error: errMaestro } = await db
      .from('cierres_diarios')
      .insert([maestro])
      .select()
      .single();

    if (errMaestro) {
      registrarLogError('CIERRES', 'Error guardando encabezado de cierre', errMaestro.message);
      return;
    }

    const filasConId = detalles.map(d => ({ ...d, cierre_id: cierreCreado.id }));
    const { error: errDetalle } = await db.from('cierres_detalle').insert(filasConId);

    if (errDetalle) {
      registrarLogError('CIERRES', 'Error guardando detalle de cierre', errDetalle.message);
      return;
    }

    registrarLogOk('CIERRES', `Cierre #${cierreCreado.id} cuadrado (${detalles.length} refs | Ganancia: $${totalGanancia.toLocaleString('es-CO')}).`);

    document.getElementById('contenedor-filas-detalle').innerHTML = '';
    agregarFilaDetalle();
    recalcularTotalesCierre();
    document.getElementById('cie-notas').value = '';
    cargarTodo();
  } finally {
    btn.disabled = false;
    btn.innerHTML = '<i data-lucide="check-circle-2"></i> Guardar Cierre Cuadrado';
    lucide.createIcons();
  }
});

function renderizarCierres() {
  const tbody = document.getElementById('tabla-cierres');
  tbody.innerHTML = '';

  [...cierresLista].reverse().forEach(c => {
    tbody.innerHTML += `
      <tr>
        <td>${c.fecha}</td>
        <td>${c.responsable}</td>
        <td>${c.total_mensajes}</td>
        <td>${c.total_pares}</td>
        <td>$${Number(c.total_vendido).toLocaleString('es-CO')}</td>
        <td><strong>$${Number(c.ganancia_real).toLocaleString('es-CO')}</strong></td>
        <td>
          <button class="btn-mini" onclick="verDesgloseCierre(${c.id})">
            Ver desglose
          </button>
        </td>
      </tr>
    `;
  });
}

async function verDesgloseCierre(cierreId) {
  const cierre = cierresLista.find(c => c.id === cierreId);
  if (!cierre) return;

  document.getElementById('modal-cierre-titulo').textContent = `Desglose Cierre #${cierreId} — ${cierre.fecha} (${cierre.responsable})`;
  const body = document.getElementById('modal-cierre-body');
  body.innerHTML = '<p style="text-align:center;">Cargando detalle...</p>';
  document.getElementById('modal-detalle-cierre').style.display = 'flex';

  const { data, error } = await db.from('cierres_detalle').select('*').eq('cierre_id', cierreId);
  if (error) {
    body.innerHTML = `<p style="color:#9B2C2C; text-align:center;">Error: ${error.message}</p>`;
    return;
  }

  let html = `
    <table>
      <thead>
        <tr>
          <th>Código</th>
          <th>Modelo</th>
          <th>Mensajes</th>
          <th>Pares</th>
          <th>Venta</th>
          <th>Ganancia Real</th>
        </tr>
      </thead>
      <tbody>
  `;

  (data || []).forEach(d => {
    html += `
      <tr>
        <td><span class="pill-code">${d.codigo_zapato}</span></td>
        <td>${d.modelo}</td>
        <td>${d.mensajes}</td>
        <td>${d.pares_vendidos}</td>
        <td>$${Number(d.subtotal_venta).toLocaleString('es-CO')}</td>
        <td><strong>$${Number(d.subtotal_ganancia).toLocaleString('es-CO')}</strong></td>
      </tr>
    `;
  });

  const textoObs = cierre.notas && cierre.notas.trim() !== ''
    ? cierre.notas
    : 'Sin observaciones registradas para este cierre.';

  html += `
      </tbody>
    </table>
    <div class="observaciones-box">
      <h4>Observaciones del Cierre</h4>
      <p>${textoObs}</p>
    </div>
  `;

  body.innerHTML = html;
}