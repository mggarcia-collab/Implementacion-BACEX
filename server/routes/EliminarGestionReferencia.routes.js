import { Router } from "express";
import { conexion, BasesDeDatos } from '../database/database.js'
import sql from 'mssql'
import { requireAuth, requirePermission } from '../middleware/auth.js'
import { registrarActividad } from '../database/authDb.js'

const app = Router();
app.use(requireAuth);

// Fase 1 del módulo unificado de eliminación de Gestión/Referencia Operativa: valida y
// elimina del lado de Hoja de Ruta. Las fases de CFO y Análisis de Red se agregan después,
// bajo el mismo permiso, para que al final el botón único dispare la eliminación en los tres.
const AREA = 'cfo';
const MODULO = 'eliminarGestionReferencia';

// El valor ingresado puede ser un NumeroGestion o un NumeroHojaRuta -- se detecta cuál es y,
// en ambos casos, se resuelve a su NumeroGestion para revisar TODA la Gestión (no solo la
// Hoja de Ruta puntual), porque una SolicitudPago/SolicitudGeneracion a nivel de Gestión
// también debe detener la eliminación aunque esté ligada a otra Hoja de Ruta hermana.
app.post('/validarEliminacionGestionReferencia', requirePermission(AREA, MODULO), async (req, res) => {
    try {
        const valor = String(req.body?.valor || "").trim();
        if (!valor) {
            return res.status(400).json({ Message: "Ingrese un número de Gestión o de Hoja de Ruta." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('valor', sql.VarChar, valor)
            .query(`
                DECLARE @numeroGestion VARCHAR(100)
                DECLARE @tipo VARCHAR(20)

                IF EXISTS (SELECT 1 FROM Gestion WHERE NumeroGestion = @valor)
                BEGIN
                    SET @numeroGestion = @valor
                    SET @tipo = 'gestion'
                END
                ELSE IF EXISTS (SELECT 1 FROM HojaRuta WHERE NumeroHojaRuta = @valor)
                BEGIN
                    SELECT TOP 1 @numeroGestion = NumeroGestion FROM HojaRuta WHERE NumeroHojaRuta = @valor
                    SET @tipo = 'referencia'
                END

                SELECT @tipo AS Tipo, @numeroGestion AS NumeroGestion

                SELECT
                    g.NumeroGestion,
                    g.IsSoftDeleted AS GestionIsSoftDeleted,
                    sg.Id AS SolicitudGeneracionId,
                    sg.IsSoftDeleted AS SolicitudGeneracionIsSoftDeleted,
                    sg.Observacion AS SolicitudGeneracionObservacion,
                    sp.Id AS SolicitudPagoId,
                    sp.IsSoftDeleted AS SolicitudPagoIsSoftDeleted
                FROM Gestion g
                LEFT JOIN SolicitudGeneracion sg ON sg.GestionId = g.Id
                LEFT JOIN SolicitudPago sp ON sp.GestionId = g.Id
                WHERE g.NumeroGestion = @numeroGestion

                SELECT
                    h.Id AS HojaRutaId,
                    h.NumeroHojaRuta,
                    h.IsSoftDeleted AS HojaRutaIsSoftDeleted,
                    h.ObservacionesUad
                FROM HojaRuta h
                WHERE h.NumeroGestion = @numeroGestion

                SELECT
                    h.NumeroHojaRuta,
                    s.Id AS SolicitudId,
                    go.Nombre AS GestorNombre,
                    s.Estado_DisplayName,
                    s.Descripcion,
                    s.IsSoftDeleted AS SolicitudIsSoftDeleted
                FROM HojaRuta h
                LEFT JOIN Solicitud s ON s.HojaRutaId = h.Id
                LEFT JOIN Gestor go ON go.Id = s.GestorAforosId
                WHERE h.NumeroGestion = @numeroGestion

                SELECT
                    h.NumeroHojaRuta,
                    sg2.Id AS SolicitudGeneracionId,
                    go2.Nombre AS GestorNombre,
                    sg2.Estado_DisplayName,
                    sg2.Descripcion,
                    sg2.IsSoftDeleted AS SolicitudGeneracionIsSoftDeleted,
                    sg2.ReferenciaPago
                FROM HojaRuta h
                LEFT JOIN SolicitudGeneracion sg2 ON sg2.HojaRutaId = h.Id
                LEFT JOIN Gestor go2 ON go2.Id = sg2.GestorId
                WHERE h.NumeroGestion = @numeroGestion
            `);

        const [resueltoSet, gestionSet, hojasSet, aforoSet, generacionHojaSet] = resultado.recordsets;
        const resuelto = resueltoSet[0];

        if (!resuelto?.NumeroGestion) {
            return res.status(404).json({ Message: "No se encontró ninguna Gestión ni Hoja de Ruta con ese valor." });
        }

        // SolicitudGeneracion puede estar ligada a la Gestión (sg) y por separado a una de sus
        // Hojas de Ruta (sg2) -- son consultas distintas y una misma solicitud puede salir en
        // ambas, así que se deduplica por Id antes de decidir si bloquea.
        const dedupePorId = (filas, campoId) => {
            const vistos = new Set();
            return filas.filter((f) => {
                if (!f[campoId] || vistos.has(f[campoId])) return false;
                vistos.add(f[campoId]);
                return true;
            });
        };

        const solicitudGeneracionGestionActivas = dedupePorId(gestionSet.filter((f) => f.SolicitudGeneracionId), 'SolicitudGeneracionId')
            .filter((f) => f.SolicitudGeneracionIsSoftDeleted === false);
        const solicitudPagoActivas = dedupePorId(gestionSet.filter((f) => f.SolicitudPagoId), 'SolicitudPagoId')
            .filter((f) => f.SolicitudPagoIsSoftDeleted === false);
        const solicitudesAforoActivas = aforoSet.filter((f) => f.SolicitudId && f.SolicitudIsSoftDeleted === false);
        const solicitudGeneracionPorHojaActivas = dedupePorId(generacionHojaSet.filter((f) => f.SolicitudGeneracionId), 'SolicitudGeneracionId')
            .filter((f) => f.SolicitudGeneracionIsSoftDeleted === false);

        // Fase 2 (CFO): si alguna de las Referencias Operativas (= NumeroHojaRuta) de esta
        // Gestión tiene Documentos activos en CfoNetCore, se bloquea toda la eliminación --
        // regla explícita del negocio: "SalesOrder no se puede eliminar porque hay documentos
        // asociados". CfoNetCore y HojaDeRuta son bases separadas (no se puede hacer JOIN entre
        // ellas), así que se resuelve en dos pasos, igual que referenciasPermitidasPorAduana en
        // Cfo.routes.js.
        const numerosHojaRuta = hojasSet.filter((h) => h.NumeroHojaRuta).map((h) => h.NumeroHojaRuta);
        const salesOrdersPorReferencia = new Map();
        const documentosPorReferencia = new Map();
        if (numerosHojaRuta.length > 0) {
            const poolCfo = await conexion(BasesDeDatos.CfoNetCore);
            const requestCfo = poolCfo.request();
            const parametros = numerosHojaRuta.map((valor, i) => {
                const nombre = `ref${i}`;
                requestCfo.input(nombre, sql.VarChar, valor);
                return `@${nombre}`;
            });
            const resultadoCfo = await requestCfo.query(`
                SELECT [Id], [ReferenciaOperativa]
                FROM [dbo].[SalesOrder]
                WHERE [ReferenciaOperativa] IN (${parametros.join(", ")}) AND [IsSoftDeleted] = 0

                SELECT
                    d.Id AS DocumentoId,
                    d.ReferenciaOperativa,
                    d.Discriminator AS TipoDocumento,
                    d.TotalMonto AS Monto,
                    d.CreatedDate AS Fecha,
                    c.Nombre AS Cliente,
                    pr.Nombre AS Proveedor
                FROM [dbo].[Documento] d
                LEFT JOIN [dbo].[Cliente] c ON d.ClienteId = c.Id
                LEFT JOIN [dbo].[Proveedor] pr ON d.ProveedorId = pr.Id
                WHERE d.ReferenciaOperativa IN (${parametros.join(", ")}) AND d.IsSoftDeleted = 0
                ORDER BY d.ReferenciaOperativa, d.CreatedDate
            `);
            const [salesOrdersSet, documentosSet] = resultadoCfo.recordsets;
            for (const s of salesOrdersSet) salesOrdersPorReferencia.set(s.ReferenciaOperativa, s.Id);
            for (const d of documentosSet) {
                if (!documentosPorReferencia.has(d.ReferenciaOperativa)) documentosPorReferencia.set(d.ReferenciaOperativa, []);
                documentosPorReferencia.get(d.ReferenciaOperativa).push({
                    documentoId: d.DocumentoId,
                    tipoDocumento: d.TipoDocumento,
                    monto: d.Monto,
                    fecha: d.Fecha,
                    cliente: d.Cliente,
                    proveedor: d.Proveedor,
                });
            }
        }

        // Independiente de si ya está bloqueado por solicitudes de permisos -- el usuario pidió
        // explícitamente que esto se muestre siempre, para ver de una vez todo lo que impide la
        // eliminación en vez de tener que resolver una cosa a la vez.
        const documentosAsociados = numerosHojaRuta
            .filter((numeroHojaRuta) => (documentosPorReferencia.get(numeroHojaRuta) || []).length > 0)
            .map((numeroHojaRuta) => ({
                numeroHojaRuta,
                cantidad: documentosPorReferencia.get(numeroHojaRuta).length,
                documentos: documentosPorReferencia.get(numeroHojaRuta),
            }));

        // Fase 3 (MLR / Análisis de Red): la Gestión completa tiene un único GestionId en
        // AnalisisDeRed -- mismo patrón de resolución que solicitudesAsociadas en
        // Analisis.routes.js (ReferenciaOperativa.Referencia = NumeroGestion). Si tiene Eventos
        // abiertos (EventoPorSitioOSegmento) ligados, hay que consultar antes de eliminar: ese
        // mismo borrado, al aprobarse, elimina en cascada en Análisis de Red, Seguimiento y
        // HotTeam (Portal Clientes) -- un solo API y un solo JSON para los tres sistemas.
        // La tabla ReferenciaOperativa de AnalisisDeRed no tiene índice sobre Referencia y a
        // veces tarda 20s+ (o supera el requestTimeout de 60s) -- si esta consulta falla no debe
        // tumbar TODA la validación (Aforo/CFO ya resueltos arriba), así que se aísla en su
        // propio try/catch y, ante la duda, se bloquea en vez de asumir que no hay nada ligado.
        let gestionIdRed = null;
        let eventosAbiertosDetalle = [];
        let errorConsultaRed = null;
        try {
            const poolRed = await conexion(BasesDeDatos.AnalisisDeRed);
            const infoGestionRed = await poolRed.request()
                .input('gestion', sql.VarChar, resuelto.NumeroGestion)
                .query(`
                    SELECT TOP 1 GestionId
                    FROM ReferenciaOperativa
                    WHERE Referencia = @gestion AND IsSoftDeleted = 0
                    ORDER BY CreatedDate DESC
                `);
            gestionIdRed = infoGestionRed.recordset[0]?.GestionId || null;

            if (gestionIdRed) {
                const respEventos = await fetch("https://analisisderedapi.vesta-accelerate.com/api/EventoPorSitioOSegmentoCrudApi/GetEventosAbiertosByGestionesId", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ GestionesId: [{ Id: gestionIdRed }] })
                });
                if (respEventos.ok) {
                    const dataEventos = await respEventos.json().catch(() => null);
                    const eventosAbiertos = Array.isArray(dataEventos) ? dataEventos : (dataEventos ? [dataEventos] : []);
                    eventosAbiertosDetalle = eventosAbiertos.map((e) => ({
                        eventoId: e.Id,
                        tipo: e.EventoTipoDescripcion,
                        sitio: e.SitioNombre,
                        segmento: e.SegmentoDescripcion,
                        inicio: e.Inicio,
                        creadoPor: e.CreatedByNombre,
                        observacion: e.Observacion,
                    }));
                } else {
                    console.error(`GetEventosAbiertosByGestionesId → HTTP ${respEventos.status} para GestionId=${gestionIdRed}`);
                    errorConsultaRed = `No se pudo consultar Eventos abiertos en Análisis de Red (Error ${respEventos.status}). Intente validar de nuevo.`;
                }
            }
        } catch (errorRed) {
            console.error("Error al consultar Análisis de Red en validarEliminacionGestionReferencia:", errorRed);
            errorConsultaRed = "No se pudo verificar Análisis de Red/Seguimiento/HotTeam (tiempo de espera agotado). Intente validar de nuevo.";
        }

        const bloqueado = solicitudGeneracionGestionActivas.length > 0
            || solicitudPagoActivas.length > 0
            || solicitudesAforoActivas.length > 0
            || solicitudGeneracionPorHojaActivas.length > 0
            || documentosAsociados.length > 0
            || eventosAbiertosDetalle.length > 0
            || !!errorConsultaRed;

        return res.json({
            tipo: resuelto.Tipo,
            numeroGestion: resuelto.NumeroGestion,
            hojasRuta: hojasSet.filter((h) => h.NumeroHojaRuta).map((h) => ({
                numeroHojaRuta: h.NumeroHojaRuta,
                isSoftDeleted: h.HojaRutaIsSoftDeleted,
                observacionesUad: h.ObservacionesUad,
                tieneSalesOrder: salesOrdersPorReferencia.has(h.NumeroHojaRuta),
                tieneGestionAnalisisRed: !!gestionIdRed,
            })),
            bloqueado,
            detalle: {
                solicitudGeneracionGestion: solicitudGeneracionGestionActivas,
                solicitudPago: solicitudPagoActivas,
                solicitudesAforo: solicitudesAforoActivas,
                solicitudGeneracionPorHoja: solicitudGeneracionPorHojaActivas,
                documentosAsociados,
                eventosAbiertos: eventosAbiertosDetalle,
                errorConsultaRed,
            }
        });

    } catch (error) {
        console.error("Error en validarEliminacionGestionReferencia:", error);
        return res.status(500).json({ Message: "Error al validar la Gestión/Referencia", Error: error.message });
    }
});

