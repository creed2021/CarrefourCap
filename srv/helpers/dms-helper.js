const cds = require("@sap/cds");
const { PassThrough } = require("stream");
const { getDmsClient } = require("./dms-client");
const AppLog = require('../helpers/logging/app-log');
const { conReintentos, obtieneStatusHttp } = require('./retry-helper');
const REPO_ID_DEV = "59ec1b8c-cf7c-465c-bd5b-460bcb6ca9a4";
const REPO_ID_PRD = "f2fdf3d8-7692-4816-ba33-563a9390dae1";
const BASE = `/browser/${REPO_ID_DEV}`;

/**
 * Convierte path lógico (/AsientosAjuste/temp/x)
 * a path CMIS (/browser/<repo>/root/AsientosAjuste/temp/x)
 */
function toCmisPath(absPath) {
  const clean = String(absPath || "").replace(/^\/+/, "");
  if (!clean) {
    return `${BASE}/root/`;
  }
  return `${BASE}/root/${clean}`;
}

/**
 * Verifica existencia de carpeta por path
 */
async function folderExists(absPath, req) {
  try {
    const client = await getDmsClient();
    const cmisPath = toCmisPath(absPath) + "?cmisselector=object&succinct=true";
    const res = await conReintentos('DMS folderExists', () => client.tx(req).get(cmisPath));
    AppLog.debug(`[folderExists] 🧩 ***********res folder exists = ${JSON.stringify(res, null, 2)}`);
    return true;
  } catch (err) {
    AppLog.debug(`[folderExists] 🧩 ***********errrrrrr = ${JSON.stringify(err, null, 2)}`);
    if (obtieneStatusHttp(err) === 404) {
      return false;
    }
    AppLog.error("❌ [folderExists] 🔴 Error interno:", err);
    return req.reject(500, "[folderExists] 🔴 Error interno");
  }
}

/**
 * Crea una carpeta hija
 */
async function createFolder(parentAbsPath, name, req) {
  const client = await getDmsClient();
  const parentCmis = toCmisPath(parentAbsPath);
  AppLog.debug(`[createFolder] 🧩 ***********parentAbsPath = ${JSON.stringify(parentAbsPath, null, 2)}`);
  AppLog.debug(`[createFolder] 🧩 ***********parentCmis = ${JSON.stringify(parentCmis, null, 2)}`);
  AppLog.debug(`[createFolder] 🧩 ***********name = ${name}`);
  const form = new URLSearchParams();
  form.append("cmisaction", "createFolder");
  form.append("propertyId[0]", "cmis:name");
  form.append("propertyValue[0]", name);
  form.append("propertyId[1]", "cmis:objectTypeId");
  form.append("propertyValue[1]", "cmis:folder");
  form.append("succinct", "true");
  let headers = { "Content-Type": "application/x-www-form-urlencoded" };
  const data = form.toString();
  try {
    await conReintentos('DMS createFolder', () => client.tx(req).post(parentCmis, data, headers));
  } catch (err) {
    if (obtieneStatusHttp(err) === 409) {
      AppLog.warn(`⚠️ [createFolder] La carpeta ${name} ya existe en ${parentAbsPath}`);
      return;
    }
    throw err;
  }
}

/**
 * Asegura la existencia de toda la jerarquía
 */
async function ensureFolder(absPath, req) {
  const parts = String(absPath || "").split("/").filter(Boolean);
  let current = "";
  for (const p of parts) {
    const next = `${current}/${p}`;
    const exists = await folderExists(next, req);
    if (!exists) {
      const parent = current === "" ? "/" : current;
      await createFolder(parent, p, req);
    }
    current = next;
  }
}

/**
 * Obtiene objectId de un path
 */
async function getObjectIdByPath(absPath, req) {
  const client = await getDmsClient();
  const cmisPath = toCmisPath(absPath) + "?cmisselector=object&succinct=true";
  AppLog.debug(`[getObjectIdByPath] cmisPath****** = ${cmisPath}`);
  const res = await conReintentos('DMS getObjectIdByPath', () => client.tx(req).get(cmisPath));
  AppLog.debug("🟩 [getObjectIdByPath] Resultado busqueda carpeta", JSON.stringify(res, null, 2));
  return res?.succinctProperties?.["cmis:objectId"];
}

