-- =====================================================================
-- ITSAPFI-1440 - Cambio de Tipo de la cuenta 25340915: PROVISION -> PATRIMONIAL
-- Esquema : ASIENTOS_MANUALES_PRD
-- Tablas  : COM_CARREFOUR_JOURNAL_CUENTA (TIPO_ID)
--           COM_CARREFOUR_JOURNAL_TIPOCUENTA (ID, CODIGO, NOMBRE)
-- Ejecutar en SAP HANA Database Explorer (SQL Console) con el usuario CAP_REMOTE.
-- Ejecutar de a un paso por vez (seleccionar el bloque y F8).
-- Para DEV: reemplazar ASIENTOS_MANUALES_PRD por el esquema de DEV.
-- =====================================================================


-- ---------------------------------------------------------------------
-- PASO 1 - VERIFICACION PREVIA (guardar captura del resultado)
-- ---------------------------------------------------------------------

-- 1.a) Tipos de cuenta existentes. Se usan: PRO = Provision, PAT = Patrimonial
--      (ojo: existe tambien PAC = Patrimoniales Cobranzas, que NO es el destino)
SELECT "ID", "CODIGO", "NOMBRE"
FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA";

-- 1.b) Estado actual de la cuenta (esperado: 1 fila, TIPO_NOMBRE = Provision / CODIGO PRO)
SELECT c."ID", c."NUMERO", c."NOMBRE", c."TIPO_ID", t."CODIGO" AS "TIPO_CODIGO", t."NOMBRE" AS "TIPO_NOMBRE"
FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA" c
LEFT JOIN "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA" t ON t."ID" = c."TIPO_ID"
WHERE c."NUMERO" = '25340915';


-- ---------------------------------------------------------------------
-- PASO 2 - ACTUALIZACION (esperado: "1 rows affected")
-- Solo toca la cuenta 25340915 y solo si hoy es Provision (PRO).
-- Si 0 filas afectadas: revisar el Paso 1 (no se modifico nada).
-- ---------------------------------------------------------------------
UPDATE "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA"
SET "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
                 WHERE "CODIGO" = 'PAT'),
    "MODIFIEDAT" = CURRENT_UTCTIMESTAMP,
    "MODIFIEDBY" = 'script-cambio-tipo-cuenta'
WHERE "NUMERO" = '25340915'
  AND "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
                   WHERE "CODIGO" = 'PRO')
  AND EXISTS (SELECT 1 FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
              WHERE "CODIGO" = 'PAT');

COMMIT;


-- ---------------------------------------------------------------------
-- PASO 3 - VERIFICACION POSTERIOR (esperado: 1 fila, TIPO_NOMBRE = Patrimonial / CODIGO PAT)
-- ---------------------------------------------------------------------
SELECT c."ID", c."NUMERO", c."NOMBRE", c."TIPO_ID", t."CODIGO" AS "TIPO_CODIGO", t."NOMBRE" AS "TIPO_NOMBRE",
       c."MODIFIEDAT", c."MODIFIEDBY"
FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA" c
LEFT JOIN "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA" t ON t."ID" = c."TIPO_ID"
WHERE c."NUMERO" = '25340915';


-- ---------------------------------------------------------------------
-- ROLLBACK (solo si hay que volver atras): Patrimonial -> Provision
-- ---------------------------------------------------------------------
-- UPDATE "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA"
-- SET "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
--                  WHERE "CODIGO" = 'PRO'),
--     "MODIFIEDAT" = CURRENT_UTCTIMESTAMP,
--     "MODIFIEDBY" = 'script-rollback-tipo-cuenta'
-- WHERE "NUMERO" = '25340915'
--   AND "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
--                    WHERE "CODIGO" = 'PAT');
-- COMMIT;