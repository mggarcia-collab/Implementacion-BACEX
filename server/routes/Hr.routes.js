import { Router } from "express";
import { conexion, BasesDeDatos } from '../database/database.js'
import sql from 'mssql'
import { requireAuth, requirePermission } from '../middleware/auth.js'
import { registrarActividad } from '../database/authDb.js'

const app = Router();
app.use(requireAuth);

// Los métodos de creación de HojaRutaApi (Solicitud/Create, CriterioSolicitudGeneracion/Create,
// etc.) responden con su propio sobre {IsValid, Message, Messages, Exception, ...} -- el fallo
// puede venir como HTTP no-2xx o como 200 con IsValid:false. El Message (y Messages, si trae)
// es lo único que de verdad explica la razón real (ej. el mensaje de la excepción de EF Core
// cuando algún Id no existe) -- se usa tal cual en vez de un "Error 400" genérico.
async function extraerMensajeErrorHojaRutaApi(resp) {
    const crudo = await resp.text();
    let cuerpo = null;
    try { cuerpo = JSON.parse(crudo); } catch (_) { /* no era JSON */ }

    const fallo = !resp.ok || cuerpo?.IsValid === false;
    if (!fallo) return { fallo, cuerpo };

    const mensajesExtra = Array.isArray(cuerpo?.Messages) ? cuerpo.Messages.filter(Boolean) : [];
    const mensaje = [cuerpo?.Message, ...mensajesExtra].filter(Boolean).join(" — ")
        || `El servicio de Hoja de Ruta devolvió un error (HTTP ${resp.status}).`;
    return { fallo, mensaje, crudo };
}

// Catálogo de Aduana para los buscadores de "Aduana de Ingreso"/"Aduana" (Crear Solicitud de
// Permiso, Crear Criterio DTI): no existe una tabla Aduana propia en HojaDeRuta, así que se arma
// con los (Id, Descripción) ya usados en Gestor y en SolicitudGeneracion. El mismo AduanaId real
// aparece con varias variantes de texto ("AMATILLO", "ADUANA TERRESTRE EL AMATILLO HN", etc.) --
// se agrupa por Id y se muestra solo la variante más completa (la de texto más largo, ej.
// "ADUANA TERRESTRE EL AMATILLO HN" en vez de solo "AMATILLO"), para no listar la misma Aduana
// varias veces ni con un nombre ambiguo (confirmado con un caso real: "amatillo" devolvía 6 filas
// para solo 2 Aduanas distintas).
const QUERY_BUSCAR_ADUANA = `
    WITH Candidatos AS (
        SELECT AduanaId, AduanaDescripcion
        FROM Gestor
        WHERE AduanaId IS NOT NULL AND AduanaId <> '' AND AduanaDescripcion IS NOT NULL AND AduanaDescripcion <> '' AND AduanaDescripcion LIKE @query
        UNION ALL
        SELECT AduanaIngresoId, AduanaIngresoDescripcion
        FROM SolicitudGeneracion
        WHERE AduanaIngresoId IS NOT NULL AND AduanaIngresoId <> '' AND AduanaIngresoDescripcion IS NOT NULL AND AduanaIngresoDescripcion <> '' AND AduanaIngresoDescripcion LIKE @query
    ),
    Agrupado AS (
        SELECT
            AduanaId, AduanaDescripcion,
            ROW_NUMBER() OVER (PARTITION BY AduanaId ORDER BY LEN(AduanaDescripcion) DESC, COUNT(*) DESC) AS Orden
        FROM Candidatos
        GROUP BY AduanaId, AduanaDescripcion
    )
    SELECT TOP 15 AduanaId AS Id, AduanaDescripcion AS Descripcion
    FROM Agrupado
    WHERE Orden = 1
    ORDER BY Descripcion
`;

