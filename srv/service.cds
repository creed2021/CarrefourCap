using com.carrefour.journal as my from '../db/schema';

@odata: {version: '4.0'}
service GestionaAsientos {
    entity CabeceraAsiento            as
        projection on my.CabeceraAsiento {
            *,
            estadoSolicitud,
            sectorSolicitante,
            tipoAsiento,
            subtipoAsiento,
            referencia,
            solicitante,
            items,
            aprobadoresSolicitud,
            adjuntosSolicitud,
            resumenCuentas : redirected to ResumenCuentas,
            false as soloPropias : Boolean @title: 'Solo mis solicitudes'
        };

    annotate CabeceraAsiento with {
        numeroSolicitud @cds.collation: 'SAP_DEFAULT';
    }

    @cds.redirection.target
    entity DetalleAsiento             as
        projection on my.DetalleAsiento {
            *,
            cuentaContable : redirected to Cuentas
        };

    entity AprobadorSolicitud         as
        projection on my.AprobadorSolicitud {
            *,
            empleado : redirected to Empleados
        }
        order by
            nivelAprobacion asc;

    entity AdjuntoSolicitud           as projection on my.AdjuntoSolicitud;
    action   prepareAdjuntos(sessionId: String);
    type ResultadoAprobacion {
        message         : String;
        nombreAprobador : String;
    }

    action   RegistrarAprobacion(idSolicitud: UUID, emailAprobador: String, nivelAprobacion: Integer, flujoaprobadores: String, totalNiveles: Integer) returns ResultadoAprobacion;
    action   RegistrarRechazo(idSolicitud: UUID, emailAprobador: String, flujoaprobadores: String, motivoRechazo: String)                              returns String;
    action   ObtenerDatosFormularioAprobacion(id: UUID);
    action   RealizarContabilizacion(id: UUID)                                                                                                         returns String;
    // ITSAPFI-1397: descarga en ZIP de todos los adjuntos de la solicitud (carpeta DMS solicitudes/<numeroSolicitud>)
    function descargarAdjuntos(numeroSolicitud: String)                                                                                                returns LargeBinary @Core.MediaType: 'application/zip';
    function ListarWorkflowsBPA()                                                                                                                    returns String;
    // Mejora 22: emails (separados por coma) de los aprobadores de la solicitud que activaron el aviso de contabilización
    function ObtenerNotificadosContabilizacion(idSolicitud: String)                                                                                    returns String;
    function ObtenerSolicitanteNotificado(idSolicitud: String)                                                                                         returns String;
    entity EstadosSolicitud           as projection on my.EstadosSolicitud;
    entity Sectores                   as projection on my.Sector;
    entity TiposAsiento               as projection on my.TipoAsiento;
    entity SubTiposAsiento            as projection on my.SubTipoAsiento;
    entity Referencia                 as projection on my.Referencia;
    entity Empleados                  as projection on my.Empleado;
    entity Cuentas                    as projection on my.Cuenta;
    entity TiposCuentas               as projection on my.TipoCuenta;
    entity Secuencias                 as projection on my.Secuencias;
    entity ConfigAdjuntosObligatorios as projection on my.ConfigAdjuntoObligatorio;
    entity ResumenCuentas             as projection on my.ResumenCuentas;
}

@odata: {version: '4.0'}
service CatalogService {
    entity Cargos                     as projection on my.Cargo;
    entity Sectores                   as projection on my.Sector;
    entity ConfigAprobadores          as projection on my.ConfigAprobador;
    entity ConfigSolicitantes         as projection on my.ConfigSolicitante;

    // Mejora 22: cada aprobador ve y edita solo sus propias filas (filtro por usuario en service.js)
    entity ConfigNotificaciones       as
        projection on my.ConfigAprobador {
            ID,
            empleado,
            sector,
            cargo,
            notificarContabilizacion
        };

    @cds.redirection.target: false
    entity AvisoSolicitante           as
        projection on my.Empleado {
            ID,
            nombre,
            notificarContabilizacionSolicitante
        };

    entity TiposCuentas              as projection on my.TipoCuenta;

    entity Cuentas                    as
        projection on my.Cuenta {
            ID,
            numero,
            nombre,
            tipo
        };

    entity UmbralesCuentas            as projection on my.UmbralCuenta;
    entity TiposAsiento               as projection on my.TipoAsiento;
    entity SubTiposAsiento            as projection on my.SubTipoAsiento;
    entity Constantes                 as projection on my.Constantes;
    entity EstadosSolicitud           as projection on my.EstadosSolicitud;
    entity Referencia                 as projection on my.Referencia;

    entity Empleados                  as
        projection on my.Empleado {
            ID,
            *
        };

    entity ConfigAdjuntosObligatorios as projection on my.ConfigAdjuntoObligatorio;
}

