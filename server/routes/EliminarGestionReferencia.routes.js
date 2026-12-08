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

        const bloqueado = solicitudGeneracionGestionActivas.length > 0
            || solicitudPagoActivas.length > 0
            || solicitudesAforoActivas.length > 0
            || solicitudGeneracionPorHojaActivas.length > 0;

        return res.json({
            tipo: resuelto.Tipo,
            numeroGestion: resuelto.NumeroGestion,
            hojasRuta: hojasSet.filter((h) => h.NumeroHojaRuta).map((h) => ({
                numeroHojaRuta: h.NumeroHojaRuta,
                isSoftDeleted: h.HojaRutaIsSoftDeleted,
                observacionesUad: h.ObservacionesUad,
            })),
            bloqueado,
            detalle: {
                solicitudGeneracionGestion: solicitudGeneracionGestionActivas,
                solicitudPago: solicitudPagoActivas,
                solicitudesAforo: solicitudesAforoActivas,
                solicitudGeneracionPorHoja: solicitudGeneracionPorHojaActivas,
            }
        });

    } catch (error) {
        console.error("Error en validarEliminacionGestionReferencia:", error);
        return res.status(500).json({ Message: "Error al validar la Gestión/Referencia", Error: error.message });
    }
});

// Elimina, vía el swagger de Hoja de Ruta (HojaRutaService/DeleteHojaRutaSolicitudesPorNumHojaRuta),
// cada Hoja de Ruta ya validada como libre de solicitudes activas. Antes de llamar al
// servicio externo se revalida el bloqueo por si algo cambió entre la búsqueda y el click
// de eliminar (p. ej. alguien generó una Solicitud nueva mientras tanto).
app.post('/eliminarHojaRutaSolicitudes', requirePermission(AREA, MODULO), async (req, res) => {
    try {
        const observacionesUad = String(req.body?.observacionesUad || "").trim();
        const lista = Array.isArray(req.body?.hojasRuta)
            ? [...new Set(req.body.hojasRuta.map((v) => String(v || "").trim()).filter(Boolean))]
            : [];

        if (lista.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos una Hoja de Ruta a eliminar." });
        }
        if (!observacionesUad) {
            return res.status(400).json({ Message: "Debe indicar la Observación (motivo) de la eliminación." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const eliminadas = [];
        const errores = [];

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

                registrarActividad({
                    usuarioId: req.user.id,
                    usuarioNombre: req.user.nombreCompleto,
                    areaKey: AREA,
                    areaLabel: "CFO / Finanzas",
                    moduloKey: MODULO,
                    moduloLabel: "Eliminar Gestión / Referencia",
                    accion: "Eliminó la Hoja de Ruta y sus Solicitudes asociadas",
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
        if (errores.length > 0) {
            return res.status(207).json({
                Message: `Se eliminaron ${eliminadas.length} de ${lista.length} Hoja(s) de Ruta; el resto falló.`,
                Eliminadas: eliminadas,
                Errores: errores,
            });
        }
        return res.json({
            Message: `Se eliminó con éxito ${eliminadas.length === 1 ? "la Hoja de Ruta" : `las ${eliminadas.length} Hojas de Ruta`}.`,
            Eliminadas: eliminadas,
        });

    } catch (error) {
        console.error("Error en eliminarHojaRutaSolicitudes:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

export default app;