app.post('/hojaRutaPorReferencia', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const { referencia } = req.body;
        if (!referencia) {
            return res.status(400).json({ Message: "La referencia operativa es requerida." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT TOP 1
                    NumeroHojaRuta,
                    NumeroGestion,
                    AduanaId,
                    AduanaDescripcion,
                    ClienteId,
                    ClienteDescripcion,
                    IsSoftDeleted
                FROM HojaRuta
                WHERE NumeroHojaRuta = @referencia
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en hojaRutaPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener datos de hoja de ruta", Error: error.message });
    }
});

app.post('/hojaRutaEjemplo', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const { clienteId, aduanaId, gestionPrefix, excluirNumeroHojaRuta } = req.body;
        if (!clienteId || !aduanaId || !gestionPrefix) {
            return res.status(400).json({ Message: "clienteId, aduanaId y gestionPrefix son requeridos." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('clienteId', sql.VarChar, clienteId)
            .input('aduanaId', sql.VarChar, aduanaId)
            .input('gestionPrefix', sql.VarChar, `${gestionPrefix}%`)
            .input('excluir', sql.VarChar, excluirNumeroHojaRuta || '')
            .query(`
                SELECT TOP 10
                    NumeroHojaRuta,
                    NumeroGestion,
                    AduanaId,
                    AduanaDescripcion,
                    ClienteId,
                    ClienteDescripcion
                FROM [dbo].[HojaRuta]
                WHERE ClienteId = @clienteId
                  AND AduanaId = @aduanaId
                  AND IsSoftDeleted = 0
                  AND NumeroGestion LIKE @gestionPrefix
                  AND NumeroHojaRuta <> @excluir
                ORDER BY CreatedDate DESC
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en hojaRutaEjemplo:", error);
        return res.status(500).json({ Message: "Error al obtener datos de HR de ejemplo", Error: error.message });
    }
});

// Resuelve la Aduana/Cliente de una Referencia Operativa para el módulo Cuadrilla, bajo su
// propio permiso (en vez de reusar 'cambio') para no atar su acceso al de Cambio de Componente.
app.post('/aduanaPorReferenciaCuadrilla', requirePermission('cfo', 'cuadrilla'), async (req, res) => {
    try {
        const { referencia } = req.body;
        if (!referencia) {
            return res.status(400).json({ Message: "La referencia operativa es requerida." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT TOP 1
                    NumeroHojaRuta,
                    NumeroGestion,
                    AduanaId,
                    AduanaDescripcion,
                    ClienteId,
                    ClienteDescripcion,
                    IsSoftDeleted
                FROM HojaRuta
                WHERE NumeroHojaRuta = @referencia
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en aduanaPorReferenciaCuadrilla:", error);
        return res.status(500).json({ Message: "Error al obtener datos de hoja de ruta", Error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Crear Solicitud de Aforo -- llama al método externo de Hoja de Ruta
// (POST /api/Solicitud/Create, en https://hojaderutaapi.vesta-accelerate.com,
// confirmado contra su swagger.json: no exige autenticación, sólo Content-Type
// JSON). TipoSolicitudId, HojaRutaId y GestorId deben ser el Id real de cada
// catálogo/tabla en la base HojaDeRuta -- se resuelven aquí antes de llamar.
// ---------------------------------------------------------------------------
const AREA_AFORO = 'hojaDeRuta';
const MODULO_AFORO = 'crearSolicitudAforo';

app.post('/crearSolicitudAforoInit', requirePermission(AREA_AFORO, MODULO_AFORO), async (req, res) => {
    try {
        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request().query(`
            SELECT Id, Descripcion FROM TipoSolicitud WHERE IsSoftDeleted = 0 ORDER BY Descripcion
        `);
        return res.json({ tiposSolicitud: resultado.recordset });
    } catch (error) {
        console.error("Error en crearSolicitudAforoInit:", error);
        return res.status(500).json({ Message: "Error al cargar los catálogos", Error: error.message });
    }
});

app.post('/crearSolicitudAforoPorReferencia', requirePermission(AREA_AFORO, MODULO_AFORO), async (req, res) => {
    try {
        const referencia = String(req.body?.referencia || "").trim();
        if (!referencia) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT TOP 1
                    Id, NumeroHojaRuta, NumeroGestion, AduanaDescripcion, ClienteDescripcion, IsSoftDeleted,
                    Factura, ProveedorDescripcion
                FROM HojaRuta
                WHERE NumeroHojaRuta = @referencia
            `);

        const hoja = resultado.recordset[0];
        if (!hoja) {
            return res.status(404).json({ Message: "No se encontró ninguna Hoja de Ruta con esa Referencia Operativa." });
        }
        if (hoja.IsSoftDeleted) {
            return res.status(400).json({ Message: "Esa Hoja de Ruta está eliminada." });
        }

        return res.json(hoja);
    } catch (error) {
        console.error("Error en crearSolicitudAforoPorReferencia:", error);
        return res.status(500).json({ Message: "Error al buscar la Hoja de Ruta", Error: error.message });
    }
});

app.post('/crearSolicitudAforoBuscarGestor', requirePermission(AREA_AFORO, MODULO_AFORO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) {
            return res.json([]);
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, SitioVestaNombre, Tipo_DisplayName
                FROM Gestor
                WHERE IsSoftDeleted = 0 AND Nombre LIKE @query
                ORDER BY Nombre
            `);

        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearSolicitudAforoBuscarGestor:", error);
        return res.status(500).json({ Message: "Error al buscar el Gestor", Error: error.message });
    }
});

app.post('/crearSolicitudAforoCrear', requirePermission(AREA_AFORO, MODULO_AFORO), async (req, res) => {
    try {
        const {
            tipoSolicitudId, descripcion, hojaRutaId, numeroHojaRuta,
            gestorId, gestorNombre, fecha, factura, proveedor
        } = req.body || {};

        if (!tipoSolicitudId) {
            return res.status(400).json({ Message: "Debe seleccionar el Tipo de Solicitud." });
        }
        if (!hojaRutaId) {
            return res.status(400).json({ Message: "Debe indicar y validar la Referencia Operativa." });
        }
        if (!gestorId) {
            return res.status(400).json({ Message: "Debe seleccionar el Gestor." });
        }
        if (!fecha) {
            return res.status(400).json({ Message: "Debe indicar la Fecha." });
        }

        const resp = await fetch("https://hojaderutaapi.vesta-accelerate.com/api/Solicitud/Create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                TipoSolicitudId: Number(tipoSolicitudId),
                Descripcion: descripcion || null,
                HojaRutaId: hojaRutaId,
                GestorId: gestorId,
                Fecha: fecha,
                Factura: factura || null,
                Proveedor: proveedor || null,
            })
        });

        const resultadoExterno = await extraerMensajeErrorHojaRutaApi(resp);
        if (resultadoExterno.fallo) {
            console.error(`Solicitud/Create → HTTP ${resp.status} para HR ${numeroHojaRuta}:`, resultadoExterno.crudo);
            return res.status(400).json({ Message: resultadoExterno.mensaje });
        }

        const data = resultadoExterno.cuerpo;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: AREA_AFORO,
            areaLabel: "Hoja de Ruta",
            moduloKey: MODULO_AFORO,
            moduloLabel: "Crear Solicitud de Aforo",
            accion: "Creó una Solicitud de Aforo",
            referencia: numeroHojaRuta || hojaRutaId,
            despues: {
                TipoSolicitudId: tipoSolicitudId, Descripcion: descripcion,
                GestorId: gestorId, GestorNombre: gestorNombre,
                Fecha: fecha, Factura: factura, Proveedor: proveedor
            },
        });

        return res.json({ Message: "✓ Solicitud de Aforo creada con éxito.", Data: data });

    } catch (error) {
        console.error("Error en crearSolicitudAforoCrear:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Crear Criterio de Solicitud de Permiso -- llama al método externo
// POST /api/CriterioSolicitudGeneracion/Create (mismo host hojaderutaapi, sin
// autenticación, confirmado contra su swagger.json). Cliente y Proveedor son
// Persona de la base Personas (Cliente = Discriminator 'PersonaJuridicaCliente',
// confirmado contra los 66 Clientes usados en los criterios ya existentes;
// Proveedor = 'PersonaProveedor' o 'PersonaJuridicaProveedor', ambas variantes
// de proveedor). GestorPermisosId se filtra a Discriminator 'GestorPermisos'
// (a diferencia del GestorId genérico de Solicitud/Create, aquí el propio
// nombre del campo exige ese tipo específico, y los criterios existentes lo
// confirman al 100%).
// ---------------------------------------------------------------------------
const AREA_CRITERIO = 'hojaDeRuta';
const MODULO_CRITERIO = 'crearCriterioSolicitudPermiso';

app.post('/crearCriterioSolicitudPermisoInit', requirePermission(AREA_CRITERIO, MODULO_CRITERIO), async (req, res) => {
    try {
        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request().query(`
            SELECT Id, Descripcion FROM TipoDocumentosGeneracion WHERE IsSoftDeleted = 0 ORDER BY Descripcion
        `);
        return res.json({ tiposDocumentosGeneracion: resultado.recordset });
    } catch (error) {
        console.error("Error en crearCriterioSolicitudPermisoInit:", error);
        return res.status(500).json({ Message: "Error al cargar los catálogos", Error: error.message });
    }
});

app.post('/crearCriterioSolicitudPermisoBuscarCliente', requirePermission(AREA_CRITERIO, MODULO_CRITERIO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, RazonSocial, PaisDescripcion
                FROM Persona
                WHERE IsSoftDeleted = 0 AND Discriminator = 'PersonaJuridicaCliente' AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioSolicitudPermisoBuscarCliente:", error);
        return res.status(500).json({ Message: "Error al buscar el Cliente", Error: error.message });
    }
});

app.post('/crearCriterioSolicitudPermisoBuscarProveedor', requirePermission(AREA_CRITERIO, MODULO_CRITERIO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, RazonSocial, PaisDescripcion
                FROM Persona
                WHERE IsSoftDeleted = 0 AND Discriminator IN ('PersonaProveedor', 'PersonaJuridicaProveedor') AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioSolicitudPermisoBuscarProveedor:", error);
        return res.status(500).json({ Message: "Error al buscar el Proveedor", Error: error.message });
    }
});

app.post('/crearCriterioSolicitudPermisoBuscarGestor', requirePermission(AREA_CRITERIO, MODULO_CRITERIO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, SitioVestaNombre
                FROM Gestor
                WHERE IsSoftDeleted = 0 AND Discriminator = 'GestorPermisos' AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioSolicitudPermisoBuscarGestor:", error);
        return res.status(500).json({ Message: "Error al buscar el Gestor de Permisos", Error: error.message });
    }
});

app.post('/crearCriterioSolicitudPermisoCrear', requirePermission(AREA_CRITERIO, MODULO_CRITERIO), async (req, res) => {
    try {
        const {
            clienteId, clienteDescripcion, proveedorId, proveedorDescripcion,
            tipoDocumentosGeneracionId, tipoDocumentosGeneracionDescripcion, gestorPermisosId
        } = req.body || {};

        if (!clienteId) {
            return res.status(400).json({ Message: "Debe seleccionar el Cliente." });
        }
        if (!tipoDocumentosGeneracionId) {
            return res.status(400).json({ Message: "Debe seleccionar el Tipo de Documento de Generación." });
        }
        if (!gestorPermisosId) {
            return res.status(400).json({ Message: "Debe seleccionar el Gestor de Permisos." });
        }

        const resp = await fetch("https://hojaderutaapi.vesta-accelerate.com/api/CriterioSolicitudGeneracion/Create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                ClienteId: clienteId,
                ClienteDescripcion: clienteDescripcion || null,
                ProveedorId: proveedorId || null,
                ProveedorDescripcion: proveedorDescripcion || null,
                TipoDocumentosGeneracionId: Number(tipoDocumentosGeneracionId),
                TipoDocumentosGeneracionDescripcion: tipoDocumentosGeneracionDescripcion || null,
                GestorPermisosId: gestorPermisosId,
            })
        });

        const resultadoExterno = await extraerMensajeErrorHojaRutaApi(resp);
        if (resultadoExterno.fallo) {
            console.error(`CriterioSolicitudGeneracion/Create → HTTP ${resp.status} para Cliente ${clienteId}:`, resultadoExterno.crudo);
            return res.status(400).json({ Message: resultadoExterno.mensaje });
        }

        const data = resultadoExterno.cuerpo;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: AREA_CRITERIO,
            areaLabel: "Hoja de Ruta",
            moduloKey: MODULO_CRITERIO,
            moduloLabel: "Crear Criterio de Solicitud de Permiso",
            accion: "Creó un Criterio de Solicitud de Permiso",
            referencia: clienteDescripcion || clienteId,
            despues: {
                ClienteId: clienteId, ClienteDescripcion: clienteDescripcion,
                ProveedorId: proveedorId, ProveedorDescripcion: proveedorDescripcion,
                TipoDocumentosGeneracionId: tipoDocumentosGeneracionId,
                TipoDocumentosGeneracionDescripcion: tipoDocumentosGeneracionDescripcion,
                GestorPermisosId: gestorPermisosId,
            },
        });

        return res.json({ Message: "✓ Criterio de Solicitud de Permiso creado con éxito.", Data: data });

    } catch (error) {
        console.error("Error en crearCriterioSolicitudPermisoCrear:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Crear Solicitud de Permiso -- llama al método externo POST /api/SolicitudGeneracion/Create
// (mismo host hojaderutaapi, sin autenticación). Al buscar la Referencia Operativa se trae de
// una vez el Cliente, la Aduana y el Producto que ya tiene esa Hoja de Ruta en su propia tabla
// (HojaRuta.ClienteId/AduanaId/ProductoId/PedidoCliente), para no pedirle al usuario que los
// busque por separado -- quedan editables porque la solicitud puede necesitar un valor distinto.
// "Creado por" es el Gestor que registra la solicitud: se confirmó cruzando CreatedBy de
// SolicitudGeneracion contra la tabla Gestor (coincide siempre), pero de tipos variados
// (Permisos/Aforos/Logístico), así que el buscador no se filtra a un solo tipo -- mismo criterio
// que ya se usó en Crear Solicitud de Aforo.
// ---------------------------------------------------------------------------
const AREA_SOLPERMISO = 'hojaDeRuta';
const MODULO_SOLPERMISO = 'crearSolicitudPermiso';

app.post('/crearSolicitudPermisoInit', requirePermission(AREA_SOLPERMISO, MODULO_SOLPERMISO), async (req, res) => {
    try {
        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request().query(`
            SELECT Id, Descripcion FROM TipoDocumentosGeneracion WHERE IsSoftDeleted = 0 ORDER BY Descripcion
        `);
        return res.json({ tiposDocumentosGeneracion: resultado.recordset });
    } catch (error) {
        console.error("Error en crearSolicitudPermisoInit:", error);
        return res.status(500).json({ Message: "Error al cargar los catálogos", Error: error.message });
    }
});

app.post('/crearSolicitudPermisoPorReferencia', requirePermission(AREA_SOLPERMISO, MODULO_SOLPERMISO), async (req, res) => {
    try {
        const referencia = String(req.body?.referencia || "").trim();
        if (!referencia) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT TOP 1
                    h.Id, h.NumeroHojaRuta, h.NumeroGestion, h.IsSoftDeleted,
                    h.ClienteId, h.ClienteDescripcion,
                    h.AduanaId, h.AduanaDescripcion,
                    h.ProductoId, p.Descripcion AS ProductoDescripcion, p.CodigoSkuCliente,
                    h.PedidoCliente, h.CantidadBultos
                FROM HojaRuta h
                LEFT JOIN Producto p ON p.Id = h.ProductoId AND p.IsSoftDeleted = 0
                WHERE h.NumeroHojaRuta = @referencia
            `);

        const hoja = resultado.recordset[0];
        if (!hoja) {
            return res.status(404).json({ Message: "No se encontró ninguna Hoja de Ruta con esa Referencia Operativa." });
        }
        if (hoja.IsSoftDeleted) {
            return res.status(400).json({ Message: "Esa Hoja de Ruta está eliminada." });
        }

        return res.json(hoja);
    } catch (error) {
        console.error("Error en crearSolicitudPermisoPorReferencia:", error);
        return res.status(500).json({ Message: "Error al buscar la Hoja de Ruta", Error: error.message });
    }
});