// Elimina, vía el swagger de Hoja de Ruta (HojaRutaService/DeleteHojaRutaSolicitudesPorNumHojaRuta),
// cada Hoja de Ruta ya validada como libre de solicitudes activas, y (Fase 2) su SalesOrder en
// CFO si existe una. Antes de llamar a cada servicio externo se revalida el bloqueo por si algo
// cambió entre la búsqueda y el click de eliminar (p. ej. alguien generó una Solicitud o un
// Documento nuevo mientras tanto).
app.post('/eliminarHojaRutaSolicitudes', requirePermission(AREA, MODULO), async (req, res) => {
    try {
        const observacionesUad = String(req.body?.observacionesUad || "").trim();
        const modifiedBy = String(req.body?.ModifiedBy || "").trim();
        const lista = Array.isArray(req.body?.hojasRuta)
            ? [...new Set(req.body.hojasRuta.map((v) => String(v || "").trim()).filter(Boolean))]
            : [];

        if (lista.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos una Hoja de Ruta a eliminar." });
        }
        if (!observacionesUad) {
            return res.status(400).json({ Message: "Debe indicar la Observación (motivo) de la eliminación." });
        }
        if (!modifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const poolCfo = await conexion(BasesDeDatos.CfoNetCore);
        const poolRed = await conexion(BasesDeDatos.AnalisisDeRed);
        const eliminadas = [];
        const errores = [];
        const advertenciasCfo = [];
        const advertenciasMlr = [];
        // Varias Hojas de Ruta de esta llamada pueden pertenecer a la misma Gestión y por lo
        // tanto compartir el mismo GestionId en Análisis de Red -- se elimina una sola vez.
        const gestionesRedEliminadas = new Set();

        for (const numeroHojaRuta of lista) {
            try {
                const infoHoja = await pool.request()
                    .input('numeroHojaRuta', sql.VarChar, numeroHojaRuta)
                    .query(`SELECT NumeroGestion FROM HojaRuta WHERE NumeroHojaRuta = @numeroHojaRuta`);
                const numeroGestion = infoHoja.recordset[0]?.NumeroGestion;
                if (!numeroGestion) {
                    errores.push({ numeroHojaRuta, error: "No se encontró esa Hoja de Ruta." });
                    continue;
                }

                const chequeoBloqueo = await pool.request()
                    .input('numeroGestion', sql.VarChar, numeroGestion)
                    .query(`
                        SELECT COUNT(*) AS Total FROM (
                            SELECT sg.Id FROM Gestion g INNER JOIN SolicitudGeneracion sg ON sg.GestionId = g.Id
                                WHERE g.NumeroGestion = @numeroGestion AND sg.IsSoftDeleted = 0
                            UNION ALL
                            SELECT sp.Id FROM Gestion g INNER JOIN SolicitudPago sp ON sp.GestionId = g.Id
                                WHERE g.NumeroGestion = @numeroGestion AND sp.IsSoftDeleted = 0
                            UNION ALL
                            SELECT s.Id FROM HojaRuta h INNER JOIN Solicitud s ON s.HojaRutaId = h.Id
                                WHERE h.NumeroGestion = @numeroGestion AND s.IsSoftDeleted = 0
                            UNION ALL
                            SELECT sg2.Id FROM HojaRuta h INNER JOIN SolicitudGeneracion sg2 ON sg2.HojaRutaId = h.Id
                                WHERE h.NumeroGestion = @numeroGestion AND sg2.IsSoftDeleted = 0
                        ) t
                    `);
                if ((chequeoBloqueo.recordset[0]?.Total || 0) > 0) {
                    errores.push({ numeroHojaRuta, error: "Tiene solicitudes de permisos activas; consulte con CFO antes de eliminar." });
                    continue;
                }

                // Fase 2 (CFO): si hay Documentos activos ligados a esta Referencia Operativa,
                // no se elimina nada (ni el SalesOrder ni, por consistencia, la Hoja de Ruta).
                const chequeoCfo = await poolCfo.request()
                    .input('referencia', sql.VarChar, numeroHojaRuta)
                    .query(`SELECT COUNT(*) AS DocumentosActivos FROM [dbo].[Documento] WHERE [ReferenciaOperativa] = @referencia AND [IsSoftDeleted] = 0`);
                if ((chequeoCfo.recordset[0]?.DocumentosActivos || 0) > 0) {
                    errores.push({ numeroHojaRuta, error: "SalesOrder no se puede eliminar porque hay documentos asociados." });
                    continue;
                }

                const salesOrderInfo = await poolCfo.request()
                    .input('referencia', sql.VarChar, numeroHojaRuta)
                    .query(`SELECT TOP 1 [Id] FROM [dbo].[SalesOrder] WHERE [ReferenciaOperativa] = @referencia AND [IsSoftDeleted] = 0`);
                const salesOrderId = salesOrderInfo.recordset[0]?.Id || null;

                // Fase 3 (MLR / Análisis de Red): revalida Eventos abiertos justo antes de
                // eliminar, por si algo cambió entre la búsqueda y el click de eliminar.
                const infoGestionRed = await poolRed.request()
                    .input('gestion', sql.VarChar, numeroGestion)
                    .query(`SELECT TOP 1 GestionId FROM ReferenciaOperativa WHERE Referencia = @gestion AND IsSoftDeleted = 0 ORDER BY CreatedDate DESC`);
                const gestionIdRed = infoGestionRed.recordset[0]?.GestionId || null;

                if (gestionIdRed) {
                    const respEventosChequeo = await fetch("https://analisisderedapi.vesta-accelerate.com/api/EventoPorSitioOSegmentoCrudApi/GetEventosAbiertosByGestionesId", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ GestionesId: [{ Id: gestionIdRed }] })
                    });
                    if (respEventosChequeo.ok) {
                        const dataEventosChequeo = await respEventosChequeo.json().catch(() => null);
                        const listaEventosChequeo = Array.isArray(dataEventosChequeo) ? dataEventosChequeo : (dataEventosChequeo ? [dataEventosChequeo] : []);
                        if (listaEventosChequeo.length > 0) {
                            errores.push({ numeroHojaRuta, error: "MLR no se puede eliminar porque hay Eventos abiertos en Análisis de Red/Seguimiento/HotTeam asociados a la Gestión." });
                            continue;
                        }
                    }
                }

                const resp = await fetch("https://hojaderutaanexoapi.vesta-accelerate.com/api/HojaRutaService/DeleteHojaRutaSolicitudesPorNumHojaRuta", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ NumeroHojaRuta: numeroHojaRuta, ObservacionesUad: observacionesUad })
                });

                if (!resp.ok) {
                    const errData = await resp.text();
                    console.error(`HojaRutaService/DeleteHojaRutaSolicitudesPorNumHojaRuta → HTTP ${resp.status} para ${numeroHojaRuta}:`, errData);
                    errores.push({ numeroHojaRuta, error: `Error ${resp.status} del servicio de Hoja de Ruta` });
                    continue;
                }

                const data = await resp.json().catch(() => null);
                console.log(`HojaRutaService/DeleteHojaRutaSolicitudesPorNumHojaRuta → ${numeroHojaRuta}:`, JSON.stringify(data));

                // Si existe una SalesOrder para esta Referencia, se elimina también en CFO. Un
                // fallo aquí NO revierte la eliminación de la Hoja de Ruta (ya ocurrió) -- se
                // reporta aparte como advertencia para que se revise manualmente en CFO.
                if (salesOrderId) {
                    const respCfo = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/Delete", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ Id: salesOrderId, ModifiedBy: modifiedBy, Observacion: observacionesUad })
                    });
                    if (!respCfo.ok) {
                        const errDataCfo = await respCfo.text();
                        console.error(`SalesOrder/Delete → HTTP ${respCfo.status} para ${numeroHojaRuta}:`, errDataCfo);
                        advertenciasCfo.push({ numeroHojaRuta, error: `Se eliminó la Hoja de Ruta, pero no se pudo eliminar la SalesOrder en CFO (Error ${respCfo.status}).` });
                    } else {
                        const dataCfo = await respCfo.json().catch(() => null);
                        if (dataCfo?.IsValid === false) {
                            advertenciasCfo.push({ numeroHojaRuta, error: "Se eliminó la Hoja de Ruta, pero CFO rechazó la eliminación de la SalesOrder." });
                        }
                    }
                }

                // Fase 3 (MLR): si existe Gestión en Análisis de Red, se elimina también -- un
                // solo llamado que borra en cascada en Análisis de Red, Seguimiento y HotTeam
                // (Portal Clientes). Varias Hojas de Ruta de esta misma Gestión comparten el
                // mismo GestionId, así que solo se llama una vez. Igual que con CFO: un fallo
                // aquí no revierte lo ya eliminado, se reporta aparte como advertencia.
                let gestionRedFueEliminadaAqui = false;
                if (gestionIdRed && !gestionesRedEliminadas.has(gestionIdRed)) {
                    gestionesRedEliminadas.add(gestionIdRed);
                    const respRed = await fetch("https://analisisderedapi.vesta-accelerate.com/api/GestionCrudApi/DeleteGestionByLstId", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ GestionLstId: [gestionIdRed], UsuarioId: modifiedBy })
                    });
                    if (!respRed.ok) {
                        const errDataRed = await respRed.text();
                        console.error(`GestionCrudApi/DeleteGestionByLstId → HTTP ${respRed.status} para ${numeroHojaRuta}:`, errDataRed);
                        advertenciasMlr.push({ numeroHojaRuta, error: `Se eliminó la Hoja de Ruta, pero no se pudo eliminar la Gestión en Análisis de Red/Seguimiento/HotTeam (Error ${respRed.status}).` });
                    } else {
                        const dataRed = await respRed.json().catch(() => null);
                        if (dataRed?.IsValid === false) {
                            advertenciasMlr.push({ numeroHojaRuta, error: "Se eliminó la Hoja de Ruta, pero el servicio de Análisis de Red rechazó la eliminación de la Gestión." });
                        } else {
                            gestionRedFueEliminadaAqui = true;
                        }
                    }
                }

                const partesAccion = ["Eliminó la Hoja de Ruta y sus Solicitudes asociadas"];
                if (salesOrderId) partesAccion.push("su SalesOrder en CFO");
                if (gestionRedFueEliminadaAqui) partesAccion.push("su Gestión en Análisis de Red/Seguimiento/HotTeam");
                registrarActividad({
                    usuarioId: req.user.id,
                    usuarioNombre: req.user.nombreCompleto,
                    areaKey: AREA,
                    areaLabel: "CFO / Finanzas",
                    moduloKey: MODULO,
                    moduloLabel: "Eliminar Gestión / Referencia",
                    accion: partesAccion.length > 1 ? `${partesAccion[0]}, y ${partesAccion.slice(1).join(" y ")}` : partesAccion[0],
                    referencia: numeroHojaRuta,
                    despues: { ObservacionesUad: observacionesUad },
                });

                eliminadas.push(numeroHojaRuta);
            } catch (errorInterno) {
                errores.push({ numeroHojaRuta, error: errorInterno.message });
            }
        }

        if (errores.length > 0 && eliminadas.length === 0) {
            return res.status(400).json({ Message: "No se pudo eliminar ninguna Hoja de Ruta.", Errores: errores });
        }
        if (errores.length > 0 || advertenciasCfo.length > 0 || advertenciasMlr.length > 0) {
            const partesMensaje = [`Se eliminaron ${eliminadas.length} de ${lista.length} Hoja(s) de Ruta.`];
            if (errores.length > 0) partesMensaje.push(`${errores.length} fallaron.`);
            if (advertenciasCfo.length > 0) partesMensaje.push(`${advertenciasCfo.length} SalesOrder no se pudieron eliminar en CFO.`);
            if (advertenciasMlr.length > 0) partesMensaje.push(`${advertenciasMlr.length} Gestión(es) no se pudieron eliminar en Análisis de Red/Seguimiento/HotTeam.`);
            return res.status(207).json({
                Message: partesMensaje.join(" "),
                Eliminadas: eliminadas,
                Errores: errores,
                AdvertenciasCfo: advertenciasCfo,
                AdvertenciasMlr: advertenciasMlr,
            });
        }
        return res.json({
            Message: `Se eliminó con éxito ${eliminadas.length === 1 ? "la Hoja de Ruta (y su SalesOrder en CFO y su Gestión en Análisis de Red/Seguimiento/HotTeam, si existían)" : `las ${eliminadas.length} Hojas de Ruta (y sus SalesOrders en CFO y sus Gestiones en Análisis de Red/Seguimiento/HotTeam, si existían)`}.`,
            Eliminadas: eliminadas,
        });

    } catch (error) {
        console.error("Error en eliminarHojaRutaSolicitudes:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

export default app;
