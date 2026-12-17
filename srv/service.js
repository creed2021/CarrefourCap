const cds = require('@sap/cds');
const { ensureFolder, confirmAdjuntos, rollbackAdjuntos, descargarAdjuntosZip } = require("./helpers/dms-helper");
const { getUrlsAdjuntos,
  getValoresCabecera,
  getTablaSumatorias,
  getAprobadoresNivel1,
  getAprobadoresNivel2,
  getAprobadoresNivel3,
  getAprobadoresNivel4,
  buildPayloadBPA,
  validaPayloadBPA,
  callBPA,
  sembrarAprobadoresPendientes
} = require("./helpers/bpa-helper");
const { ValidaContabilizaAsiento,
  ConsultaAsientoEnS4,
  ReemplazaMailSolicitantePorID,
  CompletaCamposCabecera,
  ReemplazaCuentaPorID,
  AplicaConversionMoneda
} = require("./helpers/sol-helper");
const { informaFailConstraint,
  informaConstraintsDelete,
  controlesCampoRegistro
} = require("./helpers/con-helper");

//AMBIENTE: DEV
module.exports = cds.service.impl(async function () {
  const DECISION_APROBACION = "APROBACION";
  const DECISION_RECHAZO = "RECHAZO";
  const DECISION_PENDIENTE = "PENDIENTE";

  function determinarProximoEstado(nivelQueAprobo, totalNiveles, nivelesConAprobadores = []) {
    if (nivelQueAprobo >= totalNiveles) return 'APO';
    if (nivelesConAprobadores.length) {
      const siguiente = Math.min(...nivelesConAprobadores.filter(n => n > nivelQueAprobo));
      return Number.isFinite(siguiente) ? `P${siguiente}` : 'APO';
    }
    const mapa = {
      1: 'P2', // aprobó N1 (Gte/Dir Área) → Pendiente Jefe Contabilidad
      2: 'P3', // aprobó N2 (Jefe Contabilidad) → Pendiente Gte/Dir Contabilidad
      3: 'P4', // aprobó N3 (Gte/Dir Contabilidad) → Pendiente CFO
    };
    return mapa[nivelQueAprobo] ?? 'APO';
  }

  const ESTADOS_FINALES = ['RDA', 'APO', 'ECO', 'CON'];

  async function cambiaEstadoEnTxPropia(cabeceraID, estadoDesdeID, estadoHastaID) {
    const ctx = cds.context;
    return cds.tx({ tenant: ctx?.tenant, user: ctx?.user }, tx =>
      tx.run(
        UPDATE('com.carrefour.journal.CabeceraAsiento')
          .set({ estadoSolicitud_ID: estadoHastaID })
          .where({ ID: cabeceraID, estadoSolicitud_ID: estadoDesdeID })
      )
    );
  }
  const MAX_NIVELES = 4;
  const MINUTOS_ESPERA_VERIFICACION_S4 = 10;

  async function resuelveSolicitudEnContabilizacion(cabecera, idEstado, req) {
    const numero = cabecera.numeroSolicitud;
    const desde = new Date(cabecera.modifiedAt).getTime();
    if (Number.isFinite(desde) && Date.now() - desde < MINUTOS_ESPERA_VERIFICACION_S4 * 60000) {
      req.reject(409, `La solicitud ${numero} tiene una contabilización en curso o sin confirmar. Reintentar en ${MINUTOS_ESPERA_VERIFICACION_S4} minutos.`);
    }
    let asiento;
    try {
      asiento = await ConsultaAsientoEnS4(numero, cabecera.sociedad);
    } catch (errConsulta) {
      console.error(`❌ [EjecutarContabilizacionPorID] No se pudo verificar en S/4 la solicitud=${numero}`, errConsulta);
      req.reject(409, `La solicitud ${numero} quedó sin confirmación de S/4 y no se pudo verificar si el asiento existe. Reintentar más tarde o verificar en S/4.`);
    }
    if (asiento) {
      const ctx = cds.context;
      const actualizadas = await cds.tx({ tenant: ctx?.tenant, user: ctx?.user }, tx => tx.run(
        UPDATE('com.carrefour.journal.CabeceraAsiento')
          .set({
            numeroDocumentoSAP: asiento.numeroDocumento,
            numeroAsiento: asiento.numeroDocumento,
            numeroDocumentoContable: asiento.numeroDocumento,
            fechaContabilizacion: asiento.fechaContabilizacion || new Date().toISOString().slice(0, 10),
            CodigoEmpresaContabilizacion: asiento.codigoEmpresa,
            AnioFiscalContabilizacion: asiento.anioFiscal,
            estadoSolicitud_ID: idEstado.CON
          })
          .where({ ID: cabecera.ID, estadoSolicitud_ID: idEstado.ECO })
      ));
      if (!actualizadas) req.reject(409, `La solicitud ${numero} cambió de estado durante la verificación en S/4.`);
      console.warn(`⚠️ [EjecutarContabilizacionPorID] Solicitud=${numero} sin confirmación previa: el asiento existe en S/4 (documento ${asiento.numeroDocumento}). Se marca como contabilizada.`);
      return {
        success: true,
        message: `Asiento ya registrado en S/4 (documento ${asiento.numeroDocumento}). Solicitud actualizada a Contabilizada.`,
        numeroDocumentoSAP: asiento.numeroDocumento
      };
    }
    const liberada = await cambiaEstadoEnTxPropia(cabecera.ID, idEstado.ECO, idEstado.APO);
    if (!liberada) req.reject(409, `La solicitud ${numero} cambió de estado durante la verificación en S/4.`);
    console.warn(`⚠️ [EjecutarContabilizacionPorID] Solicitud=${numero} sin confirmación previa: el asiento no existe en S/4. Se reintenta la contabilización.`);
    return null;
  }

  function esTextoVacio(valor) {
    return valor === undefined || valor === null || String(valor).trim() === '';
  }

  function esNivelValido(valor) {
    const n = Number(valor);
    return Number.isInteger(n) && n >= 1 && n <= MAX_NIVELES;
  }

  async function validaSolicitudAbierta(catalogService, solicitud, accion, req, codigoYaRegistrado) {
    const estado = await catalogService.run(
      SELECT.one.from('CatalogService.EstadosSolicitud').columns('codigo', 'nombre').where({ ID: solicitud.estadoSolicitud_ID })
    );
    if (!estado) {
      return req.reject(409, `La solicitud ${solicitud.numeroSolicitud} no tiene un estado válido. No se puede registrar ${accion}.`);
    }
    if (codigoYaRegistrado && estado.codigo === codigoYaRegistrado) {
      return { ...estado, yaRegistrado: true };
    }
    if (ESTADOS_FINALES.includes(estado.codigo)) {
      return req.reject(409, `La solicitud ${solicitud.numeroSolicitud} está en estado '${estado.nombre}'. No se puede registrar ${accion}.`);
    }
    return estado;
  }

  async function getNextNumeroSolicitudFU(tx) {
    try {
      const scope = 'NUMERO_SOLICITUD';
      const secuencias = await tx.run(
        SELECT.one.from('GestionaAsientos.Secuencias').where({ nombre: scope }).forUpdate()
      );
      if (secuencias) {
        const nextNumber = secuencias.valor + 1;
        await tx.run(
          UPDATE('GestionaAsientos.Secuencias').set({ valor: nextNumber }).where({ nombre: scope })
        );
        return nextNumber;
      }
    } catch (err) {
      console.error("❌ [getNextNumeroSolicitudFU] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [getNextNumeroSolicitudFU] 🔴 Error interno:", err);
      return req.reject(500, "[getNextNumeroSolicitudFU] 🔴 Error interno");
    }
  }

  async function IniciaWorkflowBPA(req) {
    try {
      const TIPO_ASIENTO_PROV_REVERSA = "1";
      const TIPO_ASIENTO_ASI_CIERRE = "2";
      const TIPO_ASIENTO_AJU_EXC = "3";
      const SUBT_ASIENTO_RECLA_MAR_GAS = "C";
      const SUBT_ASIENTO_PROV_GASTOS = "D";
      const SUBT_ASIENTO_PROV_MARGEN = "E";
      console.info("🟦 [IniciaWorkflowBPA] Inicio");
      const d = req.data;
      var n1 = [];
      var n2 = [];
      var n3 = [];
      var n4 = [];
      if (!d.items?.length) return req.reject(400, "La solicitud no contiene items");
      if (!d.tipoAsiento_ID) return req.reject(400, "Falta tipoAsiento_ID");
      if (!d.subtipoAsiento_ID) return req.reject(400, "Falta subtipoAsiento_ID");
      if (!d.solicitante_ID) return req.reject(400, "Falta solicitante");
      if (!d.sectorSolicitante_ID) return req.reject(400, "Falta sector solicitante");
      const valores = await getValoresCabecera(req);
      const { tipoAsiento, subtipoAsiento } = valores;
      const tablasumatorias = await getTablaSumatorias(req);
      n1 = await getAprobadoresNivel1(req);
      if ((tipoAsiento.codigo == TIPO_ASIENTO_PROV_REVERSA) ||
        (tipoAsiento.codigo == TIPO_ASIENTO_ASI_CIERRE &&
          (subtipoAsiento.codigo == SUBT_ASIENTO_RECLA_MAR_GAS ||
            subtipoAsiento.codigo == SUBT_ASIENTO_PROV_GASTOS ||
            subtipoAsiento.codigo == SUBT_ASIENTO_PROV_MARGEN
          )
        ) ||
        (tipoAsiento.codigo == TIPO_ASIENTO_AJU_EXC)
      ) {
        n2 = await getAprobadoresNivel2(req);
        n3 = await getAprobadoresNivel3(req, tablasumatorias);
      }
      if (tipoAsiento.codigo == TIPO_ASIENTO_AJU_EXC) {
        n4 = await getAprobadoresNivel4(req, tablasumatorias);
      }
      const listaurldms = await getUrlsAdjuntos(req);
      const payload = buildPayloadBPA(d, valores, tablasumatorias, n1, n2, n3, n4, listaurldms);
      console.info("🟩 [IniciaWorkflowBPA] Payload final:", JSON.stringify(payload, null, 2));
      validaPayloadBPA(payload, req);
      const primerNivel = [n1, n2, n3, n4].findIndex(arr => arr && arr.length > 0) + 1;
      if (primerNivel > 1) {
        const catalogService = await cds.connect.to('CatalogService');
        const estadoInicial = await catalogService.run(
          SELECT.one.from('CatalogService.EstadosSolicitud').where({ codigo: `P${primerNivel}` })
        );
        if (!estadoInicial) return req.reject(404, `No se encontró estado con código 'P${primerNivel}'. Verificar maestro EstadosSolicitud.`);
        d.estadoSolicitud_ID = estadoInicial.ID;
      }
      const id = await callBPA(payload, req);
      await sembrarAprobadoresPendientes(req.tx, req.data.ID, n1, n2, n3, n4);
      const niveles = [n1, n2, n3, n4].filter(arr => arr && arr.length > 0).length;
      console.info(`🟩 [IniciaWorkflowBPA] Instancia BPA creada: ${id}, niveles: ${niveles}`);
      return { id, niveles };
    } catch (err) {
      console.error("❌ [IniciaWorkflowBPA] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [IniciaWorkflowBPA] 🔴 Error interno:", err);
      return req.reject(500, "[IniciaWorkflowBPA] 🔴 Error interno");
    }
  }

  async function EjecutarContabilizacionPorID(id, req) {
    const numeroSolicitudParam = id;
    try {
      const catalogService = await cds.connect.to('CatalogService');
      const estados = await catalogService.run(
        SELECT.from('CatalogService.EstadosSolicitud').columns('ID', 'codigo').where({ codigo: { in: ['APO', 'ECO', 'CON'] } })
      );
      const idEstado = Object.fromEntries(estados.map(e => [e.codigo, e.ID]));
      const faltantes = ['APO', 'ECO', 'CON'].filter(c => !idEstado[c]);
      if (faltantes.length) req.reject(404, `No se encontraron los estados ${faltantes.join(', ')}. Verificar maestro EstadosSolicitud.`);
      const cabecera = await SELECT.one
        .from('com.carrefour.journal.CabeceraAsiento')
        .where({ numeroSolicitud: numeroSolicitudParam });
      if (!cabecera) req.reject(400, `Solicitud con numero ${numeroSolicitudParam} no encontrada`);
      if (cabecera.estadoSolicitud_ID === idEstado.CON) {
        console.warn(`[EjecutarContabilizacionPorID] ⚠️ Solicitud=${numeroSolicitudParam} ya contabilizada (documento ${cabecera.numeroDocumentoSAP}). Se ignora la llamada repetida.`);
        return {
          success: true,
          message: `Asiento ya contabilizado previamente (documento ${cabecera.numeroDocumentoSAP})`,
          numeroDocumentoSAP: cabecera.numeroDocumentoSAP
        };
      }
      if (cabecera.estadoSolicitud_ID === idEstado.ECO) {
        const resuelta = await resuelveSolicitudEnContabilizacion(cabecera, idEstado, req);
        if (resuelta) return resuelta;
        cabecera.estadoSolicitud_ID = idEstado.APO;
      }
      if (cabecera.estadoSolicitud_ID !== idEstado.APO) {
        req.reject(400, `Solicitud con numero ${numeroSolicitudParam} en estado distinto a Aprobada`);
      }
      const bloqueada = await cambiaEstadoEnTxPropia(cabecera.ID, idEstado.APO, idEstado.ECO);
      if (!bloqueada) {
        req.reject(409, `La solicitud ${numeroSolicitudParam} ya está siendo contabilizada por otra llamada.`);
      }
      const items = await SELECT
        .from('com.carrefour.journal.DetalleAsiento as D')
        .leftJoin('com.carrefour.journal.Cuenta as C').on`C.ID = D.cuentaContable_ID`
        .columns(
          'D.ID',
          'D.numeroLinea',
          'D.descripcion',
          'D.centroCosto',
          'D.clave',
          'D.importe',
          'C.numero',
          'D.cuentaContable_ID'
        )
        .where({ cabecera_ID: cabecera.ID });
      if (!items) req.reject(400, `Items de CabeceraAsiento con numero de solicitud ${numeroSolicitudParam} no encontrados`);
      cabecera.items = items;
      req.data = cabecera;
      try {
        return await ValidaContabilizaAsiento(req, false);
      } catch (errContabilizacion) {
        if (errContabilizacion.sinConfirmacionS4) {
          console.error(`❌ [EjecutarContabilizacionPorID] Sin confirmación de S/4 para solicitud=${numeroSolicitudParam}. Queda 'En contabilización' hasta verificarlo en S/4 al reintentar.`);
          throw errContabilizacion;
        }
        await cambiaEstadoEnTxPropia(cabecera.ID, idEstado.ECO, idEstado.APO);
        throw errContabilizacion;
      }
    } catch (err) {
      console.error("❌ [RegistrarRechazo] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [RegistrarRechazo] 🔴 Error interno", err);
      return req.reject(500, "[RegistrarRechazo] 🔴 Error interno");
    }
  }

  this.on(['CREATE', 'UPDATE'], 'Cuentas', informaFailConstraint);
  this.on('DELETE', 'Cuentas', informaConstraintsDelete);
  this.before(['UPDATE'], 'Cuentas', controlesCampoRegistro({
    immutable: ['numero', 'tipo_ID']
  }));
  this.on(['CREATE', 'UPDATE'], 'Sectores', informaFailConstraint);
  this.on('DELETE', 'Sectores', informaConstraintsDelete);
  this.before('UPDATE', 'Sectores', controlesCampoRegistro({
    immutable: ['codigo'],
    isProtected: r => r.ID === '847ff617-9692-4b63-bb60-cc0a36b7b71a'
  }));
  this.on(['CREATE', 'UPDATE'], 'Cuentas', informaFailConstraint);
  this.on('DELETE', 'Cuentas', informaConstraintsDelete);
  this.before(['UPDATE'], 'Cuentas', controlesCampoRegistro({
    immutable: ['numero', 'tipo_ID']
  }));
  this.on(['CREATE', 'UPDATE'], 'Sectores', informaFailConstraint);
  this.on('DELETE', 'Sectores', informaConstraintsDelete);
  this.before('UPDATE', 'Sectores', controlesCampoRegistro({
    immutable: ['codigo'],
    isProtected: r => r.ID === '847ff617-9692-4b63-bb60-cc0a36b7b71a'
  }));
  this.on(['CREATE', 'UPDATE'], 'Empleados', informaFailConstraint);
  this.on('DELETE', 'Empleados', informaConstraintsDelete);
  this.before(['UPDATE', 'draftActivate'], 'Empleados', controlesCampoRegistro({ immutable: ['email'] }));
  this.on(['CREATE', 'UPDATE'], 'ConfigAprobadores', informaFailConstraint);
  this.on('DELETE', 'ConfigAprobadores', informaConstraintsDelete);
  this.on(['CREATE', 'UPDATE'], 'UmbralesCuentas', informaFailConstraint);
  this.on('DELETE', 'UmbralesCuentas', informaConstraintsDelete);

  const emailsDelUsuario = (req) => {
    const u = req.user ?? {};
    const safe = (fn) => { try { return fn(); } catch { return undefined; } };
    const candidatos = [
      u.id,
      u.attr?.email,
      safe(() => u.authInfo?.getEmail?.()),
      safe(() => u.tokenInfo?.getEmail?.()),
      safe(() => u.authInfo?.getPayload?.()?.email),
      safe(() => u.tokenInfo?.getPayload?.()?.email)
    ];
    const emails = [...new Set(candidatos
      .filter(v => typeof v === 'string' && v.includes('@'))
      .map(v => v.toLowerCase()))];
    if (!emails.length) console.warn(`[ConfigNotificaciones] ⚠️ No se pudo determinar el email del usuario id=${u.id}`);
    return emails.length ? emails : ['__sin_email__'];
  };

  const empleadosDelUsuario = (req) =>
    SELECT('ID').from('com.carrefour.journal.Empleado')
      .where`tolower(email) in ${emailsDelUsuario(req)}`;

  this.before('READ', 'ConfigNotificaciones', req => {
    req.query.where({ empleado_ID: { in: empleadosDelUsuario(req) } });
  });

  this.before(['UPDATE', 'EDIT'], 'ConfigNotificaciones', async req => {
    const ID = req.data?.ID ?? req.params?.[0]?.ID ?? req.params?.[0];
    const propia = await SELECT.one.from('com.carrefour.journal.ConfigAprobador')
      .columns('ID')
      .where({ ID, empleado_ID: { in: empleadosDelUsuario(req) } });
    if (!propia) return req.reject(403, 'Solo puede modificar su propia configuración de notificaciones.');
  });

  this.before(['CREATE', 'DELETE', 'NEW'], 'ConfigNotificaciones', req =>
    req.reject(405, 'Las configuraciones se generan desde Configuración de Aprobadores.')
  );

  this.before('READ', 'AvisoSolicitante', req => {
    req.query.where({ ID: { in: empleadosDelUsuario(req) } });
  });

  this.before(['UPDATE', 'EDIT'], 'AvisoSolicitante', async req => {
    const ID = req.data?.ID ?? req.params?.[0]?.ID ?? req.params?.[0];
    const propio = await SELECT.one.from('com.carrefour.journal.Empleado')
      .columns('ID')
      .where({ ID })
      .and({ ID: { in: empleadosDelUsuario(req) } });
    if (!propio) return req.reject(403, 'Solo puede modificar su propia configuración de notificaciones.');
  });

  this.before(['CREATE', 'DELETE', 'NEW'], 'AvisoSolicitante', req =>
    req.reject(405, 'La configuración se genera desde el maestro de Empleados.')
  );

  this.on('ObtenerSolicitanteNotificado', async (req) => {
    try {
      const numeroSolicitud = req.data.idSolicitud;
      if (!numeroSolicitud) return req.reject(400, 'Debe enviar idSolicitud.');
      const solicitud = await SELECT.one.from('com.carrefour.journal.CabeceraAsiento')
        .columns('solicitante_ID')
        .where({ numeroSolicitud });
      if (!solicitud) return req.reject(404, `No existe la solicitud con número ${numeroSolicitud}`);
      const solicitante = await SELECT.one.from('com.carrefour.journal.Empleado')
        .columns('email', 'notificarContabilizacionSolicitante')
        .where({ ID: solicitud.solicitante_ID });
      const email = solicitante?.notificarContabilizacionSolicitante === false ? '' : (solicitante?.email ?? '');
      console.info(`[ObtenerSolicitanteNotificado] numeroSolicitud=${numeroSolicitud} → ${email || '(no notificar)'}`);
      return email;
    } catch (err) {
      console.error("❌ [ObtenerSolicitanteNotificado] 🔴 Error detectado", err);
      if (err.code) throw err;
      return req.reject(500, "[ObtenerSolicitanteNotificado] 🔴 Error interno");
    }
  });

  this.on('ObtenerNotificadosContabilizacion', async (req) => {
    try {
      const numeroSolicitud = req.data.idSolicitud;
      if (!numeroSolicitud) return req.reject(400, 'Debe enviar idSolicitud.');
      const solicitud = await SELECT.one.from('com.carrefour.journal.CabeceraAsiento')
        .columns('ID', 'sectorSolicitante_ID')
        .where({ numeroSolicitud });
      if (!solicitud) return req.reject(404, `No existe la solicitud con número ${numeroSolicitud}`);
      const aprobaciones = await SELECT.from('com.carrefour.journal.AprobadorSolicitud')
        .columns('empleado_ID')
        .where({ cabecera_ID: solicitud.ID, decision: DECISION_APROBACION });
      const aprobadorIDs = [...new Set(aprobaciones.map(a => a.empleado_ID).filter(Boolean))];
      if (!aprobadorIDs.length) return '';
      const configs = await SELECT.from('com.carrefour.journal.ConfigAprobador')
        .columns('empleado_ID')
        .where({
          empleado_ID: { in: aprobadorIDs },
          sector_ID: solicitud.sectorSolicitante_ID,
          notificarContabilizacion: true
        });
      const notificarIDs = [...new Set(configs.map(c => c.empleado_ID))];
      if (!notificarIDs.length) return '';
      const empleados = await SELECT.from('com.carrefour.journal.Empleado')
        .columns('email')
        .where({ ID: { in: notificarIDs } });
      const emails = empleados.map(e => e.email).filter(Boolean).join(',');
      console.info(`[ObtenerNotificadosContabilizacion] numeroSolicitud=${numeroSolicitud} → ${emails || '(ninguno)'}`);
      return emails;
    } catch (err) {
      console.error("❌ [ObtenerNotificadosContabilizacion] 🔴 Error detectado", err);
      if (err.code) throw err;
      return req.reject(500, "[ObtenerNotificadosContabilizacion] 🔴 Error interno");
    }
  });

  this.before('READ', 'CabeceraAsiento', req => {
    const q = req.query?.SELECT;
    if (!q) return;
    // Solo ListReport
    const isListReport =
      Array.isArray(q.orderBy) &&
      q.limit?.rows?.val !== undefined &&
      !q.where;
    if (!isListReport) return;
    const idx = q.orderBy.findIndex(o =>
      o.ref && o.ref[0] === 'numeroSolicitud'
    );
    if (idx === -1) return;
    const desc = q.orderBy[idx].sort === 'desc';
    q.orderBy[idx] = {
      xpr: [
        'cast',
        '(',
        { ref: ['numeroSolicitud'] },
        'as',
        'Integer',
        ')'
      ],
      sort: desc ? 'desc' : 'asc'
    };
  });

  const ROL_CONSULTA_GLOBAL = 'Consulta_Global';

  const extraerSoloPropias = (where) => {
    if (!Array.isArray(where)) return { where, valor: undefined };
    let valor;
    const out = [];
    for (let i = 0; i < where.length; i++) {
      const t = where[i];
      if (t?.xpr) {
        const r = extraerSoloPropias(t.xpr);
        if (r.valor !== undefined) valor = r.valor;
        out.push({ ...t, xpr: r.where });
        continue;
      }
      const esRef = (x) => x?.ref?.[x.ref.length - 1] === 'soloPropias';
      if (['=', '!=', '<>'].includes(where[i + 1]) && (esRef(t) || esRef(where[i + 2]))) {
        const v = esRef(t) ? where[i + 2]?.val : t?.val;
        const b = v === true || v === 'true' || v === 1;
        valor = where[i + 1] === '=' ? b : !b;
        out.push({ val: 1, param: false }, '=', { val: 1, param: false });
        i += 2;
        continue;
      }
      out.push(t);
    }
    return { where: out, valor };
  };

  this.before('READ', 'CabeceraAsiento', req => {
    const q = req.query?.SELECT;
    if (!q) return;
    const { where, valor: soloPropias } = extraerSoloPropias(q.where);
    q.where = where;
    const u = req.user;
    const url = req.http?.req?.originalUrl ?? req.http?.req?.url ?? '';
    const esConsultaOData = /\/CabeceraAsiento|\/\$batch/.test(url);
    const esUsuarioNominal = u && !u.is?.('system-user') && !u.is?.('internal-user');
    if (!esConsultaOData || !esUsuarioNominal) return;
    const propias = [{ ref: ['solicitante_ID'] }, 'in', empleadosDelUsuario(req)];
    let condicion;
    if (u.is(ROL_CONSULTA_GLOBAL)) {
      if (!soloPropias) return;
      condicion = propias;
    } else if (soloPropias) {
      condicion = propias;
    } else {
      const sectoresAprobador = SELECT('sector_ID').from('com.carrefour.journal.ConfigAprobador')
        .where({ empleado_ID: { in: empleadosDelUsuario(req) } });
      const asignadas = SELECT('cabecera_ID').from('com.carrefour.journal.AprobadorSolicitud');
      asignadas.SELECT.where = [
        { ref: ['empleado_ID'] }, 'in', empleadosDelUsuario(req),
        ...emailsDelUsuario(req).flatMap(e => [
          'or', { func: 'tolower', args: [{ ref: ['usuariosAlternativos'] }] }, 'like', { val: `%${e}%` }
        ])
      ];
      condicion = [
        ...propias,
        'or', { ref: ['sectorSolicitante_ID'] }, 'in', sectoresAprobador,
        'or', { ref: ['ID'] }, 'in', asignadas
      ];
    }
    q.where = q.where?.length ? [{ xpr: q.where }, 'and', { xpr: condicion }] : [{ xpr: condicion }];
  });

  this.before('CREATE', 'CabeceraAsiento', async (req) => {
    console.info('[CabeceraAsiento] 🟢 Entrando en BEFORE CREATE');
    try {
      const { periodoAnio, periodoMes, fechaDocumento, fechaContabilizacion } = req.data;
      if (!periodoAnio || !periodoMes)
        req.reject(400,
          `Falta fechaDocumento y fechaContabilizaci[on]`);
      const mes = Number(periodoMes);
      const anio = Number(periodoAnio);
      const fechaInicio = new Date(anio, mes - 1, 1);
      const fechaFin = new Date(anio, mes, 0);
      if (fechaDocumento) {
        const fdoc = new Date(fechaDocumento);
        if (fdoc < fechaInicio || fdoc > fechaFin) {
          req.reject(
            400,
            `La fechaDocumento (${fechaDocumento}) debe estar dentro del período ${periodoMes}/${periodoAnio}`
          );
        }
      }
      if (fechaContabilizacion) {
        const fcont = new Date(fechaContabilizacion);
        if (fcont < fechaInicio || fcont > fechaFin) {
          req.reject(
            400,
            `La fechaContabilizacion (${fechaContabilizacion}) debe estar dentro del período ${periodoMes}/${periodoAnio}`
          );
        }
      }
      console.info(
        `[ValidaFechasPeriodo] OK - Fechas dentro del período ${periodoMes}/${periodoAnio}`
      );
      const MAX_ITEMS_ASIENTO = 900;
      const cab = req.data;
      const items = cab.items || [];
      const tx = req.tx;
      if (items.length > MAX_ITEMS_ASIENTO) {
        return req.reject(
          400,
          `El asiento no puede contener más de ${MAX_ITEMS_ASIENTO} ítems. Se enviaron ${items.length}.`
        );
      }
      let sumaDebe = 0;
      let sumaHaber = 0;
      for (const it of items) {
        if (it.clave !== 40 && it.clave !== 50) {
          return req.reject(
            400,
            `El ítem con cuenta ${it.cuentaContable_ID || it.cuentaContable} tiene clave inválida (${it.clave}). Debe ser 40 o 50.`
          );
        }
        if (!it.descripcion || it.descripcion.length == 0) {
          return req.reject(
            400,
            `El campo descripción de la linea ${it.numeroLinea} debe estar definido.`
          );
        } else if (it.descripcion.length > 50) {
          return req.reject(
            400,
            `El campo descripción de la linea ${it.numeroLinea} supera los 50 caracteres de extensión incluyendo espacios`
          );
        }
        if (!it.importe || Number(it.importe) <= 0) {
          return req.reject(
            400,
            `El ítem con cuenta ${it.cuentaContable_ID || it.cuentaContable} tiene importe inválido (${it.importe}). Debe ser mayor a 0.`
          );
        }
        const importe = Math.round(Number(it.importe) * 100);
        if (it.clave === 40) sumaDebe += importe;
        if (it.clave === 50) sumaHaber += importe;
      }
      sumaDebe = sumaDebe / 100;
      sumaHaber = sumaHaber / 100;
      if (sumaDebe !== sumaHaber) {
        return req.reject(
          400,
          `Las sumatorias del asiento no cuadran: Debe=${sumaDebe} | Haber=${sumaHaber}. La suma de clave 40 debe ser igual a la suma de clave 50.`
        );
      }
      console.info(`🧮 Validación contable OK → Debe=${sumaDebe}, Haber=${sumaHaber}`);
      AplicaConversionMoneda(req);
      await ReemplazaMailSolicitantePorID(req);
      await ReemplazaCuentaPorID(req);
      await CompletaCamposCabecera(req);
      await ValidaContabilizaAsiento(req, true);
      if (!cab.numeroSolicitud) {
        cab.numeroSolicitud = await getNextNumeroSolicitudFU(tx);
        console.info(`[CabeceraAsiento] NumeroSolicitud asignado = ${cab.numeroSolicitud}`);
      }
      const resultadoBPA = await IniciaWorkflowBPA(req);
      cab.idInstanciaWorkflow = resultadoBPA.id;
      console.info(`[CabeceraAsiento] Workflow iniciado. idInstanciaWorkflow=${resultadoBPA.id}, niveles calculados=${resultadoBPA.niveles}`);
      await confirmAdjuntos(req);
    } catch (err) {
      console.error("❌ [CabeceraAsiento] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [CabeceraAsiento] 🔴 Error interno:", err);
      return req.reject(500, "[CabeceraAsiento] 🔴 Error interno");
    }
  });

  this.on("prepareAdjuntos", async req => {
    try {
      const { sessionId } = req.data;
      if (!sessionId) return req.reject(400, "sessionId requerido");
      await ensureFolder(`/solicitud-asientos-adjuntos/temp/${sessionId}`, req);
      return { success: true };
    } catch (err) {
      console.error("❌ [prepareAdjuntos] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [prepareAdjuntos] 🔴 Error interno:", err);
      return req.reject(500, "[prepareAdjuntos] 🔴 Error interno");
    }
  });

  this.on("confirmAdjuntos", async req => {
    await confirmAdjuntos(req);
  });

  this.on("descargarAdjuntos", async req => descargarAdjuntosZip(req));

  this.on("rollbackAdjuntos", async req => {
    await rollbackAdjuntos(req);
  });

  this.on("RegistrarAprobacion", async (req) => {
    const { idSolicitud, emailAprobador, nivelAprobacion, flujoaprobadores, totalNiveles } = req.data;
    const tx = req.tx;
    const numeroSolicitudPram = idSolicitud;
    try {
      if (esTextoVacio(numeroSolicitudPram) || esTextoVacio(emailAprobador)) {
        return req.reject(400, "Debe enviar idSolicitud y emailAprobador.");
      }
      if (!esNivelValido(nivelAprobacion)) {
        return req.reject(400, `nivelAprobacion inválido (${nivelAprobacion}). Debe ser un entero entre 1 y ${MAX_NIVELES}.`);
      }
      if (!esTextoVacio(totalNiveles) && !esNivelValido(totalNiveles)) {
        return req.reject(400, `totalNiveles inválido (${totalNiveles}). Debe ser un entero entre 1 y ${MAX_NIVELES}.`);
      }
      const catalogService = await cds.connect.to('CatalogService');
      console.info(`[RegistrarAprobacion] numeroSolicitud=${numeroSolicitudPram}, emailAprobador=${emailAprobador}, nivelAprobacion=${nivelAprobacion}, totalNiveles=${totalNiveles}`);
      const empleado = await catalogService.run(SELECT.one.from('CatalogService.Empleados').where({ email: emailAprobador }));
      if (!empleado) req.reject(404, `No se encontró empleado con email ${emailAprobador}`);
      const solicitud = await tx.run(SELECT.one.from('GestionaAsientos.CabeceraAsiento').where({ numeroSolicitud: numeroSolicitudPram }));
      if (!solicitud) req.reject(404, `No existe la solicitud con número ${numeroSolicitudPram}`);
      const nivel = Number(nivelAprobacion);
      const nivelesSembrados = await tx.run(
        SELECT.from('GestionaAsientos.AprobadorSolicitud').columns('nivelAprobacion', 'decision').where({ cabecera_ID: solicitud.ID })
      );
      const nivelesConAprobadores = [...new Set(nivelesSembrados.map(f => Number(f.nivelAprobacion)).filter(esNivelValido))];
      const nivelMaximoSembrado = nivelesConAprobadores.length ? Math.max(...nivelesConAprobadores) : 0;
      let total = esTextoVacio(totalNiveles) ? nivelMaximoSembrado : Number(totalNiveles);
      if (!total) {
        return req.reject(400, `No se puede determinar el nivel final de la solicitud ${numeroSolicitudPram}: falta totalNiveles.`);
      }
      if (nivelMaximoSembrado && total !== nivelMaximoSembrado) {
        console.warn(`[RegistrarAprobacion] ⚠️ totalNiveles recibido (${total}) distinto al nivel más alto sembrado (${nivelMaximoSembrado}) en solicitud=${numeroSolicitudPram}. Se usa el sembrado.`);
        total = nivelMaximoSembrado;
      }
      if (nivel > total) {
        return req.reject(400, `nivelAprobacion (${nivel}) mayor al nivel final de la solicitud (${total}).`);
      }
      if (nivelesConAprobadores.length && !nivelesConAprobadores.includes(nivel)) {
        return req.reject(400, `El nivel ${nivel} no tiene aprobadores asignados en la solicitud ${numeroSolicitudPram}. Niveles con aprobadores: ${nivelesConAprobadores.sort().join(', ')}.`);
      }
      const yaAprobado = nivelesSembrados.some(f => f.nivelAprobacion === String(nivel) && f.decision === DECISION_APROBACION);
      const pendiente = nivelesSembrados.some(f => f.nivelAprobacion === String(nivel) && f.decision === DECISION_PENDIENTE);
      if (yaAprobado && !pendiente) {
        console.warn(`[RegistrarAprobacion] ⚠️ Nivel ${nivel} ya aprobado en solicitud=${numeroSolicitudPram}. Se ignora la llamada repetida.`);
        return { message: "Aprobación ya registrada previamente", nombreAprobador: empleado.nombre ?? '' };
      }
      await validaSolicitudAbierta(catalogService, solicitud, 'la aprobación', req);
      const proximoCodigo = determinarProximoEstado(nivel, total, nivelesConAprobadores);
      console.info(`[RegistrarAprobacion] Nivel=${nivel}, TotalNiveles=${total}, ProximoEstado=${proximoCodigo}`);
      const proximoEstado = await catalogService.run(
        SELECT.one.from('CatalogService.EstadosSolicitud').where({ codigo: proximoCodigo })
      );
      if (!proximoEstado) req.reject(404, `No se encontró estado con código '${proximoCodigo}'. Verificar maestro EstadosSolicitud.`);
      const updateResult = await tx.run(
        UPDATE('GestionaAsientos.AprobadorSolicitud')
          .set({
            empleado_ID: empleado.ID,
            fechaAprobacion: new Date(),
            decision: DECISION_APROBACION,
            flujoaprobadores: flujoaprobadores ?? null
          })
          .where({
            cabecera_ID: solicitud.ID,
            nivelAprobacion: String(nivel),
            decision: DECISION_PENDIENTE
          })
      );
      if (!updateResult) {
        console.warn(`[RegistrarAprobacion] ⚠️ No se encontró fila PENDIENTE para nivel=${nivel} en solicitud=${numeroSolicitudPram}. Fallback a INSERT.`);
        await tx.run(
          INSERT.into('GestionaAsientos.AprobadorSolicitud').entries({
            empleado_ID: empleado.ID,
            cabecera_ID: solicitud.ID,
            fechaAprobacion: new Date(),
            nivelAprobacion: String(nivel),
            decision: DECISION_APROBACION,
            flujoaprobadores: flujoaprobadores ?? null
          })
        );
      }
      await tx.run(
        UPDATE('GestionaAsientos.CabeceraAsiento')
          .set({ estadoSolicitud_ID: proximoEstado.ID })
          .where({ ID: solicitud.ID })
      );
      console.info(`[RegistrarAprobacion] ✅ Aprobación registrada, estado actualizado a '${proximoCodigo}'`);
      return { message: "Aprobación registrada correctamente", nombreAprobador: empleado.nombre ?? '' };
    } catch (err) {
      console.error("❌ [RegistrarAprobacion] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [RegistrarAprobacion] 🔴 Error interno", err);
      return req.reject(500, "[RegistrarAprobacion] 🔴 Error interno");
    }
  });

  this.on("RegistrarRechazo", async (req) => {
    try {
      const { idSolicitud, emailAprobador, flujoaprobadores, motivoRechazo } = req.data;
      const numeroSolicitudPram = idSolicitud;
      const tx = req.tx;
      if (esTextoVacio(numeroSolicitudPram) || esTextoVacio(emailAprobador)) {
        return req.reject(400, "Debe enviar idSolicitud y emailAprobador.");
      }
      const catalogService = await cds.connect.to('CatalogService');
      console.info(`[RegistrarRechazo] numeroSolicitud=${numeroSolicitudPram}, emailAprobador=${emailAprobador}, motivoRechazo=${motivoRechazo}`);
      const empleado = await catalogService.run(SELECT.one.from('CatalogService.Empleados').where({ email: emailAprobador }));
      if (!empleado) req.reject(404, `No se encontró empleado con email ${emailAprobador}`);
      const solicitud = await tx.run(SELECT.one.from('GestionaAsientos.CabeceraAsiento').where({ numeroSolicitud: numeroSolicitudPram }));
      if (!solicitud) req.reject(404, `No existe la solicitud con número ${numeroSolicitudPram}`);
      const estadoActual = await validaSolicitudAbierta(catalogService, solicitud, 'el rechazo', req, 'RDA');
      if (estadoActual.yaRegistrado) {
        console.warn(`[RegistrarRechazo] ⚠️ Solicitud=${numeroSolicitudPram} ya estaba rechazada. Se ignora la llamada repetida.`);
        return { message: "Rechazo ya registrado previamente" };
      }
      const updateResult = await tx.run(
        UPDATE('GestionaAsientos.AprobadorSolicitud')
          .set({
            empleado_ID: empleado.ID,
            fechaAprobacion: new Date(),
            decision: DECISION_RECHAZO,
            flujoaprobadores: flujoaprobadores ?? null,
            motivoRechazo: motivoRechazo ?? null
          })
          .where({
            cabecera_ID: solicitud.ID,
            decision: DECISION_PENDIENTE
          })
      );
      if (!updateResult) {
        console.warn(`[RegistrarRechazo] ⚠️ No se encontró fila PENDIENTE en solicitud=${numeroSolicitudPram}. Fallback a INSERT.`);
        await tx.run(
          INSERT.into('GestionaAsientos.AprobadorSolicitud').entries({
            empleado_ID: empleado.ID,
            cabecera_ID: solicitud.ID,
            fechaAprobacion: new Date(),
            decision: DECISION_RECHAZO,
            flujoaprobadores: flujoaprobadores ?? null,
            motivoRechazo: motivoRechazo ?? null
          })
        );
      }
      const estadoRechazada = await catalogService.run(
        SELECT.one.from('CatalogService.EstadosSolicitud').where({ codigo: "RDA" })
      );
      if (!estadoRechazada) req.reject(404, `No se encontró estado con código 'RDA'`);
      await tx.run(
        UPDATE('GestionaAsientos.CabeceraAsiento')
          .set({ estadoSolicitud_ID: estadoRechazada.ID })
          .where({ ID: solicitud.ID })
      );
      console.info(`[RegistrarRechazo] 🔴 Rechazo registrado y estado actualizado a 'RDA'`);
      return { message: "Rechazo registrado correctamente" };
    } catch (err) {
      console.error("❌ [RegistrarRechazo] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [RegistrarRechazo] 🔴 Error interno", err);
      return req.reject(500, "[RegistrarRechazo] 🔴 Error interno");
    }
  });

  this.on('RealizarContabilizacion', async (req) => {
    const tx = req.tx;
    const catalogService = await cds.connect.to('CatalogService');
    try {
      const numeroSolicitudParam = req.data.id;
      if (!numeroSolicitudParam) return req.reject(400, 'Falta ID de la solicitud');
      console.info(`[RealizarContabilizacion] 🧮 Iniciando contabilización para numero de solicitud=${numeroSolicitudParam}`);
      const resultado = await EjecutarContabilizacionPorID(numeroSolicitudParam, req);
      if (resultado.success) {
        console.info(`[RealizarContabilizacion] ✅ Contabilización exitosa y estado actualizado a 'CON'`);
        return resultado;
      } else {
        console.warn(`[RealizarContabilizacion] ⚠️ Error en contabilización: ${resultado.message}`);
        return req.reject(400, resultado.message || 'Error en contabilización');
      }
    } catch (err) {
      console.error("❌ [RealizarContabilizacion] 🔴 Error detectado", err);
      if (err.code) {
        throw err;
      }
      console.error("❌ [RealizarContabilizacion] 🔴 Error interno:", err);
      return req.reject(500, "[RealizarContabilizacion] 🔴 Error interno");
    }
  });
});