app.post('/crearSolicitudPermisoBuscarProducto', requirePermission(AREA_SOLPERMISO, MODULO_SOLPERMISO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Descripcion
                FROM Producto
                WHERE IsSoftDeleted = 0 AND Descripcion LIKE @query
                ORDER BY Descripcion
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearSolicitudPermisoBuscarProducto:", error);
        return res.status(500).json({ Message: "Error al buscar el Producto", Error: error.message });
    }
});

app.post('/crearSolicitudPermisoBuscarAduana', requirePermission(AREA_SOLPERMISO, MODULO_SOLPERMISO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(QUERY_BUSCAR_ADUANA);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearSolicitudPermisoBuscarAduana:", error);
        return res.status(500).json({ Message: "Error al buscar la Aduana", Error: error.message });
    }
});

app.post('/crearSolicitudPermisoBuscarGestor', requirePermission(AREA_SOLPERMISO, MODULO_SOLPERMISO), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, SitioVestaNombre, Tipo_DisplayName
                FROM Gestor
                WHERE IsSoftDeleted = 0 AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearSolicitudPermisoBuscarGestor:", error);
        return res.status(500).json({ Message: "Error al buscar el Gestor", Error: error.message });
    }
});

app.post('/crearSolicitudPermisoCrear', requirePermission(AREA_SOLPERMISO, MODULO_SOLPERMISO), async (req, res) => {
    try {
        const {
            tipoDocumentosGeneracionId, hojaRutaId, numeroHojaRuta, productoId,
            descripcion, registroSanitario, fechaRequerida, fechaFinal, instrucciones,
            clienteId, aduanaIngresoId, aduanaIngresoDescripcion, createdBy, createdByNombre,
            pedidoCliente, prioriza, contenedor, manifiesto, totalBultos,
            aplicaNuevoServicioJabonNic, codigoSku, descripcionCodSku
        } = req.body || {};

        if (!tipoDocumentosGeneracionId) {
            return res.status(400).json({ Message: "Debe seleccionar el Tipo de Documento de Generación." });
        }
        if (!hojaRutaId) {
            return res.status(400).json({ Message: "Debe indicar y validar la Referencia Operativa." });
        }
        if (!clienteId) {
            return res.status(400).json({ Message: "No se pudo determinar el Cliente de la Hoja de Ruta." });
        }
        if (!createdBy) {
            return res.status(400).json({ Message: "Debe seleccionar quién crea la solicitud (Creado por)." });
        }
        if (!fechaRequerida) {
            return res.status(400).json({ Message: "Debe indicar la Fecha Requerida." });
        }
        if (!fechaFinal) {
            return res.status(400).json({ Message: "Debe indicar la Fecha Final." });
        }

        const resp = await fetch("https://hojaderutaapi.vesta-accelerate.com/api/SolicitudGeneracion/Create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                TipoDocumentosGeneracionId: Number(tipoDocumentosGeneracionId),
                HojaRutaId: hojaRutaId,
                ProductoId: productoId ? Number(productoId) : null,
                Descripcion: descripcion || null,
                RegistroSanitario: registroSanitario || null,
                FechaRequerida: fechaRequerida,
                FechaFinal: fechaFinal,
                Instrucciones: instrucciones || null,
                ClienteId: clienteId,
                AduanaIngresoDescripcion: aduanaIngresoDescripcion || null,
                AduanaIngresoId: aduanaIngresoId || null,
                CreatedBy: createdBy,
                PedidoCliente: pedidoCliente || null,
                Prioriza: !!prioriza,
                Contenedor: contenedor || null,
                Manifiesto: manifiesto || null,
                TotalBultos: Number(totalBultos) || 0,
                AplicaNuevoServicioJabonNic: !!aplicaNuevoServicioJabonNic,
                CodigoSku: codigoSku || null,
                DescripcionCodSku: descripcionCodSku || null,
            })
        });

        const resultadoExterno = await extraerMensajeErrorHojaRutaApi(resp);
        if (resultadoExterno.fallo) {
            console.error(`SolicitudGeneracion/Create → HTTP ${resp.status} para HR ${numeroHojaRuta}:`, resultadoExterno.crudo);
            return res.status(400).json({ Message: resultadoExterno.mensaje });
        }

        const data = resultadoExterno.cuerpo;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: AREA_SOLPERMISO,
            areaLabel: "Hoja de Ruta",
            moduloKey: MODULO_SOLPERMISO,
            moduloLabel: "Crear Solicitud de Permiso",
            accion: "Creó una Solicitud de Permiso",
            referencia: numeroHojaRuta || hojaRutaId,
            despues: {
                TipoDocumentosGeneracionId: tipoDocumentosGeneracionId, Descripcion: descripcion,
                ClienteId: clienteId, CreatedBy: createdBy, CreatedByNombre: createdByNombre,
                FechaRequerida: fechaRequerida, FechaFinal: fechaFinal,
                AduanaIngresoId: aduanaIngresoId, AduanaIngresoDescripcion: aduanaIngresoDescripcion,
                ProductoId: productoId, PedidoCliente: pedidoCliente, Prioriza: prioriza,
                Contenedor: contenedor, Manifiesto: manifiesto, TotalBultos: totalBultos,
                AplicaNuevoServicioJabonNic: aplicaNuevoServicioJabonNic,
                CodigoSku: codigoSku, DescripcionCodSku: descripcionCodSku,
            },
        });

        return res.json({ Message: "✓ Solicitud de Permiso creada con éxito.", Data: data });

    } catch (error) {
        console.error("Error en crearSolicitudPermisoCrear:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Crear Criterio DTI -- llama al método externo POST /api/CriterioDti/Create (mismo host
// hojaderutaapi, sin autenticación). GestorDocumentosId se filtra a Discriminator
// 'GestorDocumentos' (el propio nombre del campo lo exige, y los criterios ya existentes lo
// confirman al 100%, igual que GestorPermisosId en Crear Criterio de Solicitud de Permiso).
// ---------------------------------------------------------------------------
const AREA_CRITERIODTI = 'hojaDeRuta';
const MODULO_CRITERIODTI = 'crearCriterioDti';

app.post('/crearCriterioDtiBuscarCliente', requirePermission(AREA_CRITERIODTI, MODULO_CRITERIODTI), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, RazonSocial, PaisDescripcion
                FROM Persona
                WHERE IsSoftDeleted = 0 AND Discriminator = 'PersonaJuridicaCliente' AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioDtiBuscarCliente:", error);
        return res.status(500).json({ Message: "Error al buscar el Cliente", Error: error.message });
    }
});

