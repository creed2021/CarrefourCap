const AppLog = require('./logging/app-log');

const REINTENTOS_DEFAULT = 3;
const ESPERA_BASE_MS_DEFAULT = 1000;
const CODIGOS_SIN_PROCESAR = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH'];
const CODIGOS_AMBIGUOS = ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'ESOCKETTIMEDOUT', 'EPIPE'];
const HTTP_SIN_PROCESAR = [429, 503];
const HTTP_AMBIGUOS = [502, 504];

function cadenaDeErrores(err) {
  const cadena = [];
  let actual = err;
  while (actual && typeof actual === 'object' && cadena.length < 6 && !cadena.includes(actual)) {
    cadena.push(actual);
    actual = actual.reason ?? actual.cause ?? actual.originalError;
  }
  return cadena;
}

function obtieneStatusHttp(err) {
  for (const e of cadenaDeErrores(err)) {
    const status = e.response?.status ?? e.statusCode;
    if (Number.isInteger(status)) return status;
  }
  return undefined;
}

function clasificaFalla(err) {
  for (const e of cadenaDeErrores(err)) {
    const status = e.response?.status ?? e.statusCode;
    if (HTTP_SIN_PROCESAR.includes(status)) return 'sinProcesar';
    if (HTTP_AMBIGUOS.includes(status)) return 'ambigua';
    if (typeof e.code === 'string') {
      if (CODIGOS_SIN_PROCESAR.includes(e.code)) return 'sinProcesar';
      if (CODIGOS_AMBIGUOS.includes(e.code)) return 'ambigua';
    }
  }
  return 'definitiva';
}

function describeFalla(err) {
  const partes = cadenaDeErrores(err).map(e => [e.code, e.response?.status ?? e.statusCode, e.message].filter(Boolean).join(' '));
  return partes.join(' <- ');
}

const espera = ms => new Promise(resolve => setTimeout(resolve, ms));

async function conReintentos(etiqueta, operacion, opciones = {}) {
  const {
    reintentos = REINTENTOS_DEFAULT,
    esperaBaseMs = ESPERA_BASE_MS_DEFAULT,
    soloSinProcesar = false
  } = opciones;
  for (let intento = 1; ; intento++) {
    try {
      const resultado = await operacion(intento);
      if (intento > 1) AppLog.info(`[${etiqueta}] ✅ OK en el intento ${intento}`);
      return resultado;
    } catch (err) {
      const tipo = clasificaFalla(err);
      const reintentable = tipo === 'sinProcesar' || (tipo === 'ambigua' && !soloSinProcesar);
      if (!reintentable || intento > reintentos) {
        if (intento > 1) AppLog.error(`❌ [${etiqueta}] Falla ${tipo} tras ${intento} intentos: ${describeFalla(err)}`);
        throw err;
      }
      const msEspera = esperaBaseMs * 2 ** (intento - 1);
      AppLog.warn(`⚠️ [${etiqueta}] Falla ${tipo} en el intento ${intento}/${reintentos + 1}: ${describeFalla(err)}. Reintento en ${msEspera} ms`);
      await espera(msEspera);
    }
  }
}

module.exports = {
  conReintentos,
  clasificaFalla,
  obtieneStatusHttp
};