annotate GestionaAsientos.CabeceraAsiento with @UI.CreateEnabled: false;
annotate GestionaAsientos.CabeceraAsiento @UI.CreateHidden: true;
annotate GestionaAsientos.CabeceraAsiento @UI.DeleteHidden: true;
annotate GestionaAsientos.Sectores with @Capabilities.InsertRestrictions.Insertable: true;
annotate GestionaAsientos.Sectores with @Capabilities.UpdateRestrictions.Updatable: true;
annotate GestionaAsientos.Sectores with @Capabilities.DeleteRestrictions.Deletable: true;
annotate GestionaAsientos.Sectores with @UI.CreateEnabled: true;
annotate GestionaAsientos.Sectores @UI.CreateHidden: false;
annotate GestionaAsientos.Sectores with @odata.draft.enabled;
annotate GestionaAsientos.Cuentas with @Capabilities.InsertRestrictions.Insertable: true;
annotate GestionaAsientos.Cuentas with @Capabilities.UpdateRestrictions.Updatable: true;
annotate GestionaAsientos.Cuentas with @Capabilities.DeleteRestrictions.Deletable: true;
annotate GestionaAsientos.Cuentas with @UI.CreateEnabled: true;
annotate GestionaAsientos.Cuentas @UI.CreateHidden: false;
annotate GestionaAsientos.Cuentas with @odata.draft.enabled;
annotate CatalogService.UmbralesCuentas with @Capabilities.InsertRestrictions.Insertable: true;
annotate CatalogService.UmbralesCuentas with @Capabilities.UpdateRestrictions.Updatable: true;
annotate CatalogService.UmbralesCuentas with @Capabilities.DeleteRestrictions.Deletable: true;
annotate CatalogService.UmbralesCuentas with @UI.CreateEnabled: true;
annotate CatalogService.UmbralesCuentas @UI.CreateHidden: false;
annotate CatalogService.UmbralesCuentas with @odata.draft.enabled;
annotate CatalogService.ConfigSolicitantes with @Capabilities.InsertRestrictions.Insertable: true;
annotate CatalogService.ConfigSolicitantes with @Capabilities.UpdateRestrictions.Updatable: true;
annotate CatalogService.ConfigSolicitantes with @Capabilities.DeleteRestrictions.Deletable: true;
annotate CatalogService.ConfigSolicitantes with @UI.CreateEnabled: true;
annotate CatalogService.ConfigSolicitantes @UI.CreateHidden: false;
annotate CatalogService.ConfigSolicitantes with @odata.draft.enabled;
annotate CatalogService.ConfigAprobadores with @Capabilities.InsertRestrictions.Insertable: true;
annotate CatalogService.ConfigAprobadores with @Capabilities.UpdateRestrictions.Updatable: true;
annotate CatalogService.ConfigAprobadores with @Capabilities.DeleteRestrictions.Deletable: true;
annotate CatalogService.ConfigAprobadores with @UI.CreateEnabled: true;
annotate CatalogService.ConfigAprobadores @UI.CreateHidden: false;
annotate CatalogService.ConfigAprobadores with @odata.draft.enabled;
annotate CatalogService.ConfigNotificaciones with @Capabilities.InsertRestrictions.Insertable: false;
annotate CatalogService.ConfigNotificaciones with @Capabilities.UpdateRestrictions.Updatable: true;
annotate CatalogService.ConfigNotificaciones with @Capabilities.DeleteRestrictions.Deletable: false;
annotate CatalogService.ConfigNotificaciones with @UI.CreateEnabled: false;
annotate CatalogService.ConfigNotificaciones @UI.CreateHidden: true;
annotate CatalogService.ConfigNotificaciones @UI.DeleteHidden: true;
annotate CatalogService.ConfigNotificaciones with @odata.draft.enabled;
annotate CatalogService.ConfigNotificaciones with {
    empleado @readonly;
    sector   @readonly;
    cargo    @readonly;
};
annotate CatalogService.AvisoSolicitante with @Capabilities.InsertRestrictions.Insertable: false;
annotate CatalogService.AvisoSolicitante with @Capabilities.UpdateRestrictions.Updatable: true;
annotate CatalogService.AvisoSolicitante with @Capabilities.DeleteRestrictions.Deletable: false;
annotate CatalogService.AvisoSolicitante with @UI.CreateEnabled: false;
annotate CatalogService.AvisoSolicitante @UI.CreateHidden: true;
annotate CatalogService.AvisoSolicitante @UI.DeleteHidden: true;
annotate CatalogService.AvisoSolicitante with @odata.draft.enabled;
annotate CatalogService.AvisoSolicitante with {
    nombre @readonly;
};
annotate GestionaAsientos.Empleados with @Capabilities.InsertRestrictions.Insertable: true;
annotate GestionaAsientos.Empleados with @Capabilities.UpdateRestrictions.Updatable: true;
annotate GestionaAsientos.Empleados with @Capabilities.DeleteRestrictions.Deletable: true;
annotate GestionaAsientos.Empleados with @UI.CreateEnabled: true;
annotate GestionaAsientos.Empleados @UI.CreateHidden: false;
annotate GestionaAsientos.Empleados with @odata.draft.enabled;
annotate CatalogService.ConfigAdjuntosObligatorios with @Capabilities.InsertRestrictions.Insertable: false;
annotate CatalogService.ConfigAdjuntosObligatorios with @Capabilities.UpdateRestrictions.Updatable: true;
annotate CatalogService.ConfigAdjuntosObligatorios with @Capabilities.DeleteRestrictions.Deletable: false;
annotate CatalogService.ConfigAdjuntosObligatorios with @UI.CreateEnabled: false;
annotate CatalogService.ConfigAdjuntosObligatorios @UI.CreateHidden: true;
annotate CatalogService.ConfigAdjuntosObligatorios with @odata.draft.enabled;