app.post('/crearCriterioDtiBuscarGestor', requirePermission(AREA_CRITERIODTI, MODULO_CRITERIODTI), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, SitioVestaNombre
                FROM Gestor
                WHERE IsSoftDeleted = 0 AND Discriminator = 'GestorDocumentos' AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioDtiBuscarGestor:", error);
        return res.status(500).json({ Message: "Error al buscar el Gestor de Documentos", Error: error.message });
    }
});

app.post('/crearCriterioDtiBuscarAduana', requirePermission(AREA_CRITERIODTI, MODULO_CRITERIODTI), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(QUERY_BUSCAR_ADUANA);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioDtiBuscarAduana:", error);
        return res.status(500).json({ Message: "Error al buscar la Aduana", Error: error.message });
    }
});

app.post('/crearCriterioDtiCrear', requirePermission(AREA_CRITERIODTI, MODULO_CRITERIODTI), async (req, res) => {
    try {
        const { clienteId, clienteDescripcion, gestorDocumentosId, gestorDocumentosNombre, aduanaId, aduanaDescripcion } = req.body || {};

        if (!clienteId) {
            return res.status(400).json({ Message: "Debe seleccionar el Cliente." });
        }
        if (!gestorDocumentosId) {
            return res.status(400).json({ Message: "Debe seleccionar el Gestor de Documentos." });
        }

        const resp = await fetch("https://hojaderutaapi.vesta-accelerate.com/api/CriterioDti/Create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                ClienteId: clienteId,
                ClienteDescripcion: clienteDescripcion || null,
                GestorDocumentosId: gestorDocumentosId,
                AduanaId: aduanaId || null,
            })
        });

        const resultadoExterno = await extraerMensajeErrorHojaRutaApi(resp);
        if (resultadoExterno.fallo) {
            console.error(`CriterioDti/Create → HTTP ${resp.status} para Cliente ${clienteId}:`, resultadoExterno.crudo);
            return res.status(400).json({ Message: resultadoExterno.mensaje });
        }

        const data = resultadoExterno.cuerpo;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: AREA_CRITERIODTI,
            areaLabel: "Hoja de Ruta",
            moduloKey: MODULO_CRITERIODTI,
            moduloLabel: "Crear Criterio DTI",
            accion: "Creó un Criterio DTI",
            referencia: clienteDescripcion || clienteId,
            despues: {
                ClienteId: clienteId, ClienteDescripcion: clienteDescripcion,
                GestorDocumentosId: gestorDocumentosId, GestorDocumentosNombre: gestorDocumentosNombre,
                AduanaId: aduanaId, AduanaDescripcion: aduanaDescripcion,
            },
        });

        return res.json({ Message: "✓ Criterio DTI creado con éxito.", Data: data });

    } catch (error) {
        console.error("Error en crearCriterioDtiCrear:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// ---------------------------------------------------------------------------
// Crear Criterio UAD -- llama al método externo POST /api/CriteriosGestorUad/Create (mismo
// host hojaderutaapi, sin autenticación). Tanto GestorDocumentosId como su respaldo se filtran a
// Discriminator 'GestorDocumentos' (confirmado al 100% contra los criterios ya existentes, igual
// que en Crear Criterio DTI). ProveedorId aquí SÍ es requerido por el esquema (a diferencia de
// Crear Criterio de Solicitud de Permiso, donde era opcional).
// ---------------------------------------------------------------------------
const AREA_CRITERIOUAD = 'hojaDeRuta';
const MODULO_CRITERIOUAD = 'crearCriterioUad';

app.post('/crearCriterioUadBuscarCliente', requirePermission(AREA_CRITERIOUAD, MODULO_CRITERIOUAD), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, RazonSocial, PaisDescripcion
                FROM Persona
                WHERE IsSoftDeleted = 0 AND Discriminator = 'PersonaJuridicaCliente' AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioUadBuscarCliente:", error);
        return res.status(500).json({ Message: "Error al buscar el Cliente", Error: error.message });
    }
});

