-- =====================================================================
-- Cambio de Tipo de la cuenta 20000802: PATRIMONIAL -> PROVISION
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

-- 1.a) Tipos de cuenta existentes (tiene que haber UNO solo de Patrimonial y UNO solo de Provision)
SELECT "ID", "CODIGO", "NOMBRE"
FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA";

-- 1.b) Estado actual de la cuenta (esperado: 1 fila, TIPO_NOMBRE = Patrimonial)
SELECT c."ID", c."NUMERO", c."NOMBRE", c."TIPO_ID", t."NOMBRE" AS "TIPO_NOMBRE"
FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA" c
LEFT JOIN "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA" t ON t."ID" = c."TIPO_ID"
WHERE c."NUMERO" = '20000802';


-- ---------------------------------------------------------------------
-- PASO 2 - ACTUALIZACION (esperado: "1 rows affected")
-- Solo toca la cuenta 20000802 y solo si hoy es Patrimonial.
-- Si 0 filas afectadas: revisar el Paso 1 (no se modifico nada).
-- ---------------------------------------------------------------------
UPDATE "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA"
SET "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
                 WHERE UPPER("NOMBRE") LIKE 'PROVISI%'),
    "MODIFIEDAT" = CURRENT_UTCTIMESTAMP,
    "MODIFIEDBY" = 'script-cambio-tipo-cuenta'
WHERE "NUMERO" = '20000802'
  AND "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
                   WHERE UPPER("NOMBRE") LIKE 'PATRIMONIAL%')
  AND EXISTS (SELECT 1 FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
              WHERE UPPER("NOMBRE") LIKE 'PROVISI%');

COMMIT;


-- ---------------------------------------------------------------------
-- PASO 3 - VERIFICACION POSTERIOR (esperado: 1 fila, TIPO_NOMBRE = Provision)
-- ---------------------------------------------------------------------
SELECT c."ID", c."NUMERO", c."NOMBRE", c."TIPO_ID", t."NOMBRE" AS "TIPO_NOMBRE",
       c."MODIFIEDAT", c."MODIFIEDBY"
FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA" c
LEFT JOIN "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA" t ON t."ID" = c."TIPO_ID"
WHERE c."NUMERO" = '20000802';


-- ---------------------------------------------------------------------
-- ROLLBACK (solo si hay que volver atras): Provision -> Patrimonial
-- ---------------------------------------------------------------------
-- UPDATE "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_CUENTA"
-- SET "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
--                  WHERE UPPER("NOMBRE") LIKE 'PATRIMONIAL%'),
--     "MODIFIEDAT" = CURRENT_UTCTIMESTAMP,
--     "MODIFIEDBY" = 'script-rollback-tipo-cuenta'
-- WHERE "NUMERO" = '20000802'
--   AND "TIPO_ID" = (SELECT "ID" FROM "ASIENTOS_MANUALES_PRD"."COM_CARREFOUR_JOURNAL_TIPOCUENTA"
--                    WHERE UPPER("NOMBRE") LIKE 'PROVISI%');
-- COMMIT;