/**
 * Mueve una carpeta completa
 */
async function moveFolder(sourceAbsPath, targetAbsPath, req) {
  const client = await getDmsClient();
  const sourceId = await getObjectIdByPath(sourceAbsPath, req);
  AppLog.debug("🟩 [moveFolder] SOURCEID RESULTADO", JSON.stringify(sourceId, null, 2));
  if (!sourceId) {
    throw new Error(`No se encontró carpeta origen: ${sourceAbsPath}`);
  }
  const targetId = await getObjectIdByPath(targetAbsPath, req);
  if (!targetId) {
    throw new Error(`No se encontró carpeta destino: ${targetAbsPath}`);
  }
  const cmisPath = toCmisPath(`${BASE}/root/`) + `?cmisselector=children&objectId=${sourceId}&succinct=true`;
  const res = await conReintentos('DMS listChildren', () => client.tx(req).get(cmisPath));
  AppLog.debug(`[moveFolder] 🧩 ***********res folder exists = ${JSON.stringify(res, null, 2)}`);
  let headers = { "Content-Type": "application/x-www-form-urlencoded" };
  for (const it of res.objects) {
    const hijo = it?.object?.succinctProperties?.["cmis:objectId"];
    AppLog.debug(`[moveFolder] 🧩 **********hijo ${JSON.stringify(hijo, null, 2)}`);
    const form = new URLSearchParams();
    form.append("cmisaction", "move");
    form.append("objectId", hijo);
    form.append("targetFolderId", targetId);
    form.append("sourceFolderId", sourceId);
    const data = form.toString();
    AppLog.debug(`[moveFolder] 🧩 **********FORM ${JSON.stringify(data, null, 2)}`);
    await conReintentos('DMS move', () => client.tx(req).post(`${BASE}/root/`, data, headers), { soloSinProcesar: true });
  }
}

/**
 * Elimina carpeta completa (rollback)
 */
async function deleteTree(absPath, req) {
  const client = await getDmsClient();
  const cmisPath = toCmisPath(absPath) + "?cmisaction=deleteTree&allVersions=true&continueOnFailure=true";
  try {
    await conReintentos('DMS deleteTree', () => client.tx(req).post(cmisPath));
  } catch (e) {
    if (obtieneStatusHttp(e) === 404) return;
    throw e;
  }
}

async function confirmAdjuntos(req) {
  try {
    const cab = req.data;
    const adjuntos = cab.adjuntosSolicitud;
    AppLog.debug("🟩 [confirmAdjuntos] adjuntos", JSON.stringify(adjuntos, null, 2));
    if (adjuntos) {
      if (adjuntos.length == 0) {
        AppLog.info("📊 [confirmAdjuntos] No hay adjuntos");
        return;
      };
    } else {
      AppLog.info("📊 [confirmAdjuntos] No hay adjuntos");
      return;
    }
    const destino = `/solicitud-asientos-adjuntos/solicitudes/${cab.numeroSolicitud}`;
    await ensureFolder(destino, req);
    await moveFolder(`/solicitud-asientos-adjuntos/temp/${adjuntos[0].sessionId}`, destino, req);
  } catch (err) {
    AppLog.error("❌ [confirmAdjuntos] 🔴 Error detectado", err);
    if (err.code) {
      throw err;
    }
    AppLog.error("❌ [confirmAdjuntos] 🔴 Error interno:", err);
    return req.reject(500, "[confirmAdjuntos] 🔴 Error interno");
  }
}

async function rollbackAdjuntos(req) {
  try {
    const { sessionId } = req.data;
    await deleteTree(`/solicitud-asientos-adjuntos/temp/${sessionId}`, req);
  } catch (err) {
    AppLog.error("❌ [rollbackAdjuntos] 🔴 Error detectado", err);
    if (err.code) {
      throw err;
    }
    AppLog.error("❌ [rollbackAdjuntos] 🔴 Error interno:", err);
    return req.reject(500, "[rollbackAdjuntos] 🔴 Error interno");
  }
}