app.post('/crearCriterioUadBuscarProveedor', requirePermission(AREA_CRITERIOUAD, MODULO_CRITERIOUAD), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, RazonSocial, PaisDescripcion
                FROM Persona
                WHERE IsSoftDeleted = 0 AND Discriminator IN ('PersonaProveedor', 'PersonaJuridicaProveedor') AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioUadBuscarProveedor:", error);
        return res.status(500).json({ Message: "Error al buscar el Proveedor", Error: error.message });
    }
});

app.post('/crearCriterioUadBuscarGestor', requirePermission(AREA_CRITERIOUAD, MODULO_CRITERIOUAD), async (req, res) => {
    try {
        const query = String(req.body?.query || "").trim();
        if (query.length < 2) return res.json([]);

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('query', sql.VarChar, `%${query}%`)
            .query(`
                SELECT TOP 15 Id, Nombre, SitioVestaNombre
                FROM Gestor
                WHERE IsSoftDeleted = 0 AND Discriminator = 'GestorDocumentos' AND Nombre LIKE @query
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en crearCriterioUadBuscarGestor:", error);
        return res.status(500).json({ Message: "Error al buscar el Gestor de Documentos", Error: error.message });
    }
});

app.post('/crearCriterioUadCrear', requirePermission(AREA_CRITERIOUAD, MODULO_CRITERIOUAD), async (req, res) => {
    try {
        const {
            clienteId, clienteDescripcion, proveedorId, proveedorDescripcion,
            gestorDocumentosId, gestorDocumentosNombre, gestorDocumentosRespaldoId, gestorDocumentosRespaldoNombre
        } = req.body || {};

        if (!clienteId) {
            return res.status(400).json({ Message: "Debe seleccionar el Cliente." });
        }
        if (!proveedorId) {
            return res.status(400).json({ Message: "Debe seleccionar el Proveedor." });
        }
        if (!gestorDocumentosId) {
            return res.status(400).json({ Message: "Debe seleccionar el Gestor de Documentos." });
        }

        const resp = await fetch("https://hojaderutaapi.vesta-accelerate.com/api/CriteriosGestorUad/Create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                ClienteId: clienteId,
                ClienteDescripcion: clienteDescripcion || null,
                ProveedorId: proveedorId,
                ProveedorDescripcion: proveedorDescripcion || null,
                GestorDocumentosId: gestorDocumentosId,
                GestorDocumentosRespaldoId: gestorDocumentosRespaldoId || null,
            })
        });

        const resultadoExterno = await extraerMensajeErrorHojaRutaApi(resp);
        if (resultadoExterno.fallo) {
            console.error(`CriteriosGestorUad/Create → HTTP ${resp.status} para Cliente ${clienteId}:`, resultadoExterno.crudo);
            return res.status(400).json({ Message: resultadoExterno.mensaje });
        }

        const data = resultadoExterno.cuerpo;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: AREA_CRITERIOUAD,
            areaLabel: "Hoja de Ruta",
            moduloKey: MODULO_CRITERIOUAD,
            moduloLabel: "Crear Criterio UAD",
            accion: "Creó un Criterio UAD",
            referencia: clienteDescripcion || clienteId,
            despues: {
                ClienteId: clienteId, ClienteDescripcion: clienteDescripcion,
                ProveedorId: proveedorId, ProveedorDescripcion: proveedorDescripcion,
                GestorDocumentosId: gestorDocumentosId, GestorDocumentosNombre: gestorDocumentosNombre,
                GestorDocumentosRespaldoId: gestorDocumentosRespaldoId, GestorDocumentosRespaldoNombre: gestorDocumentosRespaldoNombre,
            },
        });

        return res.json({ Message: "✓ Criterio UAD creado con éxito.", Data: data });

    } catch (error) {
        console.error("Error en crearCriterioUadCrear:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

export default app;