/**
 * Lista los documentos (no carpetas) de una carpeta del DMS.
 * Devuelve [] si la carpeta no existe.
 */
async function listDocuments(absPath, req) {
  const client = await getDmsClient();
  const cmisPath = toCmisPath(absPath) + "?cmisselector=children&succinct=true&maxItems=1000";
  let res;
  try {
    res = await conReintentos('DMS listDocuments', () => client.tx(req).get(cmisPath));
  } catch (err) {
    if (obtieneStatusHttp(err) === 404) return [];
    throw err;
  }
  return (res?.objects || [])
    .map(o => o?.object?.succinctProperties || {})
    .filter(p => p["cmis:baseTypeId"] === "cmis:document")
    .map(p => ({ id: p["cmis:objectId"], name: p["cmis:name"] }));
}

/**
 * Abre el contenido de un documento del DMS como stream (sin bufferizar en memoria).
 */
async function getDocumentStream(objectId) {
  const { executeHttpRequest } = require("@sap-cloud-sdk/http-client");
  const destinationName = cds.env.requires.dmsdev.credentials.destination;
  const res = await conReintentos('DMS getDocumentStream', () => executeHttpRequest(
    { destinationName },
    {
      method: "get",
      url: `${BASE}/root?objectId=${encodeURIComponent(objectId)}&cmisselector=content`,
      responseType: "stream"
    }
  ));
  return res.data;
}

/**
 * Genera un ZIP (streaming) con todos los adjuntos de la carpeta solicitudes/<numeroSolicitud>.
 * Los archivos se leen del DMS de a uno y se escriben al zip a medida que llegan.
 */
async function descargarAdjuntosZip(req) {
  const numeroSolicitud = String(req.data.numeroSolicitud ?? "").trim();
  if (!/^\d+$/.test(numeroSolicitud)) {
    return req.reject(400, "numeroSolicitud inválido");
  }

  const docs = await listDocuments(`/solicitud-asientos-adjuntos/solicitudes/${numeroSolicitud}`, req);
  AppLog.info(`[descargarAdjuntosZip] Solicitud ${numeroSolicitud}: ${docs.length} adjunto(s)`);
  if (docs.length === 0) {
    return req.reject(404, `La solicitud ${numeroSolicitud} no tiene adjuntos`);
  }

  const archiver = require("archiver");
  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.on("warning", w => AppLog.warn("[descargarAdjuntosZip] warning", w));
  // archiver usa su propio Readable; CAP exige un stream.Readable nativo
  const out = new PassThrough();
  archive.on("error", e => {
    AppLog.error("❌ [descargarAdjuntosZip] 🔴 Error en zip", e);
    out.destroy(e);
  });
  archive.pipe(out);

  // Se llena en segundo plano mientras CAP ya está enviando la respuesta.
  (async () => {
    const usados = new Set();
    for (const doc of docs) {
      let name = String(doc.name || doc.id).replace(/[\\/]/g, "_");
      for (let i = 1; usados.has(name.toLowerCase()); i++) {
        name = name.replace(/(\.[^.]*)?$/, ext => ` (${i})${ext || ""}`);
      }
      usados.add(name.toLowerCase());

      const src = await getDocumentStream(doc.id);
      const entryDone = new Promise((resolve, reject) => {
        archive.once("entry", resolve);
        src.once("error", reject);
      });
      archive.append(src, { name });
      await entryDone;
    }
    await archive.finalize();
  })().catch(err => {
    AppLog.error("❌ [descargarAdjuntosZip] 🔴 Error leyendo adjuntos del DMS", err);
    archive.abort();
    out.destroy(err);
  });

  return {
    value: out,
    mimetype: "application/zip",
    filename: `adjuntos_${numeroSolicitud}.zip`
  };
}

module.exports = {
  listDocuments,
  descargarAdjuntosZip,
  folderExists,
  createFolder,
  ensureFolder,
  getObjectIdByPath,
  moveFolder,
  deleteTree,
  confirmAdjuntos,
  rollbackAdjuntos
};
