import { Router } from "express";
import { conexion, BasesDeDatos } from '../database/database.js'
import sql from 'mssql'
import { requireAuth, requirePermission } from '../middleware/auth.js'
import { registrarActividad, authDb, crearAlerta, resolverUsuarioIdPorCorreo } from '../database/authDb.js'
import { aduanaCanonicaDeTexto } from '../aduanas.js'

const app = Router();
app.use(requireAuth);

// Azure a veces responde HTTP 200 aunque la operación se haya rechazado por una
// regla de negocio (ej. "Documento se encuentra pagado"). Hay que revisar IsValid,
// no solo el código HTTP, para saber si realmente se aplicó el cambio.
function mensajeDeAzure(data) {
    if (!data) return null;
    if (Array.isArray(data.Message)) return data.Message.length ? data.Message.join(' ') : null;
    return data.Message || null;
}

// Mensaje mostrado cuando una Referencia/Documento/Línea existe pero su Aduana (según Hoja de
// Ruta) no es una de las que tiene asignadas el usuario -- explícito a propósito (en vez de
// "no encontrado") para que el usuario sepa que es un tema de asignación, no que el dato no
// exista.
const MENSAJE_FUERA_DE_ADUANA = "Esta HR no pertenece a las Aduanas que tu usuario tiene asignadas.";

// Resuelve, de un conjunto de Referencias Operativas, cuáles están dentro de las Aduanas
// permitidas del usuario (ver server/aduanas.js y Administración → Usuarios → Aduanas
// permitidas). La Aduana real de una Referencia vive en
// HojaDeRuta.dbo.HojaRuta.AduanaDescripcion (texto libre) -- NO en
// CfoNetCore.SalesOrder.OficinaVenta, que es un campo distinto (confirmado con un caso real
// donde no coincidían). CfoNetCore y HojaDeRuta son bases separadas en el mismo servidor;
// Azure SQL no permite JOIN entre ellas, así que se resuelve en dos pasos (se consulta
// HojaDeRuta aparte y se cruza en código), igual que ya hace el resto de la app entre
// Personas/CfoNetCore (ver docProvisionalBuscarProveedores).
// Devuelve null si el usuario no está restringido (admin o sin ninguna Aduana asignada) --
// usar las referencias tal cual. Si está restringido, devuelve el Set de las que sí puede ver.
async function referenciasPermitidasPorAduana(req, referencias) {
    if (req.user?.isAdmin) return null;
    const clavesPermitidas = req.user?.oficinasPermitidas;
    if (!clavesPermitidas || clavesPermitidas.length === 0) return null;

    const listaUnica = [...new Set((referencias || []).filter(Boolean))];
    if (listaUnica.length === 0) return new Set();

    const pool = await conexion(BasesDeDatos.HojaDeRuta);
    const request = pool.request();
    const parametros = listaUnica.map((valor, i) => {
        const nombre = `hr${i}`;
        request.input(nombre, sql.VarChar, valor);
        return `@${nombre}`;
    });
    const resultado = await request.query(`
        SELECT NumeroHojaRuta, AduanaDescripcion FROM HojaRuta WHERE NumeroHojaRuta IN (${parametros.join(", ")})
    `);

    const clavesSet = new Set(clavesPermitidas);
    const permitidas = new Set();
    for (const fila of resultado.recordset) {
        const clave = aduanaCanonicaDeTexto(fila.AduanaDescripcion);
        if (clave && clavesSet.has(clave)) permitidas.add(fila.NumeroHojaRuta);
    }
    return permitidas;
}

// Igual que referenciasPermitidasPorAduana, pero para una sola Referencia Operativa -- true
// si está permitida (o si el usuario no está restringido), false si no.
async function referenciaPermitidaPorAduana(req, referenciaOperativa) {
    const permitidas = await referenciasPermitidasPorAduana(req, [referenciaOperativa]);
    return permitidas === null || permitidas.has(referenciaOperativa);
}

// Igual que referenciaPermitidaPorAduana, pero para endpoints de Línea de Material que reciben
// solo el Id de la línea (LineaMaterialFlat/LineaMaterialVariable), no la Referencia Operativa
// -- se resuelve primero vía SalesOrderDetalle → SalesOrder.
async function lineaMaterialPermitidaPorAduana(req, tipoKey, id) {
    if (req.user?.isAdmin) return true;
    if (!req.user?.oficinasPermitidas || req.user.oficinasPermitidas.length === 0) return true;

    const tabla = tipoKey === 'fijo' ? 'LineaMaterialFlat' : 'LineaMaterialVariable';
    const pool = await conexion(BasesDeDatos.CfoNetCore);
    const resultado = await pool.request()
        .input('id', sql.UniqueIdentifier, id)
        .query(`
            SELECT SO.ReferenciaOperativa
            FROM [dbo].[${tabla}] LM
            JOIN [dbo].[SalesOrderDetalle] SD ON SD.Id = LM.SalesOrderDetalleId
            JOIN [dbo].[SalesOrder] SO ON SO.Id = SD.SalesOrderId
            WHERE LM.Id = @id
        `);
    const referencia = resultado.recordset[0]?.ReferenciaOperativa;
    if (!referencia) return false;
    return referenciaPermitidaPorAduana(req, referencia);
}

// RegistroContable.ModifiedBy (CfoNetCore) guarda el mismo Id de Persona que usuarios.persona_id
// (auth.db) — el mismo que se manda como UsuarioId/CreatedBy/ModifiedBy al crear/anular cosas
// desde esta app. Sirve para poder mostrar "quién" hizo algo (ej. quién anuló una factura) a
// partir de ese Id, sin tener que exponer el GUID crudo en pantalla. Si el Id no pertenece a
// ningún usuario de esta app (lo modificó alguien desde el sistema CFO directamente, por fuera
// de esta herramienta), se busca como segundo intento en CfoNetCore.dbo.Operador (la misma
// tabla de operadores/colaboradores que ya usa /buscarOperador) antes de darse por vencido.
async function resolverNombresPorPersonaId(ids, poolCfo) {
    const idsUnicos = [...new Set(ids.filter(Boolean).map((id) => String(id).toUpperCase()))]
        .filter((id) => id !== "00000000-0000-0000-0000-000000000000");
    if (idsUnicos.length === 0) return {};

    const mapa = {};
    const placeholders = idsUnicos.map(() => "?").join(", ");
    const filasUsuarios = authDb.prepare(`SELECT persona_id, nombre_completo FROM usuarios WHERE UPPER(persona_id) IN (${placeholders})`).all(...idsUnicos);
    for (const fila of filasUsuarios) {
        mapa[String(fila.persona_id).toUpperCase()] = fila.nombre_completo;
    }

    const faltantes = idsUnicos.filter((id) => !mapa[id]);
    if (faltantes.length > 0 && poolCfo) {
        const request = poolCfo.request();
        const parametros = faltantes.map((id, i) => {
            const nombre = `op${i}`;
            request.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const resultado = await request.query(`SELECT Id, Nombre FROM [dbo].[Operador] WHERE Id IN (${parametros.join(", ")})`);
        for (const fila of resultado.recordset) {
            mapa[String(fila.Id).toUpperCase()] = fila.Nombre;
        }
    }

    return mapa;
}

// Único requisito para poder redondear: que el documento tenga un monto numérico válido.
function puedeRedondear(monto) {
    return typeof monto === 'number' && isFinite(monto);
}

// Acepta tanto un campo singular (ej. "sp") como su versión en lista (ej. "sps") y devuelve
// siempre un arreglo de strings recortados y sin vacíos.
function normalizarLista(lista, valorUnico) {
    return Array.isArray(lista)
        ? lista.map((v) => String(v).trim()).filter(Boolean)
        : (valorUnico ? [String(valorUnico).trim()] : []);
}

// El mismo documento se puede buscar por distintos identificadores (Referencia Operativa,
// SP, Número de Documento Fiscal, Número de Documento SAP). Arma un arreglo de condiciones
// SQL (una por cada identificador que el usuario realmente ingresó) para unirlas con OR;
// las que vienen vacías simplemente no se agregan, para no generar "IN ()" inválido.
function condicionesIdentificadoresDocumento(request, { referencias, sps, documentosFiscales, documentosSap }, prefijo) {
    const condiciones = [];

    if (referencias.length) {
        const params = referencias.map((valor, i) => {
            const nombre = `${prefijo}ref${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        condiciones.push(`d.ReferenciaOperativa IN (${params.join(", ")})`);
    }
    if (sps.length) {
        const params = sps.map((valor, i) => {
            const nombre = `${prefijo}sp${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        condiciones.push(`sp.[Unique] IN (${params.join(", ")})`);
    }
    if (documentosFiscales.length) {
        const params = documentosFiscales.map((valor, i) => {
            const nombre = `${prefijo}fis${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        condiciones.push(`d.NumeroDocumentoFiscal IN (${params.join(", ")})`);
    }
    if (documentosSap.length) {
        const params = documentosSap.map((valor, i) => {
            const nombre = `${prefijo}sap${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        condiciones.push(`rc.NumeroDocumentoSap IN (${params.join(", ")})`);
    }

    return condiciones;
}

app.post('/habilitarSalesOrder', requirePermission('cfo', 'salesorder'), async (req, res) => {
    try {
        const { ReferenciaOperativa, ModifiedBy } = req.body;

        if (!ReferenciaOperativa) {
            return res.status(400).json({ Message: "La referencia operativa es requerida." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        if (!(await referenciaPermitidaPorAduana(req, ReferenciaOperativa))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        // 1. Consultar el estado actual en la BD
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('referencia', sql.VarChar, ReferenciaOperativa)
            .query(`
                SELECT [Status_Value], [IsSoftDeleted]
                FROM [dbo].[SalesOrder]
                WHERE [ReferenciaOperativa] = @referencia
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró la Sales Order." });
        }

        const { Status_Value: status, IsSoftDeleted: eliminada } = validacion.recordset[0];

        // 2. Aplicar regla de negocio (IsSoftDeleted: 0 = activa, 1 = eliminada)
        if (eliminada) {
            return res.status(400).json({ Message: "La Sales Order está eliminada y no se puede habilitar." });
        }
        if (status === 2) {
            return res.status(400).json({ Message: "La Sales Order ya se encuentra habilitada." });
        }
        if (status === 3) {
            return res.status(400).json({ Message: "La Sales Order ya fue facturada y no se puede habilitar." });
        }
        if (status !== 1) {
            return res.status(400).json({ Message: `La Sales Order no está en un estado válido para habilitarse (Estado: ${status}).` });
        }

        // 3. Si pasa la validación, consumir la API externa
        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/SetEntregaDeDocumentos", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ReferenciaOperativas: [ReferenciaOperativa], ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`SetEntregaDeDocumentos → HTTP ${resp.status} para ${ReferenciaOperativa}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json();
        console.log(`SetEntregaDeDocumentos → ${ReferenciaOperativa}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "salesorder",
            moduloLabel: "Habilitar SalesOrder",
            accion: "Habilitó Sales Order",
            referencia: ReferenciaOperativa,
            antes: { Estado: "No entregada" },
            despues: { Estado: "Habilitada" }
        });

        return res.status(200).json({ Message: "Sales Order Habilitada con éxito", Data: data });

    } catch (error) {
        console.error("Error en habilitarSalesOrder:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Resuelve el Pedido Cliente (columna [factura] de HojaRuta) de la Referencia Operativa
// NUEVA que va a recibir la Sales Order replicada -- es un campo requerido por
// ReplicarSalesOrder y el usuario pidió explícitamente que se traiga solo, no que se escriba.
app.post('/replicarSalesOrderBuscarHojaRuta', requirePermission('cfo', 'replicarSalesOrder'), async (req, res) => {
    try {
        const referenciaTrim = String(req.body?.ReferenciaOperativa || "").trim();
        if (!referenciaTrim) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }

        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.HojaDeRuta);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referenciaTrim)
            .query(`
                SELECT TOP 1
                    [factura] AS PedidoCliente,
                    [numerohojaruta] AS NumeroHojaRuta,
                    [clientedescripcion] AS ClienteDescripcion,
                    [aduanadescripcion] AS AduanaDescripcion
                FROM [dbo].[HojaRuta]
                WHERE [numerohojaruta] = @referencia AND [ISSOFTDELETED] = '0'
            `);

        if (resultado.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró Hoja de Ruta activa para esa Referencia Operativa." });
        }

        const fila = resultado.recordset[0];
        if (!fila.PedidoCliente) {
            return res.status(400).json({ Message: "Esa Hoja de Ruta no tiene Pedido Cliente (Factura) registrado." });
        }

        return res.status(200).json(fila);
    } catch (error) {
        console.error("Error en replicarSalesOrderBuscarHojaRuta:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Resuelve el Id de la Sales Order EXISTENTE que se va a usar de ejemplo/plantilla --
// SalesOrderIdEjemplo de la API externa se construye a partir de este Id, no de la
// Referencia Operativa (que es solo lo que el usuario reconoce a simple vista).
app.post('/replicarSalesOrderBuscarEjemplo', requirePermission('cfo', 'replicarSalesOrder'), async (req, res) => {
    try {
        const referenciaTrim = String(req.body?.ReferenciaOperativaEjemplo || "").trim();
        if (!referenciaTrim) {
            return res.status(400).json({ Message: "La Referencia Operativa de ejemplo es requerida." });
        }

        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referenciaTrim)
            .query(`
                SELECT [Id], [Status_Value], [IsSoftDeleted]
                FROM [dbo].[SalesOrder]
                WHERE [ReferenciaOperativa] = @referencia
            `);

        if (resultado.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró la Sales Order de ejemplo." });
        }

        const { Id, Status_Value: status, IsSoftDeleted: eliminada } = resultado.recordset[0];
        if (eliminada) {
            return res.status(400).json({ Message: "La Sales Order de ejemplo está eliminada." });
        }

        return res.status(200).json({ SalesOrderIdEjemplo: Id, Status: status });
    } catch (error) {
        console.error("Error en replicarSalesOrderBuscarEjemplo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/replicarSalesOrder', requirePermission('cfo', 'replicarSalesOrder'), async (req, res) => {
    try {
        const { ReferenciaOperativa, PedidoCliente, ReferenciaOperativaEjemplo, SalesOrderIdEjemplo, ReplicarLineas, CreatedBy } = req.body;

        const referenciaTrim = String(ReferenciaOperativa || "").trim();
        const referenciaEjemploTrim = String(ReferenciaOperativaEjemplo || "").trim();
        const pedidoClienteTrim = String(PedidoCliente || "").trim();

        if (!referenciaTrim) return res.status(400).json({ Message: "La nueva Referencia Operativa es requerida." });
        if (!pedidoClienteTrim) return res.status(400).json({ Message: "El Pedido Cliente es requerido." });
        if (!referenciaEjemploTrim) return res.status(400).json({ Message: "La Referencia Operativa de ejemplo es requerida." });
        if (!SalesOrderIdEjemplo) return res.status(400).json({ Message: "No se pudo resolver el Id de la Sales Order de ejemplo." });
        if (typeof ReplicarLineas !== "boolean") return res.status(400).json({ Message: "Debe indicar si se replican las líneas (materiales)." });
        if (!CreatedBy) return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });

        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }
        if (!(await referenciaPermitidaPorAduana(req, referenciaEjemploTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/ReplicarSalesOrder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                CreatedBy,
                ReferenciaOperativa: referenciaTrim,
                PedidoCliente: pedidoClienteTrim,
                // La API externa espera, dentro de Observaciones, la Referencia Operativa
                // de ejemplo que se tomó como plantilla (indicación explícita del equipo de
                // sistemas) -- no es una observación libre del usuario.
                Observaciones: referenciaEjemploTrim,
                SalesOrderIdEjemplo,
                ReplicarLineas
            })
        });

        if (!resp.ok) {
            const errText = await resp.text();
            console.error(`ReplicarSalesOrder → HTTP ${resp.status} para ${referenciaTrim}:`, errText);
            let errData = null;
            try { errData = JSON.parse(errText); } catch { /* no era JSON */ }
            if (errData && errData.IsValid === false) {
                return res.status(400).json({ Message: errData.Exception?.Message || mensajeDeAzure(errData) || "El servicio externo rechazó la solicitud." });
            }
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errText });
        }

        const data = await resp.json().catch(() => null);
        console.log(`ReplicarSalesOrder → ${referenciaTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: data.Exception?.Message || mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "replicarSalesOrder",
            moduloLabel: "Replicar SalesOrder",
            accion: "Replicó Sales Order",
            referencia: referenciaTrim,
            antes: { ReferenciaOperativaEjemplo: referenciaEjemploTrim },
            despues: { PedidoCliente: pedidoClienteTrim, ReplicarLineas }
        });

        return res.status(200).json({ Message: "Sales Order replicada con éxito", Data: data });

    } catch (error) {
        console.error("Error en replicarSalesOrder:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/getCliente', requirePermission('cfo', 'salesorder'), async (req, res) => {
    try {
        const { referencia } = req.body;
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        
        // Uso de .input() para evitar inyección SQL
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`SELECT 
                [ReferenciaOperativa]
               ,[Status_Value] AS [StatusId]
               ,CASE [Status_Value]
                    WHEN 1 THEN 'Habilitar (La orden pasará a Sales Order Habilitada)'
                    WHEN 2 THEN 'Sales Order ya está habilitada'
                    WHEN 3 THEN 'Sales Order Facturada'
                    ELSE 'Estado Desconocido (' + CAST([Status_Value] AS VARCHAR(10)) + ')'
                END AS [Mensaje_Validacion]
            FROM [dbo].[SalesOrder]
            WHERE [ReferenciaOperativa] = @referencia;`);

        return res.json(resultado.recordset);

    } catch (error) {
        return res.status(500).json({ Message: "Error al obtener cliente", Error: error.message });
    }
});

// [dbo].[SalesOrder].[IndicadorImpuestoCabecera] se guarda como texto, no booleano real, y con
// valores inconsistentes vistos en datos reales: "1"/"0" (la gran mayoría), pero también "true"
// y el string literal "null" (no NULL de SQL). Se normaliza a 0/1/null para no arrastrar esa
// inconsistencia a la pantalla.
function normalizarIndicadorImpuesto(valor) {
    const texto = String(valor ?? "").trim().toLowerCase();
    if (texto === "1" || texto === "true") return { Valor: 1, Label: "Aplica" };
    if (texto === "0" || texto === "false") return { Valor: 0, Label: "No aplica" };
    return { Valor: null, Label: "Sin definir" };
}

app.post('/buscarIndicadorImpuestoSalesOrder', requirePermission('cfo', 'indicadorImpuesto'), async (req, res) => {
    try {
        const referenciasPedidas = normalizarLista(req.body.referencias, req.body.referencia);
        if (referenciasPedidas.length === 0) {
            return res.status(400).json({ Message: "Ingrese al menos una Referencia Operativa." });
        }
        const permitidasAduana = await referenciasPermitidasPorAduana(req, referenciasPedidas);
        const referencias = permitidasAduana === null ? referenciasPedidas : referenciasPedidas.filter((r) => permitidasAduana.has(r));

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = referencias.map((valor, i) => {
            const nombre = `ref${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        const resultado = referencias.length === 0 ? { recordset: [] } : await request.query(`
            SELECT [ReferenciaOperativa], [IndicadorImpuestoCabecera], [Status_Value]
            FROM [dbo].[SalesOrder]
            WHERE [ReferenciaOperativa] IN (${parametros.join(", ")}) AND [IsSoftDeleted] = 0
        `);

        const encontradas = new Set(resultado.recordset.map((r) => r.ReferenciaOperativa));
        const filas = resultado.recordset.map((r) => {
            const { Valor, Label } = normalizarIndicadorImpuesto(r.IndicadorImpuestoCabecera);
            return {
                ReferenciaOperativa: r.ReferenciaOperativa,
                IndicadorValor: Valor,
                IndicadorLabel: Label,
                StatusValue: r.Status_Value
            };
        });
        const noEncontradas = referenciasPedidas.filter((r) => !encontradas.has(r));

        return res.json({ Filas: filas, NoEncontradas: noEncontradas });
    } catch (error) {
        console.error("Error en buscarIndicadorImpuestoSalesOrder:", error);
        return res.status(500).json({ Message: "Error al buscar las Sales Order", Error: error.message });
    }
});

// Sub-permiso del mismo módulo (no es una pantalla aparte, ver meta.subPermiso en
// IndicadorImpuestoSalesOrder.jsx): el permiso base "indicadorImpuesto" solo da acceso a
// consultar; aplicar el cambio requiere además "indicadorImpuestoModificar".
app.post('/aplicarIndicadorImpuestoSalesOrder', requirePermission('cfo', 'indicadorImpuestoModificar'), async (req, res) => {
    try {
        const referenciasPedidas = normalizarLista(req.body.referencias, req.body.referencia);
        const { Indicador, ModifiedBy } = req.body;

        if (referenciasPedidas.length === 0) {
            return res.status(400).json({ Message: "Ingrese al menos una Referencia Operativa." });
        }
        if (Indicador !== 0 && Indicador !== 1) {
            return res.status(400).json({ Message: "Debe seleccionar si el Indicador de Impuesto aplica o no." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        const permitidasAduana = await referenciasPermitidasPorAduana(req, referenciasPedidas);
        const referencias = permitidasAduana === null ? referenciasPedidas : referenciasPedidas.filter((r) => permitidasAduana.has(r));

        // Revalida justo antes de aplicar (no confiar solo en la búsqueda que ya se hizo en
        // pantalla) para no mandarle a Azure referencias que ya no existen o se eliminaron.
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = referencias.map((valor, i) => {
            const nombre = `ref${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        const validacion = referencias.length === 0 ? { recordset: [] } : await request.query(`
            SELECT [ReferenciaOperativa], [IndicadorImpuestoCabecera]
            FROM [dbo].[SalesOrder]
            WHERE [ReferenciaOperativa] IN (${parametros.join(", ")}) AND [IsSoftDeleted] = 0
        `);
        const encontradas = validacion.recordset.map((r) => r.ReferenciaOperativa);
        const noEncontradas = referenciasPedidas.filter((r) => !encontradas.includes(r));
        // Solo para la bitácora: valores antes de aplicar el nuevo Indicador (puede venir
        // distinto en cada Sales Order, por eso se listan todos en vez de uno solo).
        const indicadorAnteriorTexto = validacion.recordset
            .map((r) => (r.IndicadorImpuestoCabecera === 1 ? "Aplica" : "No aplica"))
            .join(", ");

        if (encontradas.length === 0) {
            return res.status(404).json({ Message: "No se encontró ninguna de las Sales Order indicadas.", NoEncontradas: noEncontradas });
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/UpdateIndicador", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ IndicadorImpuestoCabecera: Indicador, SalesOrder: encontradas })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`SalesOrder/UpdateIndicador → HTTP ${resp.status} para ${JSON.stringify(encontradas)}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`SalesOrder/UpdateIndicador → ${JSON.stringify(encontradas)}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "indicadorImpuesto",
            moduloLabel: "Indicador de Impuesto",
            accion: `Aplicó Indicador de Impuesto "${Indicador === 1 ? "Aplica" : "No aplica"}" a ${encontradas.length} Sales Order`,
            referencia: encontradas.join(", "),
            antes: { Indicador: indicadorAnteriorTexto || "—" },
            despues: { Indicador: Indicador === 1 ? "Aplica" : "No aplica" }
        });

        return res.status(200).json({
            Message: `Indicador de Impuesto aplicado con éxito a ${encontradas.length} Sales Order.`,
            Data: data,
            Aplicadas: encontradas,
            NoEncontradas: noEncontradas
        });
    } catch (error) {
        console.error("Error en aplicarIndicadorImpuestoSalesOrder:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Cambio de Canal/Oficina de Venta/Organización/Centro Suministrador de UNA Sales Order a la
// vez (a diferencia de Indicador de Impuesto, que sí es de varias): según el Command real de
// UpdateCanalSalesOrder, los 4 campos se editan juntos y libremente a mano (no son catálogos
// cerrados), así que la pantalla busca la Referencia, trae sus 4 valores actuales para
// precargar el formulario, y el usuario edita los que necesite antes de guardar. Sin
// restricción por Aduana (a diferencia de la mayoría de módulos de este archivo), tal como se
// pidió explícitamente para este módulo.
app.post('/buscarCanalSalesOrder', requirePermission('cfo', 'cambioCanal'), async (req, res) => {
    try {
        const referencia = String(req.body.referencia || "").trim();
        if (!referencia) {
            return res.status(400).json({ Message: "Ingrese la Referencia Operativa." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT [Id], [ReferenciaOperativa], [Canal], [OficinaVenta], [Organizacion], [CentroSuministrador]
                FROM [dbo].[SalesOrder]
                WHERE [ReferenciaOperativa] = @referencia AND [IsSoftDeleted] = 0
            `);

        if (resultado.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró esa Sales Order." });
        }

        return res.json(resultado.recordset[0]);
    } catch (error) {
        console.error("Error en buscarCanalSalesOrder:", error);
        return res.status(500).json({ Message: "Error al buscar la Sales Order", Error: error.message });
    }
});

app.post('/aplicarCanalSalesOrder', requirePermission('cfo', 'cambioCanal'), async (req, res) => {
    try {
        const { referencia, Canal, CentroSuministrador, OficinaVenta, Organizacion, ModifiedBy } = req.body;
        const referenciaTrim = String(referencia || "").trim();

        if (!referenciaTrim) {
            return res.status(400).json({ Message: "Ingrese la Referencia Operativa." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Revalida justo antes de aplicar (no confiar solo en la búsqueda que ya se hizo en
        // pantalla) para no mandarle a Azure una Referencia que ya no existe o se eliminó.
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('referencia', sql.VarChar, referenciaTrim)
            .query(`
                SELECT [Id], [Canal], [OficinaVenta], [Organizacion], [CentroSuministrador]
                FROM [dbo].[SalesOrder]
                WHERE [ReferenciaOperativa] = @referencia AND [IsSoftDeleted] = 0
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró esa Sales Order." });
        }
        const actual = validacion.recordset[0];

        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/UpdateCanalSalesOrder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                ModifiedBy,
                List: [{
                    Id: actual.Id,
                    Canal: Canal ?? null,
                    CentroSuministrador: CentroSuministrador ?? null,
                    OficinaVenta: OficinaVenta ?? null,
                    Organizacion: Organizacion ?? null
                }]
            })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`SalesOrder/UpdateCanalSalesOrder → HTTP ${resp.status} para ${referenciaTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`SalesOrder/UpdateCanalSalesOrder → ${referenciaTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "cambioCanal",
            moduloLabel: "Cambio de Canal",
            accion: "Actualizó Canal/Oficina de Venta/Organización/Centro Suministrador",
            referencia: referenciaTrim,
            antes: {
                Canal: actual.Canal ?? "—",
                "Centro Suministrador": actual.CentroSuministrador ?? "—",
                "Oficina de Venta": actual.OficinaVenta ?? "—",
                Organización: actual.Organizacion ?? "—"
            },
            despues: {
                Canal: Canal || "—",
                "Centro Suministrador": CentroSuministrador || "—",
                "Oficina de Venta": OficinaVenta || "—",
                Organización: Organizacion || "—"
            }
        });

        return res.status(200).json({ Message: "Sales Order actualizada con éxito.", Data: data });
    } catch (error) {
        console.error("Error en aplicarCanalSalesOrder:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/documentosPorReferencia', requirePermission('cfo', 'habDoc'), async (req, res) => {
    try {
        const { referencia, referencias, sp, sps, documentoFiscal, documentosFiscales, documentoSap, documentosSap, codigoErp } = req.body;
        const listaReferencias = normalizarLista(referencias, referencia);
        const listaSps = normalizarLista(sps, sp);
        const listaFiscales = normalizarLista(documentosFiscales, documentoFiscal);
        const listaSap = normalizarLista(documentosSap, documentoSap);

        if (listaReferencias.length === 0 && listaSps.length === 0 && listaFiscales.length === 0 && listaSap.length === 0) {
            return res.status(400).json({ Message: "Ingrese al menos un criterio de búsqueda: Referencia Operativa, SP, Número de Documento Fiscal o Número de Documento SAP." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = condicionesIdentificadoresDocumento(request, {
            referencias: listaReferencias,
            sps: listaSps,
            documentosFiscales: listaFiscales,
            documentosSap: listaSap
        }, "doc");
        // Opcional: filtra a solo los documentos cuyo material tenga este Código ERP
        // (MaterialTenant.CodigoErpReembolso). Si no se manda, se comporta igual que antes.
        request.input('codigoErp', sql.VarChar, codigoErp ? String(codigoErp).trim() : null);

        const resultado = await request
            .query(`
                SELECT
                    d.Id AS DocumentoId,
                    pr.Nombre AS Proveedor,
                    MP.Descripcion AS MaterialProveedor,
                    c.Nombre AS Cliente,
                    d.Discriminator AS Tipo_Documento,
                    d.ReferenciaOperativa AS Referencia_Operativa,
                    d.TotalMonto AS Monto_Documento,
                    CASE
                        WHEN d.DueñoDocumento_Value = '1' THEN 'Vesta'
                        WHEN d.DueñoDocumento_Value = '2' THEN 'Cliente'
                        ELSE CAST(d.DueñoDocumento_Value AS VARCHAR)
                    END AS [Dueño Documento],
                    CASE
                        WHEN d.ReembolsoStatus_Value = '0' THEN 'Inhabilitado'
                        WHEN d.ReembolsoStatus_Value = '1' THEN 'Habilitado'
                        WHEN d.ReembolsoStatus_Value = '2' THEN 'Facturado'
                        ELSE CAST(d.ReembolsoStatus_Value AS VARCHAR)
                    END AS [Estado de documento],
                    d.CreatedDate AS Fecha
                FROM Documento d
                LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
                LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
                LEFT JOIN Cliente c ON d.ClienteId = c.Id
                LEFT JOIN Proveedor pr ON d.ProveedorId = pr.Id
                OUTER APPLY (
                    SELECT TOP 1 MP2.Descripcion
                    FROM dbo.DocumentoDetalle DD2
                    JOIN dbo.MaterialProveedor MP2 ON MP2.Id = DD2.MaterialProveedorId
                    LEFT JOIN dbo.MaterialTenant MT2 ON MT2.Id = MP2.MaterialTenantId
                    WHERE DD2.DocumentoId = d.Id
                      AND (@codigoErp IS NULL OR MT2.CodigoErpReembolso = @codigoErp)
                    ORDER BY MP2.Descripcion ASC
                ) MP
                WHERE (${condiciones.join(" OR ")})
                  AND d.IsSoftDeleted = 0
                  AND (@codigoErp IS NULL OR EXISTS (
                      SELECT 1 FROM dbo.DocumentoDetalle DD3
                      JOIN dbo.MaterialProveedor MP3 ON MP3.Id = DD3.MaterialProveedorId
                      JOIN dbo.MaterialTenant MT3 ON MT3.Id = MP3.MaterialTenantId
                      WHERE DD3.DocumentoId = d.Id AND MT3.CodigoErpReembolso = @codigoErp
                  ))
                ORDER BY d.ReferenciaOperativa ASC, MP.Descripcion ASC
            `);

        // Se filtra por Aduana DESPUÉS de traer los resultados (no antes) porque esta búsqueda
        // acepta varios tipos de criterio (SP, Documento Fiscal/SAP) además de Referencia
        // Operativa -- no se sabe qué Referencia va a traer cada fila hasta que la consulta
        // ya corrió.
        const permitidasAduana = await referenciasPermitidasPorAduana(req, resultado.recordset.map((r) => r.Referencia_Operativa));
        const filas = permitidasAduana === null
            ? resultado.recordset
            : resultado.recordset.filter((r) => permitidasAduana.has(r.Referencia_Operativa));

        // Si la consulta sin filtrar sí encontró algo pero quedó todo fuera al filtrar por
        // Aduana, se avisa eso puntualmente en vez de devolver una lista vacía sin explicación
        // (que se ve igual que "no hay resultados").
        if (resultado.recordset.length > 0 && filas.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        return res.json(filas);

    } catch (error) {
        console.error("Error en documentosPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener documentos", Error: error.message });
    }
});

// Lista de Códigos ERP disponibles para llenar el desplegable de filtro: solo los que
// realmente están ligados a algún documento que coincida con el criterio actual (mismo filtro
// base que documentosPorReferencia, sin el filtro de codigoErp).
app.post('/codigosErpPorReferencia', requirePermission('cfo', 'habDoc'), async (req, res) => {
    try {
        const { referencia, referencias, sp, sps, documentoFiscal, documentosFiscales, documentoSap, documentosSap } = req.body;
        const listaReferencias = normalizarLista(referencias, referencia);
        const listaSps = normalizarLista(sps, sp);
        const listaFiscales = normalizarLista(documentosFiscales, documentoFiscal);
        const listaSap = normalizarLista(documentosSap, documentoSap);

        if (listaReferencias.length === 0 && listaSps.length === 0 && listaFiscales.length === 0 && listaSap.length === 0) {
            return res.json([]);
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = condicionesIdentificadoresDocumento(request, {
            referencias: listaReferencias,
            sps: listaSps,
            documentosFiscales: listaFiscales,
            documentosSap: listaSap
        }, "erp");

        const resultado = await request.query(`
            SELECT DISTINCT MT.CodigoErpReembolso AS CodigoErp, d.ReferenciaOperativa
            FROM Documento d
            LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
            LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
            JOIN dbo.DocumentoDetalle DD ON DD.DocumentoId = d.Id
            JOIN dbo.MaterialProveedor MP ON MP.Id = DD.MaterialProveedorId
            JOIN dbo.MaterialTenant MT ON MT.Id = MP.MaterialTenantId
            WHERE (${condiciones.join(" OR ")})
              AND d.IsSoftDeleted = 0
              AND MT.CodigoErpReembolso IS NOT NULL
        `);

        // Mismo motivo que documentosPorReferencia: se filtra por Aduana después, ya que el
        // criterio de búsqueda puede no ser la Referencia Operativa.
        const permitidasAduana = await referenciasPermitidasPorAduana(req, resultado.recordset.map((r) => r.ReferenciaOperativa));
        const codigosPermitidos = new Set(
            resultado.recordset
                .filter((r) => permitidasAduana === null || permitidasAduana.has(r.ReferenciaOperativa))
                .map((r) => r.CodigoErp)
        );

        return res.json([...codigosPermitidos].sort());

    } catch (error) {
        console.error("Error en codigosErpPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener códigos ERP", Error: error.message });
    }
});

app.post('/habilitarDocumento', requirePermission('cfo', 'habDoc'), async (req, res) => {
    try {
        const { DocumentoId, ModifiedBy } = req.body;

        if (!DocumentoId) {
            return res.status(400).json({ Message: "El documento es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // 1. Consultar el estado actual en la BD
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('documentoId', sql.UniqueIdentifier, DocumentoId)
            .query(`
                SELECT [ReembolsoStatus_Value], [DueñoDocumento_Value], [ReferenciaOperativa]
                FROM [dbo].[Documento]
                WHERE [Id] = @documentoId
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el documento." });
        }

        const status = String(validacion.recordset[0].ReembolsoStatus_Value).trim();
        const referenciaOperativa = validacion.recordset[0].ReferenciaOperativa;
        if (!(await referenciaPermitidaPorAduana(req, referenciaOperativa))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        // 2. Aplicar regla de negocio (Solo permitir si el estado es 0 = Inhabilitado)
        if (status === '1') {
            return res.status(400).json({ Message: "El documento ya se encuentra habilitado." });
        }
        if (status === '2') {
            return res.status(400).json({ Message: "El documento ya fue facturado y no se puede habilitar." });
        }
        if (status !== '0') {
            return res.status(400).json({ Message: `El documento no está en un estado válido para habilitarse (Estado: ${status}).` });
        }

        // 3. Si pasa la validación, consumir la API externa
        const resp = await fetch("https://cfows.azurewebsites.net/api/Documento/UpdateStatus", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ DocuementoId: [DocumentoId], ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`UpdateStatus → HTTP ${resp.status} para ${DocumentoId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`UpdateStatus → ${DocumentoId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        // Azure ya actualiza tanto el estado como el dueño (Vesta → Cliente) en su respuesta;
        // no hace falta (ni tenemos permiso de UPDATE) tocar la tabla directamente nosotros.
        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "habDoc",
            moduloLabel: "Habilitar Documento",
            accion: "Habilitó documento",
            referencia: referenciaOperativa || DocumentoId,
            antes: { Estado: "Inhabilitado" },
            despues: { Estado: "Habilitado" }
        });

        return res.status(200).json({ Message: "Documento habilitado con éxito", Data: data });

    } catch (error) {
        console.error("Error en habilitarDocumento:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/deshabilitarDocumento', requirePermission('cfo', 'habDoc'), async (req, res) => {
    try {
        const { DocumentoId, ModifiedBy } = req.body;

        if (!DocumentoId) {
            return res.status(400).json({ Message: "El documento es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // 1. Consultar el estado actual en la BD
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('documentoId', sql.UniqueIdentifier, DocumentoId)
            .query(`
                SELECT [ReembolsoStatus_Value], [DueñoDocumento_Value], [ReferenciaOperativa]
                FROM [dbo].[Documento]
                WHERE [Id] = @documentoId
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el documento." });
        }

        const status = String(validacion.recordset[0].ReembolsoStatus_Value).trim();
        const referenciaOperativa = validacion.recordset[0].ReferenciaOperativa;
        if (!(await referenciaPermitidaPorAduana(req, referenciaOperativa))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        // 2. Aplicar regla de negocio (Solo permitir si el estado es 1 = Habilitado)
        if (status === '0') {
            return res.status(400).json({ Message: "El documento ya se encuentra inhabilitado." });
        }
        if (status === '2') {
            return res.status(400).json({ Message: "El documento ya fue facturado y no se puede deshabilitar." });
        }
        if (status !== '1') {
            return res.status(400).json({ Message: `El documento no está en un estado válido para deshabilitarse (Estado: ${status}).` });
        }

        // 3. Si pasa la validación, consumir la API externa
        const resp = await fetch("https://cfows.azurewebsites.net/api/Documento/DeshabilitarDocumentos", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ DocumentoId: [DocumentoId], ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`DeshabilitarDocumentos → HTTP ${resp.status} para ${DocumentoId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`DeshabilitarDocumentos → ${DocumentoId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "habDoc",
            moduloLabel: "Habilitar Documento",
            accion: "Deshabilitó documento",
            referencia: referenciaOperativa || DocumentoId,
            antes: { Estado: "Habilitado" },
            despues: { Estado: "Inhabilitado" }
        });

        return res.status(200).json({ Message: "Documento deshabilitado con éxito", Data: data });

    } catch (error) {
        console.error("Error en deshabilitarDocumento:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/documentosParaEliminar', requirePermission('cfo', 'elimDoc'), async (req, res) => {
    try {
        const { referencia, referencias, sp, sps, documentoFiscal, documentosFiscales, documentoSap, documentosSap, codigoErp } = req.body;
        const listaReferencias = normalizarLista(referencias, referencia);
        const listaSps = normalizarLista(sps, sp);
        const listaFiscales = normalizarLista(documentosFiscales, documentoFiscal);
        const listaSap = normalizarLista(documentosSap, documentoSap);

        if (listaReferencias.length === 0 && listaSps.length === 0 && listaFiscales.length === 0 && listaSap.length === 0) {
            return res.status(400).json({ Message: "Ingrese al menos un criterio de búsqueda: Referencia Operativa, SP, Número de Documento Fiscal o Número de Documento SAP." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = condicionesIdentificadoresDocumento(request, {
            referencias: listaReferencias,
            sps: listaSps,
            documentosFiscales: listaFiscales,
            documentosSap: listaSap
        }, "doc");
        // Opcional: filtra a solo los documentos cuyo material tenga este Código ERP
        // (MaterialTenant.CodigoErpReembolso). Si no se manda, se comporta igual que antes.
        request.input('codigoErp', sql.VarChar, codigoErp ? String(codigoErp).trim() : null);

        const resultado = await request
            .query(`
                SELECT
                    d.Id AS Documento_ID,
                    pr.Nombre AS Proveedor,
                    MP.Descripcion AS MaterialProveedor,
                    c.Nombre AS Cliente,
                    CASE
                        WHEN d.IsSoftDeleted = 0 THEN 'Habilitado'
                        WHEN d.IsSoftDeleted = 1 THEN 'Eliminado'
                        ELSE 'Desconocido'
                    END AS IsSoftDeleted,
                    d.Discriminator AS Tipo_Documento,
                    d.ReferenciaOperativa AS Referencia_Operativa,
                    d.TotalMonto AS Monto_Documento,
                    CASE
                        WHEN d.DueñoDocumento_Value = 1 THEN 'Vesta'
                        WHEN d.DueñoDocumento_Value = 2 THEN 'Cliente'
                        ELSE 'Desconocido'
                    END AS Dueñodocumento_value,
                    d.CreatedDate AS Fecha
                FROM Documento d
                LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
                LEFT JOIN Pago p ON (sp.PagoId = p.Id)
                LEFT JOIN Cliente c ON (d.ClienteId = c.Id)
                LEFT JOIN Proveedor pr ON (d.ProveedorId = pr.Id)
                LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
                OUTER APPLY (
                    SELECT TOP 1 MP2.Descripcion, MP2.MaterialTenantId
                    FROM dbo.DocumentoDetalle DD2
                    JOIN dbo.MaterialProveedor MP2 ON MP2.Id = DD2.MaterialProveedorId
                    LEFT JOIN dbo.MaterialTenant MT2 ON MT2.Id = MP2.MaterialTenantId
                    WHERE DD2.DocumentoId = d.Id
                      AND (@codigoErp IS NULL OR MT2.CodigoErpReembolso = @codigoErp)
                    ORDER BY MP2.Descripcion ASC
                ) MP
                LEFT JOIN MaterialTenant MT ON MP.MaterialTenantId = MT.Id
                WHERE (${condiciones.join(" OR ")})
                  AND d.IsSoftDeleted = '0'
                  AND (@codigoErp IS NULL OR EXISTS (
                      SELECT 1 FROM dbo.DocumentoDetalle DD3
                      JOIN dbo.MaterialProveedor MP3 ON MP3.Id = DD3.MaterialProveedorId
                      JOIN dbo.MaterialTenant MT3 ON MT3.Id = MP3.MaterialTenantId
                      WHERE DD3.DocumentoId = d.Id AND MT3.CodigoErpReembolso = @codigoErp
                  ))
                ORDER BY d.ReferenciaOperativa ASC, MP.Descripcion ASC
            `);

        const permitidasAduana = await referenciasPermitidasPorAduana(req, resultado.recordset.map((r) => r.Referencia_Operativa));
        const filas = permitidasAduana === null
            ? resultado.recordset
            : resultado.recordset.filter((r) => permitidasAduana.has(r.Referencia_Operativa));

        if (resultado.recordset.length > 0 && filas.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        return res.json(filas);

    } catch (error) {
        console.error("Error en documentosParaEliminar:", error);
        return res.status(500).json({ Message: "Error al obtener documentos", Error: error.message });
    }
});

// Lista de Códigos ERP disponibles para llenar el desplegable de filtro: solo los que
// realmente están ligados a algún documento eliminable de la(s) Referencia(s) Operativa(s)
// ingresada(s) (mismo filtro base que documentosParaEliminar, sin el filtro de codigoErp).
app.post('/codigosErpParaEliminar', requirePermission('cfo', 'elimDoc'), async (req, res) => {
    try {
        const { referencia, referencias, sp, sps, documentoFiscal, documentosFiscales, documentoSap, documentosSap } = req.body;
        const listaReferencias = normalizarLista(referencias, referencia);
        const listaSps = normalizarLista(sps, sp);
        const listaFiscales = normalizarLista(documentosFiscales, documentoFiscal);
        const listaSap = normalizarLista(documentosSap, documentoSap);

        if (listaReferencias.length === 0 && listaSps.length === 0 && listaFiscales.length === 0 && listaSap.length === 0) {
            return res.json([]);
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = condicionesIdentificadoresDocumento(request, {
            referencias: listaReferencias,
            sps: listaSps,
            documentosFiscales: listaFiscales,
            documentosSap: listaSap
        }, "erp");

        const resultado = await request.query(`
            SELECT DISTINCT MT.CodigoErpReembolso AS CodigoErp, d.ReferenciaOperativa
            FROM Documento d
            LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
            LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
            JOIN dbo.DocumentoDetalle DD ON DD.DocumentoId = d.Id
            JOIN dbo.MaterialProveedor MP ON MP.Id = DD.MaterialProveedorId
            JOIN dbo.MaterialTenant MT ON MT.Id = MP.MaterialTenantId
            WHERE (${condiciones.join(" OR ")})
              AND d.IsSoftDeleted = '0'
              AND MT.CodigoErpReembolso IS NOT NULL
        `);

        const permitidasAduana = await referenciasPermitidasPorAduana(req, resultado.recordset.map((r) => r.ReferenciaOperativa));
        const codigosPermitidos = new Set(
            resultado.recordset
                .filter((r) => permitidasAduana === null || permitidasAduana.has(r.ReferenciaOperativa))
                .map((r) => r.CodigoErp)
        );

        return res.json([...codigosPermitidos].sort());

    } catch (error) {
        console.error("Error en codigosErpParaEliminar:", error);
        return res.status(500).json({ Message: "Error al obtener códigos ERP", Error: error.message });
    }
});

app.post('/eliminarDocumento', requirePermission('cfo', 'elimDoc'), async (req, res) => {
    try {
        const { DocumentoId, ModifiedBy, Observacion } = req.body;

        if (!DocumentoId) {
            return res.status(400).json({ Message: "El documento es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar el motivo de la eliminación." });
        }

        // 1. Consultar el documento actual en la BD
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('documentoId', sql.UniqueIdentifier, DocumentoId)
            .query(`
                SELECT [IsSoftDeleted], [Discriminator], [ReferenciaOperativa]
                FROM [dbo].[Documento]
                WHERE [Id] = @documentoId
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el documento." });
        }
        if (!(await referenciaPermitidaPorAduana(req, validacion.recordset[0].ReferenciaOperativa))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const { IsSoftDeleted, Discriminator, ReferenciaOperativa: referenciaOperativa } = validacion.recordset[0];

        // 2. Aplicar reglas de negocio
        if (IsSoftDeleted) {
            return res.status(400).json({ Message: "El documento ya fue eliminado." });
        }

        // 3. Los DocumentoFiscalLiquidacion usan un endpoint distinto al resto de documentos.
        const esFiscalLiquidacion = Discriminator === 'DocumentoFiscalLiquidacion';
        const urlEliminar = esFiscalLiquidacion
            ? "https://cfows.azurewebsites.net/api/DocumentoFiscalLiquidacion/DCUpdateISDCreatedFiscal"
            : "https://cfows.azurewebsites.net/api/Documento/DCUpdateISDCreated";

        const resp = await fetch(urlEliminar, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id: DocumentoId, ModifiedBy, Observacion, EnviarCorreo: true })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`${urlEliminar} → HTTP ${resp.status} para ${DocumentoId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`${urlEliminar} → ${DocumentoId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "elimDoc",
            moduloLabel: "Eliminar Documento",
            accion: "Eliminó documento",
            referencia: referenciaOperativa || DocumentoId,
            motivo: Observacion,
            antes: { Estado: "Activo" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Documento eliminado con éxito", Data: data });

    } catch (error) {
        console.error("Error en eliminarDocumento:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Módulo Reclasificación de Documentos: busca documentos igual que Eliminar Documento (mismo
// criterio: Referencia/SP/Documento Fiscal/Documento SAP + filtro opcional de Código ERP), pero
// en vez de eliminarlos los reasigna a otra Referencia Operativa, vía
// api/Documento/ReclasificarReferenciaOperativa. Rutas separadas (no se reutilizan
// documentosParaEliminar/codigosErpParaEliminar) porque cada módulo tiene su propio permiso.
app.post('/documentosParaReclasificar', requirePermission('cfo', 'reclasificarDocumento'), async (req, res) => {
    try {
        const { referencia, referencias, sp, sps, documentoFiscal, documentosFiscales, documentoSap, documentosSap, codigoErp } = req.body;
        const listaReferencias = normalizarLista(referencias, referencia);
        const listaSps = normalizarLista(sps, sp);
        const listaFiscales = normalizarLista(documentosFiscales, documentoFiscal);
        const listaSap = normalizarLista(documentosSap, documentoSap);

        if (listaReferencias.length === 0 && listaSps.length === 0 && listaFiscales.length === 0 && listaSap.length === 0) {
            return res.status(400).json({ Message: "Ingrese al menos un criterio de búsqueda: Referencia Operativa, SP, Número de Documento Fiscal o Número de Documento SAP." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = condicionesIdentificadoresDocumento(request, {
            referencias: listaReferencias,
            sps: listaSps,
            documentosFiscales: listaFiscales,
            documentosSap: listaSap
        }, "doc");
        request.input('codigoErp', sql.VarChar, codigoErp ? String(codigoErp).trim() : null);

        // Columnas tal como las pidió el usuario (consulta de SSMS que ya usaba para ubicar el
        // documento correcto a mano antes de reclasificarlo manualmente) -- se condensa en el
        // mismo WHERE dinámico por Referencia/SP/Documento Fiscal/Documento SAP que ya usan los
        // demás módulos de Documento, más el filtro opcional de Código ERP. A diferencia de
        // documentosParaEliminar (que usa OUTER APPLY TOP 1 para no duplicar filas), aquí se
        // deja el LEFT JOIN directo a DocumentoDetalle/MaterialProveedor/MaterialTenant tal
        // como en la consulta original: un documento con varias líneas de material aparece una
        // vez por línea, lo cual es la intención (ver el detalle de cada línea antes de elegir
        // cuál documento reclasificar). Documento_ID es siempre el mismo para esas filas
        // repetidas, así que "Reclasificar" sobre cualquiera de ellas aplica al mismo documento.
        const resultado = await request
            .query(`
                SELECT
                    d.Id AS Documento_ID,
                    pr.Nombre AS Proveedor,
                    pr.PersonaId AS Proveedor_PersonaId,
                    c.Id AS Cliente_ID,
                    c.Nombre AS Cliente,
                    d.Discriminator AS Tipo_Documento,
                    d.ReferenciaOperativa AS Referencia_Operativa,
                    d.NumeroDocumentoFiscal AS Numero_DocumentoFiscal,
                    d.TotalMonto AS Monto_Documento,
                    CASE
                        WHEN d.DueñoDocumento_Value = 1 THEN 'Vesta'
                        WHEN d.DueñoDocumento_Value = 2 THEN 'Cliente'
                        ELSE 'Desconocido'
                    END AS Dueñodocumento_value,
                    d.ReembolsoStatus_Value,
                    DD.PrecioVenta,
                    DD.Impuesto,
                    d.Moneda_Value,
                    d.FlagTasaDeSeguridad,
                    rc.NumeroDocumentoSap AS NumeroDocumento_Sap,
                    sp.FechaPago AS Fecha_Solicitud_Pago,
                    p.CreatedDate AS Fecha_Creacion_Pago,
                    p.FechaDigitalizacion AS Fecha_Oficial_Pago,
                    sp.[Unique] AS Numero_SolicitudDePago,
                    p.ReferenciaBancaria,
                    p.RegistroSap AS Registro_Sap,
                    MP.Descripcion AS MaterialProveedor,
                    MP.Id AS MaterialProveedor_ID,
                    MT.CodigoErpReembolso,
                    MT.CuentaMayor,
                    d.CreatedBy,
                    CASE
                        WHEN d.IsSoftDeleted = 0 THEN 'Habilitado'
                        WHEN d.IsSoftDeleted = 1 THEN 'Eliminado'
                        ELSE 'Desconocido'
                    END AS IsSoftDeleted,
                    d.CreatedDate AS Fecha,
                    d.RegistroContableFacturaId,
                    d.RegistroContableId,
                    rc.MensajeSap
                FROM Documento d
                LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
                LEFT JOIN Pago p ON (sp.PagoId = p.Id)
                LEFT JOIN Cliente c ON (d.ClienteId = c.Id)
                LEFT JOIN Proveedor pr ON (d.ProveedorId = pr.Id)
                LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
                LEFT JOIN dbo.DocumentoDetalle DD ON DD.DocumentoId = d.Id
                LEFT JOIN dbo.MaterialProveedor MP ON MP.Id = DD.MaterialProveedorId
                LEFT JOIN MaterialTenant MT ON MP.MaterialTenantId = MT.Id
                WHERE (${condiciones.join(" OR ")})
                  AND d.IsSoftDeleted = '0'
                  AND (@codigoErp IS NULL OR MT.CodigoErpReembolso = @codigoErp)
                ORDER BY d.ReferenciaOperativa ASC, MP.Descripcion ASC
            `);

        const permitidasAduana = await referenciasPermitidasPorAduana(req, resultado.recordset.map((r) => r.Referencia_Operativa));
        const filas = permitidasAduana === null
            ? resultado.recordset
            : resultado.recordset.filter((r) => permitidasAduana.has(r.Referencia_Operativa));

        if (resultado.recordset.length > 0 && filas.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        return res.json(filas);

    } catch (error) {
        console.error("Error en documentosParaReclasificar:", error);
        return res.status(500).json({ Message: "Error al obtener documentos", Error: error.message });
    }
});

app.post('/codigosErpParaReclasificar', requirePermission('cfo', 'reclasificarDocumento'), async (req, res) => {
    try {
        const { referencia, referencias, sp, sps, documentoFiscal, documentosFiscales, documentoSap, documentosSap } = req.body;
        const listaReferencias = normalizarLista(referencias, referencia);
        const listaSps = normalizarLista(sps, sp);
        const listaFiscales = normalizarLista(documentosFiscales, documentoFiscal);
        const listaSap = normalizarLista(documentosSap, documentoSap);

        if (listaReferencias.length === 0 && listaSps.length === 0 && listaFiscales.length === 0 && listaSap.length === 0) {
            return res.json([]);
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = condicionesIdentificadoresDocumento(request, {
            referencias: listaReferencias,
            sps: listaSps,
            documentosFiscales: listaFiscales,
            documentosSap: listaSap
        }, "erp");

        const resultado = await request.query(`
            SELECT DISTINCT MT.CodigoErpReembolso AS CodigoErp, d.ReferenciaOperativa
            FROM Documento d
            LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
            LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
            JOIN dbo.DocumentoDetalle DD ON DD.DocumentoId = d.Id
            JOIN dbo.MaterialProveedor MP ON MP.Id = DD.MaterialProveedorId
            JOIN dbo.MaterialTenant MT ON MT.Id = MP.MaterialTenantId
            WHERE (${condiciones.join(" OR ")})
              AND d.IsSoftDeleted = '0'
              AND MT.CodigoErpReembolso IS NOT NULL
        `);

        const permitidasAduana = await referenciasPermitidasPorAduana(req, resultado.recordset.map((r) => r.ReferenciaOperativa));
        const codigosPermitidos = new Set(
            resultado.recordset
                .filter((r) => permitidasAduana === null || permitidasAduana.has(r.ReferenciaOperativa))
                .map((r) => r.CodigoErp)
        );

        return res.json([...codigosPermitidos].sort());

    } catch (error) {
        console.error("Error en codigosErpParaReclasificar:", error);
        return res.status(500).json({ Message: "Error al obtener códigos ERP", Error: error.message });
    }
});

app.post('/reclasificarDocumento', requirePermission('cfo', 'reclasificarDocumento'), async (req, res) => {
    try {
        const { DocumentoId, ModifiedBy, NuevaReferenciaOperativa } = req.body;
        const nuevaReferenciaTrim = (NuevaReferenciaOperativa || "").trim();

        if (!DocumentoId) {
            return res.status(400).json({ Message: "El documento es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!nuevaReferenciaTrim) {
            return res.status(400).json({ Message: "Debe indicar la nueva Referencia Operativa." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('documentoId', sql.UniqueIdentifier, DocumentoId)
            .query(`
                SELECT [IsSoftDeleted], [ReferenciaOperativa]
                FROM [dbo].[Documento]
                WHERE [Id] = @documentoId
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el documento." });
        }
        const { IsSoftDeleted, ReferenciaOperativa: referenciaActual } = validacion.recordset[0];

        if (IsSoftDeleted) {
            return res.status(400).json({ Message: "El documento está eliminado, no se puede reclasificar." });
        }
        if (referenciaActual && referenciaActual.trim().toUpperCase() === nuevaReferenciaTrim.toUpperCase()) {
            return res.status(400).json({ Message: "La nueva Referencia Operativa debe ser distinta a la actual." });
        }
        // Se valida Aduana tanto de la Referencia actual como de la nueva: un usuario
        // restringido por Aduana no debe poder mover un documento hacia (ni venir de) una
        // Referencia fuera de las Aduanas que tiene asignadas.
        if (!(await referenciaPermitidaPorAduana(req, referenciaActual))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }
        if (!(await referenciaPermitidaPorAduana(req, nuevaReferenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const poolHr = await conexion(BasesDeDatos.HojaDeRuta);
        const existeHr = await poolHr.request()
            .input('referencia', sql.VarChar, nuevaReferenciaTrim)
            .query(`SELECT TOP 1 1 AS Existe FROM HojaRuta WHERE NumeroHojaRuta = @referencia`);
        if (existeHr.recordset.length === 0) {
            return res.status(404).json({ Message: "No existe Hoja de Ruta para la nueva Referencia Operativa." });
        }

        // CorreosAdd: el correo BAC-EX de quien ejecuta la reclasificación (no el del
        // autorizador elegido en ModifiedBy), para que a esa persona también le llegue la
        // notificación de Azure, no solo a los destinatarios por defecto del documento.
        const correosAdd = req.user.correo ? [req.user.correo] : [];

        const resp = await fetch("https://cfows.azurewebsites.net/api/Documento/ReclasificarReferenciaOperativa", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ DocumentoId, NuevaReferenciaOperativa: nuevaReferenciaTrim, ModifiedBy, EnviarCorreo: true, CorreosAdd: correosAdd })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`ReclasificarReferenciaOperativa → HTTP ${resp.status} para ${DocumentoId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`ReclasificarReferenciaOperativa → ${DocumentoId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "reclasificarDocumento",
            moduloLabel: "Reclasificación de Documentos",
            accion: "Reclasificó documento a otra Referencia Operativa",
            referencia: referenciaActual || DocumentoId,
            antes: { ReferenciaOperativa: referenciaActual },
            despues: { ReferenciaOperativa: nuevaReferenciaTrim }
        });

        return res.status(200).json({ Message: "Documento reclasificado con éxito", Data: data });

    } catch (error) {
        console.error("Error en reclasificarDocumento:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/contrarecibosPorCodigo', requirePermission('cfo', 'contrarecibo'), async (req, res) => {
    try {
        const { codigoInterno, codigosInternos } = req.body;
        const listaCodigos = Array.isArray(codigosInternos)
            ? codigosInternos.map((c) => String(c).trim()).filter(Boolean)
            : (codigoInterno ? [String(codigoInterno).trim()] : []);

        if (listaCodigos.length === 0) {
            return res.status(400).json({ Message: "El código interno es requerido." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = listaCodigos.map((valor, i) => {
            const nombre = `codigo${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });

        const resultado = await request
            .query(`
                SELECT
                    cr.Id,
                    cr.ClienteId,
                    c.Nombre AS Cliente,
                    cr.CodigoInterno,
                    cr.Observacion,
                    cr.TotalMonto_Amount AS Monto,
                    CASE WHEN cr.IsSoftDeleted = 1 THEN 'Eliminado' ELSE 'Activo' END AS Estado
                FROM ContraRecibo cr
                LEFT JOIN Cliente c ON cr.ClienteId = c.Id
                WHERE cr.CodigoInterno IN (${parametros.join(", ")})
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en contrarecibosPorCodigo:", error);
        return res.status(500).json({ Message: "Error al obtener contrarecibos", Error: error.message });
    }
});

app.post('/eliminarContrarecibo', requirePermission('cfo', 'contrarecibo'), async (req, res) => {
    try {
        const { Id, ModifiedBy, Observacion } = req.body;

        if (!Id) {
            return res.status(400).json({ Message: "El contrarecibo es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar el motivo de la eliminación." });
        }

        // 1. Consultar el contrarecibo actual en la BD
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`
                SELECT [IsSoftDeleted], [CodigoInterno]
                FROM [dbo].[ContraRecibo]
                WHERE [Id] = @id
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el contrarecibo." });
        }
        if (validacion.recordset[0].IsSoftDeleted) {
            return res.status(400).json({ Message: "El contrarecibo ya fue eliminado." });
        }
        const codigoInterno = validacion.recordset[0].CodigoInterno;

        // 2. Si pasa la validación, consumir la API externa
        const resp = await fetch("https://cfows.azurewebsites.net/api/Contrarecibo/Delete", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id, Observacion, ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Contrarecibo/Delete → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`Contrarecibo/Delete → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "contrarecibo",
            moduloLabel: "Eliminar ContraRecibo",
            accion: "Eliminó contrarecibo",
            referencia: codigoInterno || Id,
            motivo: Observacion,
            antes: { Estado: "Activo" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Contrarecibo eliminado con éxito", Data: data });

    } catch (error) {
        console.error("Error en eliminarContrarecibo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/documentosParaRedondeo', requirePermission('cfo', 'redondeo'), async (req, res) => {
    try {
        const { sp, sps } = req.body;
        const listaSps = Array.isArray(sps)
            ? sps.map((s) => String(s).trim()).filter(Boolean)
            : (sp ? [String(sp).trim()] : []);

        if (listaSps.length === 0) {
            return res.status(400).json({ Message: "El número de Solicitud de Pago (SP) es requerido." });
        }
        // sp.[Unique] es bigint en la base; si se manda tal cual un valor no numérico, SQL Server
        // truena al convertir ("Error converting data type varchar to bigint") y se ve como un
        // error de servidor genérico. Se valida aquí para dar un mensaje claro en su lugar.
        const spNoNumerico = listaSps.find((valor) => !/^\d+$/.test(valor));
        if (spNoNumerico) {
            return res.status(400).json({ Message: `El número de SP "${spNoNumerico}" no es válido. Debe contener solo números.` });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = listaSps.map((valor, i) => {
            const nombre = `sp${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });

        const resultado = await request
            .query(`
                SELECT
                    d.Id,
                    pr.Nombre AS Proveedor,
                    pr.PersonaId,
                    c.Id AS Cliente_Id,
                    c.Nombre AS Cliente,
                    d.Discriminator AS Tipo_Documento,
                    d.ReferenciaOperativa AS Referencia_Operativa,
                    d.NumeroDocumentoFiscal AS Numero_DocumentoFiscal,
                    d.TotalMonto AS Monto_Documento,
                    d.DueñoDocumento_Value,
                    d.ReembolsoStatus_Value,
                    dd.PrecioVenta,
                    dd.Impuesto,
                    d.Moneda_Value,
                    d.FlagTasaDeSeguridad,
                    rc.NumeroDocumentoSap AS NumeroDocumento_Sap,
                    sp.FechaPago AS Fecha_Solicitud_Pago,
                    p.CreatedDate AS Fecha_Creacion_Pago,
                    p.FechaDigitalizacion AS Fecha_oficial_Pago,
                    sp.[Unique] AS Numero_SolicitudDePago,
                    p.ReferenciaBancaria AS ReferenciaBancaria,
                    p.[Unique] AS NumeroSolicitudDePago,
                    p.RegistroSap AS Registro_Sap,
                    MP.Descripcion AS MaterialProveedor,
                    MP.Id AS MaterialProveedorId,
                    MT.CodigoErpReembolso,
                    MT.CuentaMayor,
                    d.CreatedBy,
                    d.CreatedDate,
                    d.RegistroContableFacturaId,
                    d.RegistroContableId,
                    rc.MensajeSAp
                FROM Documento d
                LEFT JOIN SolicitudDePago AS sp ON (d.Id = sp.Id)
                LEFT JOIN Pago p ON (sp.PagoId = p.Id)
                LEFT JOIN Cliente c ON (d.ClienteId = c.Id)
                LEFT JOIN Proveedor pr ON (d.ProveedorId = pr.Id)
                LEFT JOIN RegistroContable rc ON (d.RegistroContableId = rc.Id)
                OUTER APPLY (
                    SELECT TOP 1 DD.PrecioVenta, DD.Impuesto, DD.MaterialProveedorId
                    FROM dbo.DocumentoDetalle DD
                    WHERE DD.DocumentoId = d.Id
                    ORDER BY DD.PrecioVenta DESC
                ) dd
                LEFT JOIN dbo.MaterialProveedor MP ON MP.Id = dd.MaterialProveedorId
                LEFT JOIN MaterialTenant MT ON MP.MaterialTenantId = MT.Id
                WHERE sp.[Unique] IN (${parametros.join(", ")})
                  AND d.IsSoftDeleted = 0
                ORDER BY d.Id ASC
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en documentosParaRedondeo:", error);
        return res.status(500).json({ Message: "Error al obtener documentos", Error: error.message });
    }
});

app.post('/redondearDocumentos', requirePermission('cfo', 'redondeo'), async (req, res) => {
    try {
        const { Ids, ModifiedBy } = req.body;

        if (!Array.isArray(Ids) || Ids.length === 0) {
            return res.status(400).json({ Message: "Debe seleccionar al menos un documento para redondear." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Validar contra el monto real en base de datos que ningún documento exceda el límite de redondeo.
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = Ids.map((id, i) => {
            const nombre = `id${i}`;
            request.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const validacion = await request.query(`
            SELECT Id, TotalMonto, ReferenciaOperativa
            FROM Documento
            WHERE Id IN (${parametros.join(", ")})
        `);

        const noRedondeables = validacion.recordset.filter((doc) => !puedeRedondear(doc.TotalMonto));
        if (noRedondeables.length > 0) {
            return res.status(400).json({
                Message: `No se puede redondear: ${noRedondeables.length} documento(s) no tienen un monto válido.`
            });
        }

        const referenciasOperativas = [...new Set(validacion.recordset.map((doc) => doc.ReferenciaOperativa).filter(Boolean))];

        const resp = await fetch("https://cfows.azurewebsites.net/api/Documento/Redondeo", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Ids, ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Documento/Redondeo → HTTP ${resp.status}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`Documento/Redondeo → ${JSON.stringify(Ids)}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        // Solo para la bitácora: vuelve a consultar los montos ya redondeados, para poder
        // mostrar el antes/después real de cada documento (el monto redondeado en sí lo
        // calcula el servicio externo, no se conoce de antemano acá).
        const montosAntes = Object.fromEntries(validacion.recordset.map((doc) => [doc.Id, doc.TotalMonto]));
        let montosDespues = {};
        try {
            const consultaDespues = await request.query(`
                SELECT Id, TotalMonto FROM Documento WHERE Id IN (${parametros.join(", ")})
            `);
            montosDespues = Object.fromEntries(consultaDespues.recordset.map((doc) => [doc.Id, doc.TotalMonto]));
        } catch {
            // Si falla, la bitácora solo queda sin el monto "después"; no se interrumpe la respuesta.
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "redondeo",
            moduloLabel: "Redondeo de Documentos",
            accion: `Redondeó ${Ids.length} documento(s)`,
            referencia: referenciasOperativas.join(", ") || Ids.join(", "),
            antes: { Monto: Ids.map((id) => montosAntes[id]).join(", ") },
            despues: { Monto: Ids.map((id) => montosDespues[id] ?? "—").join(", ") }
        });

        return res.status(200).json({ Message: "Documentos redondeados con éxito", Data: data });

    } catch (error) {
        console.error("Error en redondearDocumentos:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/aduanaPorReferencia', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const { referencia } = req.body;
        if (!referencia) {
            return res.status(400).json({ Message: "La referencia operativa es requerida." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT
                    SO.ReferenciaOperativa,
                    SO.CentroSuministrador,
                    S.Nombre,
                    SO.Status_Value,
                    CASE
                        WHEN SO.Status_Value = 3 THEN 'Facturado'
                        WHEN SO.Status_Value = 2 THEN 'Entregada de Documentos'
                        WHEN SO.Status_Value = 1 THEN 'Creado'
                        ELSE 'Estado Desconocido'
                    END AS Status_DisplayName,
                    SO.Digitalizado,
                    SO.IsSoftDeleted
                FROM dbo.SalesOrder SO
                LEFT JOIN dbo.Sitio S ON S.OficinaVenta = SO.OficinaVenta
                WHERE SO.ReferenciaOperativa = @referencia
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en aduanaPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener datos de aduana", Error: error.message });
    }
});

app.post('/componentePorReferencias', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const { referencias } = req.body;
        const lista = Array.isArray(referencias)
            ? referencias.map((r) => String(r).trim()).filter(Boolean)
            : [];

        if (lista.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos una Referencia Operativa." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = lista.map((valor, i) => {
            const nombre = `ref${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });

        const resultado = await request.query(`
            SELECT
                SO.ReferenciaOperativa,
                SD.id AS SalesOrderDetalleId,
                C.ID AS Componente_ID,
                C.Descripcion,
                SO.CentroSuministrador,
                SO.OficinaVenta,
                SO.IsSoftDeleted,
                LEN(SO.Observacion) AS ObservacionLongitud
            FROM [dbo].[SalesOrderDetalle] SD
            LEFT JOIN [dbo].[SalesOrder] SO ON SO.id = SD.salesOrderId
            LEFT JOIN [dbo].[Componente] C ON C.ID = SD.ComponenteID
            WHERE SO.ReferenciaOperativa IN (${parametros.join(", ")})
              AND SO.IsSoftDeleted = 0
        `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en componentePorReferencias:", error);
        return res.status(500).json({ Message: "Error al obtener componentes", Error: error.message });
    }
});

// Componentes "genéricos" fijos (uno por Aduana/Régimen, no ligados a ninguna Referencia
// Operativa en particular) que sirven de respaldo para Cambio de Componente cuando una
// Referencia no tiene ninguna otra Referencia de Ejemplo disponible (mismo Cliente + Aduana +
// prefijo de Gestión) de la cual tomar un Componente de comparación. Lista fija entregada por
// el negocio -- mismo criterio que ADUANAS_CUADRILLA (ver más abajo).
const COMPONENTES_EXTERNOS_ADUANA = {
    puertoCortes: { label: "DUCA D/IMPORT/PUERTO CORTES", componenteId: "CF527210-A6CE-4D95-82D4-1CA0D3D5FFA5" },
    corinto: { label: "DUCA D/IMPORT/CORINTO", componenteId: "DBF9D0FE-3FDF-4808-B23B-1CDD78F07D46" },
    guasaule: { label: "DUCA D/IMPORT/GUASAULE", componenteId: "2CBA24FC-D3F9-4668-846C-1C0216FEEDB3" },
    elFlorido: { label: "DUCA D/IMPORT/EL FLORIDO", componenteId: "7DD8FA7B-A084-4D3A-B642-1CDD7905071B" },
    amatillo: { label: "DUCA D/IMPORT/AMATILLO", componenteId: "2F5F18AE-4406-4939-8314-1C6BB4051CB3" },
    aguaCaliente: { label: "DUCA D/IMPORT/AGUA CALIENTE", componenteId: "D51CC03D-2D31-48A8-B933-1CDD78D41F08" },
    elPoy: { label: "DUCA D/IMPORT/EL POY", componenteId: "FDC48794-6B2E-41AB-A8EE-1C63AA8318FE" },
    lasManos: { label: "DUCA D/IMPORT/LAS MANOS", componenteId: "8AB14DA8-8F61-4811-9AFC-1CDD7921619F" },
    laMesa: { label: "DUCA D/IMPORT/LA MESA", componenteId: "83B2B77D-1F38-4A9D-8FB9-2317FF15FDD6" },
    puertoCastilla: { label: "DUCA D/IMPORT/PUERTO CASTILLA", componenteId: "466DB6C5-C73F-4D77-8AEE-2317FF61CE5A" },
    toncontin: { label: "DUCA D/IMPORT/TONCONTIN", componenteId: "EC836B9F-1870-4D50-A71B-2379B7C2181D" },
};

app.get('/componentesExternosAduana', requirePermission('cfo', 'cambio'), (req, res) => {
    res.json(Object.entries(COMPONENTES_EXTERNOS_ADUANA).map(([key, a]) => ({ key, label: a.label })));
});

// Resuelve, para un Componente externo fijo, la Oficina de Venta / Centro Suministrador reales
// con los que debe quedar la Referencia -- se toman "prestados" de cualquier Referencia
// Operativa (activa de preferencia) que ya use ese mismo Componente, ya que esos dos campos
// viven en SalesOrder, no en Componente.
app.post('/componenteExternoPorAduana', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const { key } = req.body;
        const aduana = COMPONENTES_EXTERNOS_ADUANA[key];
        if (!aduana) {
            return res.status(400).json({ Message: "Debe seleccionar un Componente externo válido." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('id', sql.UniqueIdentifier, aduana.componenteId)
            .query(`
                SELECT TOP 1
                    C.ID AS Componente_ID,
                    C.Descripcion,
                    SO.CentroSuministrador,
                    SO.OficinaVenta
                FROM [dbo].[Componente] C
                LEFT JOIN [dbo].[SalesOrderDetalle] SD ON SD.ComponenteID = C.ID
                LEFT JOIN [dbo].[SalesOrder] SO ON SO.id = SD.salesOrderId
                WHERE C.ID = @id
                ORDER BY CASE WHEN SO.IsSoftDeleted = 0 THEN 0 ELSE 1 END
            `);
        const fila = resultado.recordset[0];
        if (!fila || !fila.Componente_ID) {
            return res.status(404).json({ Message: "No se encontró ese Componente externo en la base de datos." });
        }
        if (!fila.OficinaVenta || !fila.CentroSuministrador) {
            return res.status(404).json({ Message: "Ese Componente externo no tiene ninguna Referencia Operativa de la cual tomar Oficina de Venta / Centro Suministrador." });
        }

        return res.json({
            ReferenciaOperativa: `Externo: ${aduana.label}`,
            SalesOrderDetalleId: null,
            Componente_ID: fila.Componente_ID,
            Descripcion: fila.Descripcion,
            CentroSuministrador: fila.CentroSuministrador,
            OficinaVenta: fila.OficinaVenta,
            IsSoftDeleted: false,
            ObservacionLongitud: 0,
        });
    } catch (error) {
        console.error("Error en componenteExternoPorAduana:", error);
        return res.status(500).json({ Message: "Error al buscar el Componente externo", Error: error.message });
    }
});

// Igual que componenteExternoPorAduana, pero para cuando el usuario ya conoce el Componente_ID
// exacto que necesita (porque no tiene a mano el nombre para buscarlo entre las Referencias de
// Ejemplo ni entre los Componentes externos fijos por Aduana) y quiere escribirlo directo.
const REGEX_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
app.post('/componentePorId', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const componenteId = String(req.body.componenteId || "").trim();
        if (!componenteId) {
            return res.status(400).json({ Message: "Debe indicar el ID del Componente." });
        }
        if (!REGEX_GUID.test(componenteId)) {
            return res.status(400).json({ Message: "Ese ID no tiene el formato correcto (debe ser un GUID)." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('id', sql.UniqueIdentifier, componenteId)
            .query(`
                SELECT TOP 1
                    C.ID AS Componente_ID,
                    C.Descripcion,
                    SO.CentroSuministrador,
                    SO.OficinaVenta
                FROM [dbo].[Componente] C
                LEFT JOIN [dbo].[SalesOrderDetalle] SD ON SD.ComponenteID = C.ID
                LEFT JOIN [dbo].[SalesOrder] SO ON SO.id = SD.salesOrderId
                WHERE C.ID = @id
                ORDER BY CASE WHEN SO.IsSoftDeleted = 0 THEN 0 ELSE 1 END
            `);
        const fila = resultado.recordset[0];
        if (!fila || !fila.Componente_ID) {
            return res.status(404).json({ Message: "No se encontró ningún Componente con ese ID." });
        }
        if (!fila.OficinaVenta || !fila.CentroSuministrador) {
            return res.status(404).json({ Message: "Ese Componente no tiene ninguna Referencia Operativa de la cual tomar Oficina de Venta / Centro Suministrador." });
        }

        return res.json({
            ReferenciaOperativa: "Ingresado por ID",
            SalesOrderDetalleId: null,
            Componente_ID: fila.Componente_ID,
            Descripcion: fila.Descripcion,
            CentroSuministrador: fila.CentroSuministrador,
            OficinaVenta: fila.OficinaVenta,
            IsSoftDeleted: false,
            ObservacionLongitud: 0,
        });
    } catch (error) {
        console.error("Error en componentePorId:", error);
        return res.status(500).json({ Message: "Error al buscar el Componente por ID", Error: error.message });
    }
});

// Asigna el mismo Componente nuevo a una o varias Referencias Operativas (Detalles) en un
// solo llamado al servicio externo (SalesOrder/UpdateComponenteList ya acepta una lista).
app.post('/actualizarComponenteLista', requirePermission('cfo', 'cambio'), async (req, res) => {
    try {
        const { Detalles, ComponenteId, OficinaVenta, CentroSuministrador, ModifiedBy, Observacion, ComponenteNuevoDescripcion } = req.body;

        const lista = Array.isArray(Detalles) ? Detalles.filter((d) => d?.SalesOrderDetalleId) : [];

        if (lista.length === 0) {
            return res.status(400).json({ Message: "Debe seleccionar al menos una Referencia Operativa." });
        }
        if (!ComponenteId) {
            return res.status(400).json({ Message: "Debe seleccionar el nuevo componente." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar el motivo del cambio." });
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/UpdateComponenteList", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                ModifiedBy,
                Observacion: Observacion.trim(),
                List: lista.map((d) => ({ SalesOrderDetalleId: d.SalesOrderDetalleId, ComponenteId, OficinaVenta, CentroSuministrador }))
            })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`SalesOrder/UpdateComponenteList (lista) → HTTP ${resp.status}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`SalesOrder/UpdateComponenteList (lista) → ${lista.length} referencia(s):`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        for (const d of lista) {
            registrarActividad({
                usuarioId: req.user.id,
                usuarioNombre: req.user.nombreCompleto,
                areaKey: "cfo",
                areaLabel: "CFO",
                moduloKey: "cambio",
                moduloLabel: "Cambio de Componente",
                accion: "Actualizó componente (lote)",
                referencia: d.ReferenciaOperativa || d.SalesOrderDetalleId,
                motivo: Observacion,
                antes: { Componente: d.ComponenteAnteriorDescripcion || "—" },
                despues: { Componente: ComponenteNuevoDescripcion || ComponenteId }
            });
        }

        return res.status(200).json({ Message: `Componente actualizado con éxito en ${lista.length} referencia(s)`, Data: data });

    } catch (error) {
        console.error("Error en actualizarComponenteLista:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Valores fijos para todo Documento Provisional NIC creado desde este módulo.
// Lo único que varía por creación es la ReferenciaOperativa; todo lo demás es
// exactamente el mismo JSON de ejemplo, sin modificar nada.
const DOCUMENTO_PROVISIONAL_NIC = {
    Moneda: 558,
    PaisId: "C7194841-BB94-4903-ADD7-0065CC7AF42C",
    Observacion: "Creado despues de facturacion, revisar como costearlo",
    DueñoDocumento: 1,
    Division: "9095",
    ProveedorId: "2AD9E57F-6C10-420A-9334-10EDE479CAFB",
    ClienteId: "2F51BA44-3A35-4AF9-ABC1-12E08D47F362",
    CreatedBy: "72545B19-EE37-4343-8383-1F5B35DB65D7",
    Cantidad: 1,
    PrecioVenta: 183.12,
    Impuesto: 27.47,
    Total: 210.59,
    MaterialProveedorId: "3147E0F0-5F78-481A-9160-163C94291198",
    TenantId: "2B45F90A-6691-4829-BA76-0F7B53790453",
    ContextoId: "30D1014C-D443-42EE-8015-005FB0D9FA00",
    SolicitanteDocumentoId: "72545B19-EE37-4343-8383-1F5B35DB65D7",
};

app.post('/crearDocumentoProvisionalNic', requirePermission('cfo', 'docProvisionalNic'), async (req, res) => {
    try {
        const { ReferenciaOperativa } = req.body;

        if (!ReferenciaOperativa) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/DocumentoProvisional/CreateMany", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                DocumentoProvisionales: [{
                    ReferenciaOperativa,
                    Moneda: DOCUMENTO_PROVISIONAL_NIC.Moneda,
                    PaisId: DOCUMENTO_PROVISIONAL_NIC.PaisId,
                    Observacion: DOCUMENTO_PROVISIONAL_NIC.Observacion,
                    DueñoDocumento: DOCUMENTO_PROVISIONAL_NIC.DueñoDocumento,
                    Division: DOCUMENTO_PROVISIONAL_NIC.Division,
                    ProveedorId: DOCUMENTO_PROVISIONAL_NIC.ProveedorId,
                    ClienteId: DOCUMENTO_PROVISIONAL_NIC.ClienteId,
                    CreatedBy: DOCUMENTO_PROVISIONAL_NIC.CreatedBy,
                    DocumentoProvisionalDetalles: [{
                        Cantidad: DOCUMENTO_PROVISIONAL_NIC.Cantidad,
                        PrecioVenta: DOCUMENTO_PROVISIONAL_NIC.PrecioVenta,
                        Impuesto: DOCUMENTO_PROVISIONAL_NIC.Impuesto,
                        Total: DOCUMENTO_PROVISIONAL_NIC.Total,
                        MaterialProveedorId: DOCUMENTO_PROVISIONAL_NIC.MaterialProveedorId
                    }],
                    TenantId: DOCUMENTO_PROVISIONAL_NIC.TenantId
                }],
                ContextoId: DOCUMENTO_PROVISIONAL_NIC.ContextoId,
                SolicitanteDocumentoId: DOCUMENTO_PROVISIONAL_NIC.SolicitanteDocumentoId
            })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`DocumentoProvisional/CreateMany → HTTP ${resp.status} para ${ReferenciaOperativa}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`DocumentoProvisional/CreateMany → ${ReferenciaOperativa}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "docProvisionalNic",
            moduloLabel: "Documento Provisional NIC (Proveedores)",
            accion: "Creó Documento Provisional NIC",
            referencia: ReferenciaOperativa,
            despues: {
                Cantidad: DOCUMENTO_PROVISIONAL_NIC.Cantidad,
                "Precio Venta": DOCUMENTO_PROVISIONAL_NIC.PrecioVenta,
                Impuesto: DOCUMENTO_PROVISIONAL_NIC.Impuesto,
                Total: DOCUMENTO_PROVISIONAL_NIC.Total
            }
        });

        return res.status(200).json({ Message: "Documento Provisional creado con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearDocumentoProvisionalNic:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/facturasPorReferencia', requirePermission('cfo', 'anulacionFacturas'), async (req, res) => {
    try {
        const { referencias } = req.body;
        const listaReferencias = Array.isArray(referencias)
            ? referencias.map((r) => String(r).trim()).filter(Boolean)
            : [];

        if (listaReferencias.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos una Referencia Operativa." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);

        // REPLACE(columna, '-', '') = @valor vuelve la búsqueda no-sargable (no puede usar
        // índice); en la tabla Documento (grande) eso causa un escaneo completo demasiado
        // lento (probado: >60s y vence el timeout). Combinarlo con OR/subquery en el mismo
        // WHERE es igual de lento incluso contra SalesOrder, porque hace que el optimizador
        // deseche el índice para todo el predicado (probado también). Por eso va en dos
        // pasos separados: 1) resolver la forma exacta (con guiones) contra SalesOrder, que
        // sí tolera el REPLACE por ser una tabla chica; 2) buscar en Documento con IN plano
        // (rápido, sí usa índice) usando esa forma resuelta más lo que el usuario escribió
        // tal cual (por si ya tecleó los guiones correctos).
        const parametrosSinGuion1 = listaReferencias.map((valor, i) => {
            const nombre = `refS${i}`;
            return { nombre, valor: valor.replace(/-/g, '') };
        });

        const requestResolver = pool.request();
        parametrosSinGuion1.forEach(({ nombre, valor }) => requestResolver.input(nombre, sql.VarChar, valor));
        const resueltos = await requestResolver.query(`
            SELECT DISTINCT ReferenciaOperativa FROM dbo.SalesOrder
            WHERE REPLACE(ReferenciaOperativa, '-', '') IN (${parametrosSinGuion1.map((p) => `@${p.nombre}`).join(", ")})
        `);

        const referenciasResueltas = [...new Set([
            ...listaReferencias,
            ...resueltos.recordset.map((r) => r.ReferenciaOperativa)
        ])];

        const request = pool.request();
        const parametrosResueltos = referenciasResueltas.map((valor, i) => {
            const nombre = `refR${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        // Tal cual lo escribió el usuario (sin quitar guiones): así como se busca por
        // Referencia Operativa, se busca la misma caja de texto contra AsignacionFactura —
        // cubre las facturas que en vez de Referencia Operativa tienen una Asignación de
        // Factura (no ligan a SalesOrder ni Documento, así que las dos consultas de arriba
        // nunca las encuentran). Solo se filtra por AsignacionFactura (no por
        // RC.ReferenciaOperativa, que en este caso trae el mismo valor de todos modos):
        // se probó contra la tabla real y ReferenciaOperativa no está indexada ahí (~9s por
        // valor, y con OR contra AsignacionFactura sube a ~24s); AsignacionFactura sí lo está
        // (<1s).
        const parametrosDirecto = listaReferencias.map((valor, i) => {
            const nombre = `refD${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });

        const resultado = await request.query(`
            -- Usa la forma exacta ya resuelta arriba (parametrosResueltos) para comparar
            -- ReferenciaOperativa directo (sargable, usa índice) en vez de volver a envolverla
            -- en REPLACE() aquí: hacerlo de nuevo sería repetir el mismo escaneo completo de
            -- SalesOrder (medido: ~3.3s contra sus 500 mil+ filas) sin necesidad, ya que el
            -- REPLACE solo hacía falta UNA vez, para resolver la forma exacta.
            SELECT 'Fiscal' AS Tipo, SO.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.SalesOrder SO
            LEFT JOIN dbo.RegistroContable RC ON RC.Id = SO.RegistroContableId
            WHERE SO.ReferenciaOperativa IN (${parametrosResueltos.join(", ")})
              AND SO.Status_Value = 3

            SELECT 'Nota de Reembolso' AS Tipo, D.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.Documento D
            LEFT JOIN dbo.RegistroContable RC ON RC.Id = D.RegistroContableFacturaId
            WHERE D.ReferenciaOperativa IN (${parametrosResueltos.join(", ")})
              AND D.ReembolsoStatus_Value = 2

            -- Al anular una factura, el Status_Value/ReembolsoStatus_Value del SalesOrder o
            -- Documento cambia, así que las dos consultas de arriba dejan de encontrarla y
            -- desaparecería de los resultados. Esta consulta aparte la vuelve a traer,
            -- buscando directamente RegistroContable ya anulados (IsSoftDeleted = 1) para
            -- la misma referencia, sin importar el estado actual del SalesOrder/Documento.
            SELECT 'Fiscal' AS Tipo, SO.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.SalesOrder SO
            INNER JOIN dbo.RegistroContable RC ON RC.Id = SO.RegistroContableId
            WHERE SO.ReferenciaOperativa IN (${parametrosResueltos.join(", ")})
              AND RC.IsSoftDeleted = 1

            SELECT 'Nota de Reembolso' AS Tipo, D.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.Documento D
            INNER JOIN dbo.RegistroContable RC ON RC.Id = D.RegistroContableFacturaId
            WHERE D.ReferenciaOperativa IN (${parametrosResueltos.join(", ")})
              AND RC.IsSoftDeleted = 1

            SELECT 'Fiscal (Asignación de Factura)' AS Tipo, RC.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.RegistroContable RC
            WHERE RC.AsignacionFactura IN (${parametrosDirecto.join(", ")})
              AND NOT EXISTS (SELECT 1 FROM dbo.SalesOrder SO2 WHERE SO2.RegistroContableId = RC.Id)
              AND NOT EXISTS (SELECT 1 FROM dbo.Documento D2 WHERE D2.RegistroContableFacturaId = RC.Id)
        `);

        const crudas = [...(resultado.recordsets[0] || []), ...(resultado.recordsets[1] || []), ...(resultado.recordsets[2] || []), ...(resultado.recordsets[3] || []), ...(resultado.recordsets[4] || [])];
        const permitidasAduana = await referenciasPermitidasPorAduana(req, crudas.map((f) => f.ReferenciaOperativa));
        const crudasPermitidas = permitidasAduana === null ? crudas : crudas.filter((f) => permitidasAduana.has(f.ReferenciaOperativa));
        const nombresPorId = await resolverNombresPorPersonaId(crudasPermitidas.filter((f) => f.IsSoftDeleted).map((f) => f.ModifiedBy), pool);
        const facturas = crudasPermitidas.map((f) => ({
            Tipo: f.Tipo,
            ReferenciaOperativa: f.ReferenciaOperativa,
            NumeroFacturaSap: f.NumeroFacturaSap,
            Estado: f.IsSoftDeleted ? "Anulada" : "Habilitada",
            AnuladoPor: f.IsSoftDeleted ? (nombresPorId[String(f.ModifiedBy).toUpperCase()] || null) : null,
            AnuladoFecha: f.IsSoftDeleted ? f.ModifiedDate : null,
        }));

        if (crudas.length > 0 && crudasPermitidas.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const facturasConValidacion = await adjuntarInconsistenciasFactura(pool, facturas, req);
        return res.json(facturasConValidacion);

    } catch (error) {
        console.error("Error en facturasPorReferencia:", error);
        return res.status(500).json({ Message: "Error al buscar facturas", Error: error.message });
    }
});

// Igual que facturasPorReferencia pero filtrando directamente por NumeroFacturaSap: para
// cuando solo se conoce el número de factura. Como ya se tiene el número exacto, no se
// exige que el SalesOrder/Documento esté en un estado en particular (a diferencia de
// facturasPorReferencia) — así una factura ya anulada también aparece, con su Estado real,
// en vez de no encontrarse.
app.post('/facturasPorNumero', requirePermission('cfo', 'anulacionFacturas'), async (req, res) => {
    try {
        const { facturas } = req.body;
        const listaFacturas = Array.isArray(facturas)
            ? facturas.map((f) => String(f).trim()).filter(Boolean)
            : [];

        if (listaFacturas.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos un número de factura." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const parametros = listaFacturas.map((valor, i) => {
            const nombre = `fac${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });

        const resultado = await request.query(`
            SELECT 'Fiscal' AS Tipo, SO.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.SalesOrder SO
            INNER JOIN dbo.RegistroContable RC ON RC.Id = SO.RegistroContableId
            WHERE RC.NumeroFacturaSap IN (${parametros.join(", ")})

            SELECT 'Nota de Reembolso' AS Tipo, D.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.Documento D
            INNER JOIN dbo.RegistroContable RC ON RC.Id = D.RegistroContableFacturaId
            WHERE RC.NumeroFacturaSap IN (${parametros.join(", ")})

            -- Facturas que en vez de Referencia Operativa tienen una Asignación de Factura
            -- (confirmado con un caso real: RC.ReferenciaOperativa = RC.AsignacionFactura, sin
            -- fila ligada en SalesOrder ni Documento) — sin esto, esas facturas nunca aparecían
            -- en la búsqueda aunque sí existan y Azure sí las pueda anular.
            SELECT 'Fiscal (Asignación de Factura)' AS Tipo, RC.ReferenciaOperativa, RC.NumeroFacturaSap, RC.IsSoftDeleted, RC.ModifiedBy, RC.ModifiedDate
            FROM dbo.RegistroContable RC
            WHERE RC.NumeroFacturaSap IN (${parametros.join(", ")})
              AND NOT EXISTS (SELECT 1 FROM dbo.SalesOrder SO2 WHERE SO2.RegistroContableId = RC.Id)
              AND NOT EXISTS (SELECT 1 FROM dbo.Documento D2 WHERE D2.RegistroContableFacturaId = RC.Id)
        `);

        const crudas = [...(resultado.recordsets[0] || []), ...(resultado.recordsets[1] || []), ...(resultado.recordsets[2] || [])];
        const permitidasAduana = await referenciasPermitidasPorAduana(req, crudas.map((f) => f.ReferenciaOperativa));
        const crudasPermitidas = permitidasAduana === null ? crudas : crudas.filter((f) => permitidasAduana.has(f.ReferenciaOperativa));
        const nombresPorId = await resolverNombresPorPersonaId(crudasPermitidas.filter((f) => f.IsSoftDeleted).map((f) => f.ModifiedBy), pool);
        const resultados = crudasPermitidas.map((f) => ({
            Tipo: f.Tipo,
            ReferenciaOperativa: f.ReferenciaOperativa,
            NumeroFacturaSap: f.NumeroFacturaSap,
            Estado: f.IsSoftDeleted ? "Anulada" : "Habilitada",
            AnuladoPor: f.IsSoftDeleted ? (nombresPorId[String(f.ModifiedBy).toUpperCase()] || null) : null,
            AnuladoFecha: f.IsSoftDeleted ? f.ModifiedDate : null,
        }));

        if (crudas.length > 0 && crudasPermitidas.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const resultadosConValidacion = await adjuntarInconsistenciasFactura(pool, resultados, req);
        return res.json(resultadosConValidacion);

    } catch (error) {
        console.error("Error en facturasPorNumero:", error);
        return res.status(500).json({ Message: "Error al buscar facturas", Error: error.message });
    }
});

// En vez de correo (Office 365 bloqueó SMTP AUTH con contraseña normal para estas cuentas),
// la alerta se crea como notificación dentro de la app para estos dos usuarios -- requiere
// que ambos correos existan como `correo` de algún usuario en auth.db; si no, se loguea un
// aviso y esa alerta en particular no se crea para ese destinatario (no rompe el flujo).
const ALERTA_ANULACION_DESTINATARIOS = ["mggarcia@grupovesta.net", "kgvalladares@grupovesta.net"];

function construirMensajeInconsistencia(p, detalleTexto, remitente) {
    const partes = [
        `RegistroContable: ${describirEstado(p.registroContable)}.`,
        `dbo.Factura: ${describirEstado(p.facturaTabla)}.`,
    ];
    if (remitente?.nombre) partes.push(`Autorizado por: ${remitente.nombre}${remitente.correo ? ` (${remitente.correo})` : ""}.`);
    if (detalleTexto) partes.push(detalleTexto);
    return partes.join(" ");
}

// Crea una alerta por cada factura con problema, para cada destinatario. Se deduplica por
// factura dentro de authDb.crearAlerta (no crea otra si ya hay una sin leer para esa misma
// factura+usuario), así que no importa si la misma factura se detecta varias veces en
// distintas búsquedas o anulaciones -- solo se "re-alerta" si la anterior ya se marcó como
// leída. Devuelve factura -> true/false (si se creó una alerta nueva en esta llamada).
function procesarAlertaInconsistencias(validacion, detalleTexto, remitente) {
    const problemas = validacion.filter((v) => !v.ok);
    const resultado = {};

    for (const p of problemas) {
        const mensaje = construirMensajeInconsistencia(p, detalleTexto, remitente);
        let creadaParaAlguno = false;
        for (const correo of ALERTA_ANULACION_DESTINATARIOS) {
            const usuarioId = resolverUsuarioIdPorCorreo(correo);
            if (!usuarioId) {
                console.warn(`No se pudo crear alerta de anulación incompleta: no existe un usuario en BAC-EX con correo ${correo}`);
                continue;
            }
            const creada = crearAlerta({
                usuarioId,
                tipo: "anulacion_incompleta",
                titulo: `Factura ${p.factura}: anulación incompleta`,
                mensaje,
                referencia: p.factura,
            });
            if (creada) creadaParaAlguno = true;
        }
        resultado[p.factura] = creadaParaAlguno;
    }

    return resultado;
}

// Para cada factura ya marcada "Anulada" en los resultados de búsqueda (facturasPorReferencia
// / facturasPorNumero), revisa si también quedó anulada en dbo.Factura y, si no, crea la
// alerta correspondiente -- así el usuario ve la inconsistencia apenas busca, sin tener que
// darle a un botón aparte. Las facturas "Habilitada" no se tocan: no tiene sentido validar
// dbo.Factura para algo que ni siquiera se ha anulado.
async function adjuntarInconsistenciasFactura(pool, filas, req) {
    const numeros = [...new Set(filas.filter((f) => f.Estado === "Anulada" && f.NumeroFacturaSap).map((f) => String(f.NumeroFacturaSap)))];
    if (numeros.length === 0) return filas;

    try {
        const validacion = await verificarAnulacionCompleta(pool, numeros);
        const alertaPorFactura = procesarAlertaInconsistencias(
            validacion,
            `Detectado al consultar el módulo de Anulación de Facturas (${req.user?.nombreCompleto || "—"}).`
        );
        const validacionPorFactura = {};
        for (const v of validacion) validacionPorFactura[v.factura] = v;

        return filas.map((f) => {
            const v = f.NumeroFacturaSap ? validacionPorFactura[String(f.NumeroFacturaSap)] : null;
            if (!v) return f;
            return {
                ...f,
                InconsistenciaFactura: !v.ok,
                AlertaEnviada: !!alertaPorFactura[v.factura],
            };
        });
    } catch (error) {
        console.error("Error verificando inconsistencias RegistroContable/Factura:", error);
        return filas;
    }
}

// Tras anular, RegistroContable.HabilitarParaRefacturacion solo marca IsSoftDeleted=1 en
// CfoNetCore.dbo.RegistroContable -- no toca CfoNetCore.dbo.Factura (tabla independiente,
// sin relación/trigger conocido entre ambas). Esta verificación confirma que las dos
// terminaron en IsSoftDeleted=1 para cada factura anulada; si alguna no, se reporta para
// poder avisar por correo en vez de asumir que la anulación quedó completa en todos lados.
async function verificarAnulacionCompleta(pool, facturas) {
    const requestRc = pool.request();
    const requestFac = pool.request();
    const parametros = facturas.map((_, i) => {
        requestRc.input(`rc${i}`, sql.VarChar, facturas[i]);
        requestFac.input(`fac${i}`, sql.VarChar, facturas[i]);
        return `@rc${i}`;
    });
    const parametrosFac = facturas.map((_, i) => `@fac${i}`);

    const [resRc, resFac] = await Promise.all([
        requestRc.query(`
            SELECT NumeroFacturaSap, IsSoftDeleted
            FROM dbo.RegistroContable
            WHERE NumeroFacturaSap IN (${parametros.join(", ")})
        `),
        requestFac.query(`
            SELECT FacturaInterna, IsSoftDeleted
            FROM dbo.Factura
            WHERE FacturaInterna IN (${parametrosFac.join(", ")})
        `),
    ]);

    const porRc = {};
    for (const fila of resRc.recordset) porRc[String(fila.NumeroFacturaSap)] = !!fila.IsSoftDeleted;
    const porFac = {};
    for (const fila of resFac.recordset) porFac[String(fila.FacturaInterna)] = !!fila.IsSoftDeleted;

    return facturas.map((factura) => {
        const registroContable = factura in porRc ? { encontrada: true, anulada: porRc[factura] } : { encontrada: false, anulada: false };
        const facturaTabla = factura in porFac ? { encontrada: true, anulada: porFac[factura] } : { encontrada: false, anulada: false };
        return {
            factura,
            registroContable,
            facturaTabla,
            ok: registroContable.encontrada && registroContable.anulada && facturaTabla.encontrada && facturaTabla.anulada,
        };
    });
}

function describirEstado(estado) {
    if (!estado.encontrada) return "no se encontró";
    return estado.anulada ? "anulada" : "NO anulada";
}

app.post('/anularFacturas', requirePermission('cfo', 'anulacionFacturas'), async (req, res) => {
    try {
        const { Facturas, Observacion, UsuarioId, Correo } = req.body;

        const facturas = Array.isArray(Facturas) ? Facturas.map((f) => String(f).trim()).filter(Boolean) : [];
        if (facturas.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos una factura." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar la observación (motivo de la anulación)." });
        }
        if (!UsuarioId) {
            return res.status(400).json({ Message: "El usuario que autoriza es requerido." });
        }
        if (!Correo) {
            return res.status(400).json({ Message: "Tu usuario autorizador no tiene un correo configurado. Pide a un administrador que lo agregue en Administración → Autorizadores." });
        }

        // Si el usuario está restringido por Aduana, revalida que cada factura pertenezca a una
        // Aduana permitida ANTES de pedirle a Azure que la anule -- a diferencia de
        // facturasPorReferencia/facturasPorNumero, este endpoint llama a Azure directo sin
        // consultar antes la BD, así que sin esto un usuario restringido podría anular facturas
        // fuera de su Aduana con solo escribir el número a mano.
        if (req.user?.oficinasPermitidas && req.user.oficinasPermitidas.length > 0 && !req.user?.isAdmin) {
            const poolValidacionOficina = await conexion(BasesDeDatos.CfoNetCore);
            const requestValidacionOficina = poolValidacionOficina.request();
            const parametrosFacturasOficina = facturas.map((valor, i) => {
                const nombre = `facOf${i}`;
                requestValidacionOficina.input(nombre, sql.VarChar, valor);
                return `@${nombre}`;
            });
            const referenciasPorFactura = await requestValidacionOficina.query(`
                SELECT RC.NumeroFacturaSap, COALESCE(SO.ReferenciaOperativa, D.ReferenciaOperativa, RC.ReferenciaOperativa) AS ReferenciaOperativa
                FROM dbo.RegistroContable RC
                LEFT JOIN dbo.SalesOrder SO ON SO.RegistroContableId = RC.Id
                LEFT JOIN dbo.Documento D ON D.RegistroContableFacturaId = RC.Id
                WHERE RC.NumeroFacturaSap IN (${parametrosFacturasOficina.join(", ")})
            `);
            const permitidasAduana = await referenciasPermitidasPorAduana(req, referenciasPorFactura.recordset.map((r) => r.ReferenciaOperativa));
            const facturasPermitidas = new Set(
                referenciasPorFactura.recordset
                    .filter((r) => permitidasAduana === null || permitidasAduana.has(r.ReferenciaOperativa))
                    .map((r) => r.NumeroFacturaSap)
            );
            const facturasFueraDeAlcance = facturas.filter((f) => !facturasPermitidas.has(f));
            if (facturasFueraDeAlcance.length > 0) {
                return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
            }
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/RegistroContable/HabilitarParaRefacturacion", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                UsuarioId,
                Facturas: facturas,
                Observacion: Observacion.trim(),
                correos: [Correo],
                EnviarCorreo: true
            })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`RegistroContable/HabilitarParaRefacturacion → HTTP ${resp.status} para ${JSON.stringify(facturas)}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`RegistroContable/HabilitarParaRefacturacion → ${JSON.stringify(facturas)}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "anulacionFacturas",
            moduloLabel: "Anulación de Facturas",
            accion: `Anuló ${facturas.length} factura(s)`,
            referencia: facturas.join(", "),
            motivo: Observacion,
            antes: { Estado: "Facturada" },
            despues: { Estado: "Anulada (habilitada para refacturación)" }
        });

        let validacion = [];
        let alertaEnviada = false;
        try {
            const poolVerificacion = await conexion(BasesDeDatos.CfoNetCore);
            validacion = await verificarAnulacionCompleta(poolVerificacion, facturas);
            const alertaPorFactura = procesarAlertaInconsistencias(
                validacion,
                `Motivo de la anulación: ${Observacion.trim()}`,
                { nombre: req.user.nombreCompleto, correo: Correo }
            );
            alertaEnviada = Object.values(alertaPorFactura).some(Boolean);
        } catch (errorValidacion) {
            console.error("Error validando anulación en RegistroContable/Factura:", errorValidacion);
        }

        return res.status(200).json({ Message: "Factura(s) anulada(s) con éxito", Data: data, Validacion: validacion, AlertaEnviada: alertaEnviada });

    } catch (error) {
        console.error("Error en anularFacturas:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Resuelve, a partir de la Referencia Operativa, los dos IDs que "AddLineaMaterialNewApp"
// necesita y que NO dependen de la Aduana: Componente.SegmentoId (Segmentos[0].Id) y el
// MaterialVariableSegmentoId del material "Cuadrilla" dentro de ese Componente (se probó con
// 2 referencias/negociaciones distintas y ambos valores salieron iguales en las dos, por lo
// que parecen fijos/globales — pero se resuelven en vivo por si alguna negociación no tiene
// Cuadrilla configurada, en vez de asumirlos como constante).
app.post('/cuadrillaPorReferencia', requirePermission('cfo', 'cuadrilla'), async (req, res) => {
    try {
        const { referencia } = req.body;
        if (!referencia) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!(await referenciaPermitidaPorAduana(req, referencia))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT TOP 1
                    C.Id AS ComponenteId,
                    C.SegmentoId,
                    C.Descripcion AS ComponenteDescripcion
                FROM [dbo].[SalesOrderDetalle] SD
                LEFT JOIN [dbo].[SalesOrder] SO ON SO.id = SD.salesOrderId
                LEFT JOIN [dbo].[Componente] C ON C.ID = SD.ComponenteID
                WHERE SO.ReferenciaOperativa = @referencia
                  AND SO.IsSoftDeleted = 0
            `);

        const fila = resultado.recordset[0];
        if (!fila || !fila.ComponenteId) {
            return res.status(404).json({ Message: "No se encontró un Componente para esa Referencia Operativa." });
        }

        // "Cuadrilla" del lado del Componente (da el Valor a cobrar) y del ComponenteSELF
        // (da el Costo interno) — mismo MaterialVariableSegmentoId en ambos casos, solo
        // cambia el MaterialVariableValorId (y por lo tanto sus escalas).
        const cuadrilla = await pool.request()
            .input('cid', sql.UniqueIdentifier, fila.ComponenteId)
            .query(`
                SELECT MVV.Id AS MaterialVariableValorId, MS.ID AS MaterialVariableSegmentoId, MS.Currency_Value
                FROM Componente C
                LEFT JOIN MaterialVariableValor MVV ON MVV.ComponenteId = C.Id
                LEFT JOIN MaterialVariableSegmento MS ON MS.ID = MVV.MaterialVariableSegmentoId
                LEFT JOIN MaterialVariable MF ON MF.ID = MS.MaterialVariableId
                WHERE C.Id = @cid AND MVV.IsSoftDeleted = 0 AND MF.Descripcion = 'Cuadrilla'
            `);
        const filaCuadrilla = cuadrilla.recordset[0];
        if (!filaCuadrilla) {
            return res.status(404).json({ Message: "Esa Referencia Operativa no tiene 'Cuadrilla' configurada en su negociación." });
        }

        const cuadrillaSelf = await pool.request()
            .input('cid', sql.UniqueIdentifier, fila.ComponenteId)
            .query(`
                SELECT MVV.Id AS MaterialVariableValorId
                FROM Componente C
                LEFT JOIN MaterialVariableValor MVV ON MVV.ComponenteId = C.Id
                LEFT JOIN MaterialVariableSegmento MS ON MS.ID = MVV.MaterialVariableSegmentoId
                LEFT JOIN MaterialVariable MF ON MF.ID = MS.MaterialVariableId
                WHERE C.ComponenteId = @cid AND MVV.IsSoftDeleted = 0 AND MF.Descripcion = 'Cuadrilla'
            `);
        const filaCuadrillaSelf = cuadrillaSelf.recordset[0];

        // Escalas: cada Orden (1=Muestreo, 2=Parcial, 3=Completa) trae su propio Valor.
        // El Costo sale de la escala equivalente (mismo Orden) del lado ComponenteSELF.
        const idsEscala = [filaCuadrilla.MaterialVariableValorId, filaCuadrillaSelf?.MaterialVariableValorId].filter(Boolean);
        const requestEscalas = pool.request();
        const paramsEscala = idsEscala.map((id, i) => {
            const nombre = `esc${i}`;
            requestEscalas.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const escalasResultado = await requestEscalas.query(`
            SELECT MaterialVariableValorId, Orden, Valor
            FROM [dbo].[MaterialVariableValorEscala]
            WHERE MaterialVariableValorId IN (${paramsEscala.join(", ")}) AND IsSoftDeleted = 0
        `);

        const NOMBRES_ORDEN = { 1: "Muestreo", 2: "Parcial", 3: "Completa" };
        const escalasComponente = escalasResultado.recordset.filter((e) => e.MaterialVariableValorId === filaCuadrilla.MaterialVariableValorId);
        const escalasSelf = escalasResultado.recordset.filter((e) => e.MaterialVariableValorId === filaCuadrillaSelf?.MaterialVariableValorId);
        const escalas = escalasComponente.map((e) => ({
            Orden: e.Orden,
            Nombre: NOMBRES_ORDEN[e.Orden] || `Escala ${e.Orden}`,
            Valor: e.Valor,
            Costo: escalasSelf.find((s) => s.Orden === e.Orden)?.Valor ?? null
        })).sort((a, b) => a.Orden - b.Orden);

        // Mismos códigos de moneda usados en el resto del sistema (ej. las respuestas de
        // Azure ya traen Moneda: { Value: 340, DisplayName: 'HNL' }).
        const MONEDAS = { 340: "HNL", 840: "USD" };
        const monedaValue = filaCuadrilla.Currency_Value;

        return res.json({
            ComponenteId: fila.ComponenteId,
            ComponenteDescripcion: fila.ComponenteDescripcion,
            SegmentoId: fila.SegmentoId,
            MaterialVariableSegmentoId: filaCuadrilla.MaterialVariableSegmentoId,
            MonedaValue: monedaValue,
            Moneda: MONEDAS[monedaValue] || (monedaValue != null ? String(monedaValue) : "—"),
            Escalas: escalas
        });

    } catch (error) {
        console.error("Error en cuadrillaPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener datos de Cuadrilla", Error: error.message });
    }
});

// CreatedBy y ProveedorId por Aduana para el módulo Cuadrilla — dato fijo proporcionado
// directamente (no hay tabla en BD que los relacione de forma confiable, ver AduanaDescripcion
// que trae texto inconsistente). El usuario elige la Aduana manualmente para evitar mandar el
// ProveedorId/CreatedBy equivocado si el texto de la Referencia no calza limpio con ninguna.
const ADUANAS_CUADRILLA = {
    elPoy: { label: "El Poy", createdBy: "93DDFC85-4BC6-4B77-874B-15D8383F50C8", proveedorId: "48367417-0D98-40D5-82B6-22E0EBE314B9" },
    corinto: { label: "Corinto", createdBy: "1E3C0993-CAEB-46A4-BFB7-1D9CDD0A2F59", proveedorId: "66304F92-C28A-46FB-9E6F-219104CDFB07" },
    lasManos: { label: "Las Manos", createdBy: "74BEDB3B-9561-4983-A4F4-13E0C26AF28D", proveedorId: "80C8DBBC-6767-46AA-9EB0-14D398EA0B69" },
    laMesa: { label: "La Mesa", createdBy: "AEE24082-F052-4851-AD73-0F62B3102E0C", proveedorId: "94ABFBAB-40D1-4C63-9DD0-26DC994CC574" },
    elFlorido: { label: "El Florido", createdBy: "7656E091-4C67-4155-B192-15C8138215F0", proveedorId: "A7DE0768-3AEC-4B97-A8F8-14D56F506575" },
    guasaule: { label: "Guasaule", createdBy: "F5D934A6-55BD-47E7-9041-13E0C29C2137", proveedorId: "D2887BF9-4FCD-49F7-991F-170CFCE2B884" },
    amatillo: { label: "Amatillo", createdBy: "B2EA3ED7-2130-4D88-92CA-13E0C1DC292E", proveedorId: "E7EE603E-BC46-4017-8A3D-16CC73903C7A" },
};

app.get('/aduanasCuadrilla', requirePermission('cfo', 'cuadrilla'), (req, res) => {
    res.json(Object.entries(ADUANAS_CUADRILLA).map(([key, a]) => ({ key, label: a.label })));
});

// Mismos códigos de Moneda usados en el resto del sistema, con etiqueta completa para
// mostrar en pantalla (a diferencia del MONEDAS corto de /cuadrillaPorReferencia).
const MONEDAS_CUADRILLA_DISPLAY = { 340: "Lempiras (HNL)", 840: "Dólares (USD)" };
function monedaCuadrillaLabel(value) {
    return MONEDAS_CUADRILLA_DISPLAY[value] || (value != null ? String(value) : "—");
}

// Documento(s) Provisional(es) de Cuadrilla ya creados para una Referencia Operativa.
// "1006" es el Código ERP (CodigoErpReembolso) del material "Cuadrilla" — confirmado contra
// datos reales (Honduras y Corporación Dinant usan el mismo código para este material) — se
// usa para no mezclar el Documento Provisional de Cuadrilla con otros Documentos no
// relacionados que pueda tener la misma referencia.
app.post('/documentosProvisionalesCuadrilla', requirePermission('cfo', 'cuadrilla'), async (req, res) => {
    try {
        const { referencia } = req.body;
        if (!referencia) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!(await referenciaPermitidaPorAduana(req, referencia))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .query(`
                SELECT
                    d.Id,
                    pr.Nombre AS Proveedor,
                    c.Nombre AS Cliente,
                    d.Discriminator AS Tipo_Documento,
                    d.ReferenciaOperativa AS Referencia_Operativa,
                    d.TotalMonto AS Monto_Documento,
                    dd.PrecioVenta,
                    d.Moneda_Value,
                    MP.Descripcion AS MaterialProveedor,
                    MT.CodigoErpReembolso,
                    d.CreatedDate
                FROM Documento d
                LEFT JOIN Cliente c ON d.ClienteId = c.Id
                LEFT JOIN Proveedor pr ON d.ProveedorId = pr.Id
                LEFT JOIN dbo.DocumentoDetalle dd ON dd.DocumentoId = d.Id
                LEFT JOIN dbo.MaterialProveedor MP ON MP.Id = dd.MaterialProveedorId
                LEFT JOIN MaterialTenant MT ON MP.MaterialTenantId = MT.Id
                WHERE d.ReferenciaOperativa = @referencia
                  AND d.IsSoftDeleted = 0
                  AND MT.CodigoErpReembolso = '1006'
                ORDER BY d.CreatedDate DESC
            `);

        return res.json(resultado.recordset.map((f) => ({ ...f, MonedaLabel: monedaCuadrillaLabel(f.Moneda_Value) })));

    } catch (error) {
        console.error("Error en documentosProvisionalesCuadrilla:", error);
        return res.status(500).json({ Message: "Error al obtener Documentos Provisionales de Cuadrilla", Error: error.message });
    }
});

// Línea(s) de Material de Cuadrilla ya creadas para una Referencia Operativa. Se filtra por el
// mismo MaterialVariableSegmentoId que ya resuelve /cuadrillaPorReferencia (el material
// "Cuadrilla" de esa negociación) para no mezclarlo con otras Líneas de Material no
// relacionadas que pueda tener el mismo SalesOrder.
app.post('/lineasMaterialCuadrilla', requirePermission('cfo', 'cuadrilla'), async (req, res) => {
    try {
        const { referencia, materialVariableSegmentoId } = req.body;
        if (!referencia) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!materialVariableSegmentoId) {
            return res.status(400).json({ Message: "Falta el MaterialVariableSegmentoId (vuelva a buscar la Referencia Operativa)." });
        }
        if (!(await referenciaPermitidaPorAduana(req, referencia))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('referencia', sql.VarChar, referencia)
            .input('segmentoId', sql.UniqueIdentifier, materialVariableSegmentoId)
            .query(`
                SELECT
                    S.ReferenciaOperativa,
                    LV.Id AS LineaMaterialId,
                    LV.Descripcion AS MaterialDescripcion,
                    LV.MaterialErp,
                    LV.Valor,
                    LV.Costo,
                    LV.Currency_Value,
                    LV.CreatedDate
                FROM [dbo].[SalesOrder] S
                LEFT JOIN SalesOrderDetalle SD ON SD.SalesOrderId = S.Id
                LEFT JOIN LineaMaterialVariable LV ON LV.SalesOrderDetalleId = SD.Id
                LEFT JOIN MaterialVariableValor MVV ON MVV.Id = LV.MaterialVariableValorId
                WHERE S.ReferenciaOperativa = @referencia
                  AND S.IsSoftDeleted = 0
                  AND LV.IsSoftDeleted = 0
                  AND MVV.MaterialVariableSegmentoId = @segmentoId
                ORDER BY LV.CreatedDate DESC
            `);

        return res.json(resultado.recordset.map((f) => ({ ...f, MonedaLabel: monedaCuadrillaLabel(f.Currency_Value) })));

    } catch (error) {
        console.error("Error en lineasMaterialCuadrilla:", error);
        return res.status(500).json({ Message: "Error al obtener Líneas de Material de Cuadrilla", Error: error.message });
    }
});

app.post('/crearCuadrilla', requirePermission('cfo', 'cuadrilla'), async (req, res) => {
    try {
        const { ReferenciaOperativa, AduanaKey, SegmentoId, MaterialVariableSegmentoId, Parametro } = req.body;

        if (!ReferenciaOperativa) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        const aduana = ADUANAS_CUADRILLA[AduanaKey];
        if (!aduana) {
            return res.status(400).json({ Message: "Debe seleccionar una Aduana válida." });
        }
        if (!SegmentoId || !MaterialVariableSegmentoId) {
            return res.status(400).json({ Message: "Faltan datos de Cuadrilla resueltos para esta referencia. Vuelva a buscarla." });
        }
        if (![1, 2, 3].includes(Number(Parametro))) {
            return res.status(400).json({ Message: "Debe seleccionar el tipo de escala (Muestreo, Parcial o Completa)." });
        }

        // Este endpoint llama a Azure directo (no consulta antes la BD), así que revalida la
        // Aduana de la Referencia Operativa aquí mismo si el usuario está restringido.
        if (!(await referenciaPermitidaPorAduana(req, ReferenciaOperativa))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/AddLineaMaterialNewApp", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                ReferenciaOperativa,
                Tipo: "1",
                CreatedBy: aduana.createdBy,
                Segmentos: [{
                    Id: SegmentoId,
                    MaterialVariableSegmentos: [{ Id: MaterialVariableSegmentoId, Parametro: Number(Parametro) }],
                    ProveedorId: aduana.proveedorId,
                    TenantId: "30d1014c-d443-42ee-8015-005fb0d9fa00"
                }]
            })
        });

        if (!resp.ok) {
            // Este endpoint de Azure (a diferencia de casi todos los demás) a veces responde con
            // HTTP 400 -- en vez de 200 -- para un rechazo por regla de negocio (ej. "SalesOrder
            // ya esta facturada"). Antes se mostraba siempre como "Error al comunicarse con el
            // servicio externo", ocultando el motivo real. Si el cuerpo trae la forma esperada de
            // Azure (IsValid:false + Exception.Message), se muestra ese mensaje igual que cuando
            // Azure responde 200 con IsValid:false más abajo.
            const errText = await resp.text();
            let errData = null;
            try { errData = JSON.parse(errText); } catch { /* no era JSON */ }
            if (errData && errData.IsValid === false) {
                console.warn(`SalesOrder/AddLineaMaterialNewApp → HTTP ${resp.status} (regla de negocio) para ${ReferenciaOperativa}:`, errText);
                return res.status(400).json({ Message: errData.Exception?.Message || mensajeDeAzure(errData) || "Azure rechazó la solicitud." });
            }
            console.error(`SalesOrder/AddLineaMaterialNewApp → HTTP ${resp.status} para ${ReferenciaOperativa}:`, errText);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errText });
        }

        const data = await resp.json().catch(() => null);
        console.log(`SalesOrder/AddLineaMaterialNewApp → ${ReferenciaOperativa}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: data.Exception?.Message || mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "cuadrilla",
            moduloLabel: "Cuadrilla",
            accion: `Creó Cuadrilla (${{ 1: "Muestreo", 2: "Parcial", 3: "Completa" }[Number(Parametro)]}, Aduana ${aduana.label})`,
            referencia: ReferenciaOperativa,
            despues: { Escala: { 1: "Muestreo", 2: "Parcial", 3: "Completa" }[Number(Parametro)], Aduana: aduana.label }
        });

        return res.status(200).json({ Message: "Documento Provisional + Línea Material creado con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearCuadrilla:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Discriminator real en Persona según el tipo que se está creando/buscando.
const DISCRIMINATOR_POR_TIPO = {
    proveedor: "PersonaJuridicaProveedor",
    cliente: "PersonaJuridicaCliente",
};

// Catálogo fijo de Países para Crear Proveedor/Cliente. TipoIdFiscalId no corresponde 1:1 con
// el país (así lo confirmó el negocio): Honduras usa un Id, y El Salvador/Guatemala/Nicaragua/
// Costa Rica comparten otro — son valores fijos del sistema externo, no un error de transcripción.
const PAISES_PROVEEDOR_CLIENTE = {
    honduras: { id: "65507ECF-249E-454B-A95A-0061BA0FA2BA", descripcion: "HONDURAS", tipoIdFiscalId: "30D1014C-D443-42EE-8015-005FB0D9FA00", sociedad: "9095" },
    elSalvador: { id: "174E784C-CEDA-4758-A7F5-0063C3454B73", descripcion: "EL SALVADOR", tipoIdFiscalId: "174E784C-CEDA-4758-A7F5-0063C3454B73", sociedad: "SV01" },
    guatemala: { id: "30D1014C-D443-42EE-8015-005FB0D9FA00", descripcion: "GUATEMALA", tipoIdFiscalId: "174E784C-CEDA-4758-A7F5-0063C3454B73", sociedad: "GT01" },
    nicaragua: { id: "C7194841-BB94-4903-ADD7-0065CC7AF42C", descripcion: "NICARAGUA", tipoIdFiscalId: "174E784C-CEDA-4758-A7F5-0063C3454B73", sociedad: "NI01" },
    costaRica: { id: "27E0710C-A5BC-4C77-AFC7-137AF86DE6AA", descripcion: "COSTA RICA", tipoIdFiscalId: "174E784C-CEDA-4758-A7F5-0063C3454B73", sociedad: "CR01" },
};

// Campos fijos que exige CodigoErpProveedorServiceApi/Create y no varían nunca entre códigos.
const CODIGO_ERP_DEFAULTS = {
    SistemaId: "30D1014C-D443-42EE-8015-005FB0D9FA00",
    SistemaDescripcion: "SAP",
    TipoPersonaDestino: "4",
};

// Campos fijos para CodigoErpClienteServiceApi/Create. A diferencia de Proveedor, aquí "Pais"
// va como el Id (GUID) del País y no como su descripción (confirmado con el JSON de ejemplo:
// Pais coincide con PAISES_PROVEEDOR_CLIENTE.guatemala.id, no con "GUATEMALA").
const CODIGO_ERP_CLIENTE_DEFAULTS = {
    SistemaId: "30D1014C-D443-42EE-8015-005FB0D9FA00",
    SistemaDescripcion: "SAP",
    GestionDocumento: true,
    TipoPersonaDestino: "3",
};

// Únicos dos Tipos de Sitio habilitados para crear un Sitio de Cliente (confirmado por el
// negocio; si se agrega un tercero más adelante, avisan para actualizar este catálogo).
const TIPOS_SITIO_CLIENTE = {
    sitioFel: { id: "24482BCB-665F-47F1-93DF-2442D490D809", descripcion: "Sitio Cliente FEL" },
    casaMatriz: { id: "45A91678-6B1B-465A-811B-24350D2F6028", descripcion: "Dirección de Casa Matriz" },
};

// El Tipo de Sitio de un Sitio de Cliente no lo elige el usuario: depende del País del Sitio
// (confirmado por el negocio). Nicaragua y Costa Rica todavía no tienen regla definida — si se
// intenta crear un Sitio en esos Países, se bloquea hasta que confirmen cuál aplica.
const TIPO_SITIO_POR_PAIS = {
    honduras: TIPOS_SITIO_CLIENTE.casaMatriz,
    elSalvador: TIPOS_SITIO_CLIENTE.casaMatriz,
    guatemala: TIPOS_SITIO_CLIENTE.sitioFel,
};

// Resto de campos fijos que exige PersonaProveedorServiceApi/Create pero que no varían nunca
// entre proveedores (no se le piden al usuario).
const PROVEEDOR_DEFAULTS = {
    TipoIdFiscalDescripcion: "NIT",
    GrupoPersonaId: "51B0C7C0-3928-4BD6-BCF4-0F7AD764AD0F",
    GrupoPersonaNombre: "Grupo Varios",
    Url: "",
    LimiteDeCredito: 0,
    TiempoDeCredito: 0,
    SegmentoId: "F47793A7-BCEC-4DFC-91AA-0F7AD952C6C1",
    SegmentoNombre: "Varios",
};

// Referencia corta autogenerada a partir del Nombre: la primera letra de cada una de las
// primeras 3 palabras (ej. "ALMACEN FISCAL SANDAL S.A" → "AFS"); si el nombre es una sola
// palabra, se toman sus primeras 3 letras.
function generarReferencia(nombre) {
    const palabras = String(nombre || "").trim().split(/\s+/).filter(Boolean);
    if (palabras.length === 0) return "";
    if (palabras.length === 1) return palabras[0].slice(0, 3).toUpperCase();
    return palabras.slice(0, 3).map((p) => p[0]).join("").toUpperCase();
}

// Campos fijos que exige PersonaClienteServiceApi/Create pero que no varían nunca entre
// clientes (no se le piden al usuario). GrupoPersona/Segmento son distintos a los de Proveedor.
const CLIENTE_DEFAULTS = {
    TipoIdFiscalDescripcion: "NIT",
    GrupoPersonaId: "30D1014C-D443-42EE-8015-005FB0D9FA00",
    GrupoPersonaNombre: "Grupo Vesta",
    SegmentoId: "5727BD7B-6A2E-4799-9D3A-12296ACEB804",
    SegmentoNombre: "Logística",
};

// Carácter autogenerado para el Cliente: 2 caracteres alfanuméricos, únicos en toda la tabla
// Persona (el servicio externo rechaza la creación si ya está en uso por cualquier Persona,
// no solo por otro Cliente). Se intenta primero con letras derivadas del Nombre para que el
// código sea reconocible, y si ya están ocupadas se recorre el resto del alfabeto/dígitos.
async function generarCaracterUnico(nombre, poolPersonas) {
    const usados = await poolPersonas.request().query(`
        SELECT DISTINCT Caracter FROM [dbo].[Persona] WHERE Caracter IS NOT NULL AND Caracter <> ''
    `);
    const ocupados = new Set(usados.recordset.map((r) => String(r.Caracter).toUpperCase()));

    const ALFANUMERICO = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const limpio = String(nombre || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

    const candidatos = [];
    if (limpio.length >= 2) candidatos.push(limpio.slice(0, 2));
    if (limpio.length >= 1) {
        for (const c of ALFANUMERICO) candidatos.push(limpio[0] + c);
    }
    for (const a of ALFANUMERICO) {
        for (const b of ALFANUMERICO) {
            candidatos.push(a + b);
        }
    }

    for (const candidato of candidatos) {
        if (!ocupados.has(candidato)) return candidato;
    }
    throw new Error("No fue posible generar un Carácter único: todas las combinaciones están en uso.");
}

app.post('/personaExistente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { tipo, nombre, idFiscal } = req.body;
        const discriminator = DISCRIMINATOR_POR_TIPO[tipo];
        if (!discriminator) {
            return res.status(400).json({ Message: "Tipo inválido: debe ser 'proveedor' o 'cliente'." });
        }
        const nombreTrim = (nombre || "").trim();
        const idFiscalTrim = (idFiscal || "").trim();
        if (!nombreTrim && !idFiscalTrim) {
            return res.status(400).json({ Message: "Ingrese un Nombre o un ID Fiscal para validar." });
        }

        const pool = await conexion(BasesDeDatos.Personas);
        const request = pool.request();
        request.input('discriminator', sql.VarChar, discriminator);
        const condiciones = [];
        if (nombreTrim) {
            request.input('nombre', sql.VarChar, `%${nombreTrim}%`);
            condiciones.push('Nombre LIKE @nombre');
        }
        if (idFiscalTrim) {
            request.input('idFiscal', sql.VarChar, idFiscalTrim);
            condiciones.push('IdFiscal = @idFiscal');
        }

        const resultado = await request.query(`
            SELECT TOP 10 Id, Nombre, IdFiscal, Discriminator
            FROM [dbo].[Persona]
            WHERE Discriminator = @discriminator
              AND IsSoftDeleted = 0
              AND (${condiciones.join(" OR ")})
            ORDER BY Nombre
        `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en personaExistente:", error);
        return res.status(500).json({ Message: "Error al validar en Personas", Error: error.message });
    }
});

app.post('/crearProveedor', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Nombre, IdFiscal, PaisKey, PresentoComprobantePagos } = req.body;

        const nombreTrim = (Nombre || "").trim();
        const idFiscalTrim = (IdFiscal || "").trim();
        const pais = PAISES_PROVEEDOR_CLIENTE[PaisKey];

        if (!nombreTrim) {
            return res.status(400).json({ Message: "El Nombre es requerido." });
        }
        if (!idFiscalTrim) {
            return res.status(400).json({ Message: "El ID Fiscal es requerido." });
        }
        if (!pais) {
            return res.status(400).json({ Message: "Debe seleccionar un País válido." });
        }
        if (typeof PresentoComprobantePagos !== "boolean") {
            return res.status(400).json({ Message: "Debe indicar si presentó comprobante de pagos." });
        }

        // Revalida en Personas justo antes de crear (no confiar únicamente en la validación
        // que ya hizo el usuario en pantalla, por si cambió el Nombre/ID Fiscal después).
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const validacion = await poolPersonas.request()
            .input('discriminator', sql.VarChar, DISCRIMINATOR_POR_TIPO.proveedor)
            .input('idFiscal', sql.VarChar, idFiscalTrim)
            .query(`
                SELECT TOP 1 Id FROM [dbo].[Persona]
                WHERE Discriminator = @discriminator AND IsSoftDeleted = 0 AND IdFiscal = @idFiscal
            `);
        if (validacion.recordset.length > 0) {
            return res.status(400).json({ Message: "Ya existe un Proveedor con ese ID Fiscal." });
        }

        const body = {
            Nombre: nombreTrim,
            IdFiscal: idFiscalTrim,
            TipoIdFiscalId: pais.tipoIdFiscalId,
            TipoIdFiscalDescripcion: PROVEEDOR_DEFAULTS.TipoIdFiscalDescripcion,
            GrupoPersonaId: PROVEEDOR_DEFAULTS.GrupoPersonaId,
            GrupoPersonaNombre: PROVEEDOR_DEFAULTS.GrupoPersonaNombre,
            Url: PROVEEDOR_DEFAULTS.Url,
            RazonSocial: nombreTrim,
            PaisId: pais.id,
            PaisDescripcion: pais.descripcion,
            LimiteDeCredito: PROVEEDOR_DEFAULTS.LimiteDeCredito,
            TiempoDeCredito: PROVEEDOR_DEFAULTS.TiempoDeCredito,
            SegmentoId: PROVEEDOR_DEFAULTS.SegmentoId,
            SegmentoNombre: PROVEEDOR_DEFAULTS.SegmentoNombre,
            PresentoComprobantePagos,
            Referencia: generarReferencia(nombreTrim),
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/PersonaProveedorServiceApi/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`PersonaProveedorServiceApi/Create → HTTP ${resp.status} para ${nombreTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`PersonaProveedorServiceApi/Create → ${nombreTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Proveedor "${nombreTrim}" (${pais.descripcion})`,
            referencia: idFiscalTrim,
            despues: { Nombre: nombreTrim, "Id Fiscal": idFiscalTrim, "País": pais.descripcion }
        });

        // La respuesta de Azure no garantiza un campo de Id estable; se vuelve a consultar por
        // IdFiscal (recién validado como único) para obtener el Id real y poder usarlo después
        // en la creación del Código ERP.
        const personaCreada = await poolPersonas.request()
            .input('discriminatorNuevo', sql.VarChar, DISCRIMINATOR_POR_TIPO.proveedor)
            .input('idFiscalNuevo', sql.VarChar, idFiscalTrim)
            .query(`
                SELECT TOP 1 Id FROM [dbo].[Persona]
                WHERE Discriminator = @discriminatorNuevo AND IsSoftDeleted = 0 AND IdFiscal = @idFiscalNuevo
            `);
        const personaId = personaCreada.recordset[0]?.Id || null;

        return res.status(200).json({ Message: "Proveedor creado con éxito", Data: data, Referencia: body.Referencia, PersonaId: personaId });

    } catch (error) {
        console.error("Error en crearProveedor:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/crearCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Nombre, IdFiscal, PaisKey } = req.body;

        const nombreTrim = (Nombre || "").trim();
        const idFiscalTrim = (IdFiscal || "").trim();
        const pais = PAISES_PROVEEDOR_CLIENTE[PaisKey];

        if (!nombreTrim) {
            return res.status(400).json({ Message: "El Nombre es requerido." });
        }
        if (!idFiscalTrim) {
            return res.status(400).json({ Message: "El ID Fiscal es requerido." });
        }
        if (!pais) {
            return res.status(400).json({ Message: "Debe seleccionar un País válido." });
        }

        // Revalida en Personas justo antes de crear (no confiar únicamente en la validación
        // que ya hizo el usuario en pantalla, por si cambió el Nombre/ID Fiscal después).
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const validacion = await poolPersonas.request()
            .input('discriminator', sql.VarChar, DISCRIMINATOR_POR_TIPO.cliente)
            .input('idFiscal', sql.VarChar, idFiscalTrim)
            .query(`
                SELECT TOP 1 Id FROM [dbo].[Persona]
                WHERE Discriminator = @discriminator AND IsSoftDeleted = 0 AND IdFiscal = @idFiscal
            `);
        if (validacion.recordset.length > 0) {
            return res.status(400).json({ Message: "Ya existe un Cliente con ese ID Fiscal." });
        }

        const caracter = await generarCaracterUnico(nombreTrim, poolPersonas);

        const body = {
            Nombre: nombreTrim,
            IdFiscal: idFiscalTrim,
            TipoIdFiscalId: pais.tipoIdFiscalId,
            TipoIdFiscalDescripcion: CLIENTE_DEFAULTS.TipoIdFiscalDescripcion,
            GrupoPersonaId: CLIENTE_DEFAULTS.GrupoPersonaId,
            GrupoPersonaNombre: CLIENTE_DEFAULTS.GrupoPersonaNombre,
            PaisId: pais.id,
            PaisDescripcion: pais.descripcion,
            SegmentoId: CLIENTE_DEFAULTS.SegmentoId,
            SegmentoNombre: CLIENTE_DEFAULTS.SegmentoNombre,
            Caracter: caracter,
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/PersonaClienteServiceApi/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`PersonaClienteServiceApi/Create → HTTP ${resp.status} para ${nombreTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`PersonaClienteServiceApi/Create → ${nombreTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Cliente "${nombreTrim}" (${pais.descripcion})`,
            referencia: idFiscalTrim,
            despues: { Nombre: nombreTrim, "Id Fiscal": idFiscalTrim, "País": pais.descripcion }
        });

        // La respuesta de Azure no garantiza un campo de Id estable; se vuelve a consultar por
        // IdFiscal (recién validado como único) para obtener el Id real y poder usarlo después.
        const personaCreada = await poolPersonas.request()
            .input('discriminatorNuevo', sql.VarChar, DISCRIMINATOR_POR_TIPO.cliente)
            .input('idFiscalNuevo', sql.VarChar, idFiscalTrim)
            .query(`
                SELECT TOP 1 Id FROM [dbo].[Persona]
                WHERE Discriminator = @discriminatorNuevo AND IsSoftDeleted = 0 AND IdFiscal = @idFiscalNuevo
            `);
        const personaId = personaCreada.recordset[0]?.Id || null;

        return res.status(200).json({ Message: "Cliente creado con éxito", Data: data, Caracter: caracter, PersonaId: personaId });

    } catch (error) {
        console.error("Error en crearCliente:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Códigos ERP activos ya registrados para un proveedor puntual. Un mismo proveedor puede tener
// varios (uno por Sociedad/País en el que opera); lo que no puede repetirse es el mismo Código
// en dos proveedores distintos (ver /crearCodigoErpProveedor).
app.post('/codigosErpProveedor', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaJuridicaProveedorId } = req.body;
        if (!PersonaJuridicaProveedorId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('personaId', sql.UniqueIdentifier, PersonaJuridicaProveedorId)
            .query(`
                SELECT [Id], [Codigo], [Sociedad], [Pais]
                FROM [dbo].[CodigoErp]
                WHERE [PersonaJuridicaProveedorId] = @personaId
                  AND [IsSoftDeleted] = 0
                ORDER BY [Codigo]
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en codigosErpProveedor:", error);
        return res.status(500).json({ Message: "Error al validar Código ERP", Error: error.message });
    }
});

app.post('/crearCodigoErpProveedor', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaJuridicaProveedorId, Codigo } = req.body;

        const codigoTrim = (Codigo || "").trim();

        if (!PersonaJuridicaProveedorId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }
        if (!codigoTrim) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }

        // El País/Sociedad no lo elige el usuario en este paso: se toma del País con el que
        // ya quedó registrado el proveedor en Personas (Persona.PaisId), no de una selección nueva.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const personaInfo = await poolPersonas.request()
            .input('personaId', sql.UniqueIdentifier, PersonaJuridicaProveedorId)
            .query(`SELECT [PaisId] FROM [dbo].[Persona] WHERE [Id] = @personaId`);

        if (personaInfo.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el proveedor." });
        }

        const paisIdPersona = personaInfo.recordset[0].PaisId;
        const pais = Object.values(PAISES_PROVEEDOR_CLIENTE).find(
            (p) => String(p.id).toUpperCase() === String(paisIdPersona).toUpperCase()
        );
        if (!pais) {
            return res.status(400).json({ Message: "No se pudo determinar el País/Sociedad de este proveedor." });
        }

        // El mismo Código no puede pertenecer a dos proveedores distintos (un proveedor sí
        // puede tener varios Códigos ERP distintos, uno por País/Sociedad).
        const validacion = await poolPersonas.request()
            .input('codigo', sql.VarChar, codigoTrim)
            .query(`
                SELECT TOP 1 [Id], [PersonaJuridicaProveedorId]
                FROM [dbo].[CodigoErp]
                WHERE [Codigo] = @codigo AND [IsSoftDeleted] = 0
            `);

        if (validacion.recordset.length > 0) {
            const existente = validacion.recordset[0];
            const mismoProveedor = String(existente.PersonaJuridicaProveedorId).toUpperCase() === String(PersonaJuridicaProveedorId).toUpperCase();
            return res.status(400).json({
                Message: mismoProveedor
                    ? "Este Código ERP ya está registrado para este proveedor."
                    : "Este Código ERP ya pertenece a otro proveedor."
            });
        }

        const body = {
            Codigo: codigoTrim,
            Sociedad: pais.sociedad,
            Pais: pais.descripcion,
            PersonaJuridicaProveedorId,
            SistemaId: CODIGO_ERP_DEFAULTS.SistemaId,
            SistemaDescripcion: CODIGO_ERP_DEFAULTS.SistemaDescripcion,
            TipoPersonaDestino: CODIGO_ERP_DEFAULTS.TipoPersonaDestino,
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CodigoErpProveedorServiceApi/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CodigoErpProveedorServiceApi/Create → HTTP ${resp.status} para ${codigoTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CodigoErpProveedorServiceApi/Create → ${codigoTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Código ERP "${codigoTrim}" (${pais.descripcion})`,
            referencia: codigoTrim,
            despues: { "Código ERP": codigoTrim, "País/Sociedad": pais.descripcion }
        });

        return res.status(200).json({
            Message: "Código ERP creado con éxito",
            Data: data,
            Codigo: codigoTrim,
            Sociedad: pais.sociedad,
            Pais: pais.descripcion
        });

    } catch (error) {
        console.error("Error en crearCodigoErpProveedor:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/modificarCodigoErpProveedor', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, Codigo, ModifiedBy } = req.body;
        const codigoTrim = (Codigo || "").trim();

        if (!Id) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }
        if (!codigoTrim) {
            return res.status(400).json({ Message: "El nuevo Código ERP es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // El mismo Código no puede pertenecer a otro proveedor (excluyendo el propio registro
        // que se está editando, si el usuario no cambió el valor).
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const validacion = await poolPersonas.request()
            .input('codigo', sql.VarChar, codigoTrim)
            .input('id', sql.UniqueIdentifier, Id)
            .query(`
                SELECT TOP 1 [Id]
                FROM [dbo].[CodigoErp]
                WHERE [Codigo] = @codigo AND [IsSoftDeleted] = 0 AND [Id] <> @id
            `);
        if (validacion.recordset.length > 0) {
            return res.status(400).json({ Message: "Este Código ERP ya pertenece a otro proveedor." });
        }

        // Solo para la bitácora: el Código actual antes de modificarlo.
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Codigo] FROM [dbo].[CodigoErp] WHERE [Id] = @id`);
        const codigoAnterior = actual.recordset[0]?.Codigo;

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CodigoErp/ModificarCodigo", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ModifiedBy, Id, Codigo: codigoTrim })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CodigoErp/ModificarCodigo → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CodigoErp/ModificarCodigo → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Modificó el Código ERP a "${codigoTrim}"`,
            referencia: codigoTrim,
            antes: { Codigo: codigoAnterior || "—" },
            despues: { Codigo: codigoTrim }
        });

        return res.status(200).json({ Message: "Código ERP modificado con éxito", Data: data });

    } catch (error) {
        console.error("Error en modificarCodigoErpProveedor:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/eliminarCodigoErpProveedor', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, ModifiedBy } = req.body;

        if (!Id) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Código antes de eliminarlo.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Codigo] FROM [dbo].[CodigoErp] WHERE [Id] = @id`);
        const codigoAnterior = actual.recordset[0]?.Codigo;

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CodigoErp/Delete", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ModifiedBy, Id })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CodigoErp/Delete → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CodigoErp/Delete → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: "Eliminó un Código ERP",
            referencia: codigoAnterior || Id,
            antes: { Codigo: codigoAnterior || "—" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Código ERP eliminado con éxito", Data: data });

    } catch (error) {
        console.error("Error en eliminarCodigoErpProveedor:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Códigos ERP activos ya registrados para un cliente puntual. Igual que en Proveedor, un mismo
// cliente puede tener varios (uno por Sociedad/País), pero un Código no puede repetirse entre
// dos clientes/proveedores distintos (ver /crearCodigoErpCliente).
app.post('/codigosErpCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaJuridicaClienteId } = req.body;
        if (!PersonaJuridicaClienteId) {
            return res.status(400).json({ Message: "El cliente es requerido." });
        }

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('personaId', sql.UniqueIdentifier, PersonaJuridicaClienteId)
            .query(`
                SELECT [Id], [Codigo], [Sociedad], [Pais]
                FROM [dbo].[CodigoErp]
                WHERE [PersonaJuridicaClienteId] = @personaId
                  AND [IsSoftDeleted] = 0
                ORDER BY [Codigo]
            `);

        // A diferencia de Proveedor, en Cliente la columna [Pais] guarda el Id (GUID) y no la
        // descripción; se resuelve aquí a texto legible para que la lista se vea igual de clara.
        const filas = resultado.recordset.map((fila) => {
            const pais = Object.values(PAISES_PROVEEDOR_CLIENTE).find(
                (p) => String(p.id).toUpperCase() === String(fila.Pais).toUpperCase()
            );
            return { ...fila, Pais: pais?.descripcion || fila.Pais };
        });

        return res.json(filas);

    } catch (error) {
        console.error("Error en codigosErpCliente:", error);
        return res.status(500).json({ Message: "Error al validar Código ERP", Error: error.message });
    }
});

app.post('/crearCodigoErpCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaJuridicaClienteId, Codigo } = req.body;

        const codigoTrim = (Codigo || "").trim();

        if (!PersonaJuridicaClienteId) {
            return res.status(400).json({ Message: "El cliente es requerido." });
        }
        if (!codigoTrim) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }

        // El País/Sociedad no lo elige el usuario en este paso: se toma del País con el que
        // ya quedó registrado el cliente en Personas (Persona.PaisId), no de una selección nueva.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const personaInfo = await poolPersonas.request()
            .input('personaId', sql.UniqueIdentifier, PersonaJuridicaClienteId)
            .query(`SELECT [PaisId] FROM [dbo].[Persona] WHERE [Id] = @personaId`);

        if (personaInfo.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el cliente." });
        }

        const paisIdPersona = personaInfo.recordset[0].PaisId;
        const pais = Object.values(PAISES_PROVEEDOR_CLIENTE).find(
            (p) => String(p.id).toUpperCase() === String(paisIdPersona).toUpperCase()
        );
        if (!pais) {
            return res.status(400).json({ Message: "No se pudo determinar el País/Sociedad de este cliente." });
        }

        // El mismo Código no puede pertenecer a otro proveedor/cliente distinto (CodigoErp es una
        // tabla compartida entre ambos tipos).
        const validacion = await poolPersonas.request()
            .input('codigo', sql.VarChar, codigoTrim)
            .query(`
                SELECT TOP 1 [Id], [PersonaJuridicaClienteId]
                FROM [dbo].[CodigoErp]
                WHERE [Codigo] = @codigo AND [IsSoftDeleted] = 0
            `);

        if (validacion.recordset.length > 0) {
            const existente = validacion.recordset[0];
            const mismoCliente = existente.PersonaJuridicaClienteId &&
                String(existente.PersonaJuridicaClienteId).toUpperCase() === String(PersonaJuridicaClienteId).toUpperCase();
            return res.status(400).json({
                Message: mismoCliente
                    ? "Este Código ERP ya está registrado para este cliente."
                    : "Este Código ERP ya pertenece a otro cliente o proveedor."
            });
        }

        const body = {
            Codigo: codigoTrim,
            Sociedad: pais.sociedad,
            Pais: pais.id,
            PersonaJuridicaClienteId,
            SistemaId: CODIGO_ERP_CLIENTE_DEFAULTS.SistemaId,
            SistemaDescripcion: CODIGO_ERP_CLIENTE_DEFAULTS.SistemaDescripcion,
            GestionDocumento: CODIGO_ERP_CLIENTE_DEFAULTS.GestionDocumento,
            TipoPersonaDestino: CODIGO_ERP_CLIENTE_DEFAULTS.TipoPersonaDestino,
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CodigoErpClienteServiceApi/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CodigoErpClienteServiceApi/Create → HTTP ${resp.status} para ${codigoTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CodigoErpClienteServiceApi/Create → ${codigoTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Código ERP "${codigoTrim}" (${pais.descripcion})`,
            referencia: codigoTrim,
            despues: { "Código ERP": codigoTrim, "País/Sociedad": pais.descripcion }
        });

        return res.status(200).json({
            Message: "Código ERP creado con éxito",
            Data: data,
            Codigo: codigoTrim,
            Sociedad: pais.sociedad,
            Pais: pais.descripcion
        });

    } catch (error) {
        console.error("Error en crearCodigoErpCliente:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/modificarCodigoErpCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, Codigo, ModifiedBy } = req.body;
        const codigoTrim = (Codigo || "").trim();

        if (!Id) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }
        if (!codigoTrim) {
            return res.status(400).json({ Message: "El nuevo Código ERP es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // El mismo Código no puede pertenecer a otro cliente/proveedor (excluyendo el propio
        // registro que se está editando, si el usuario no cambió el valor).
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const validacion = await poolPersonas.request()
            .input('codigo', sql.VarChar, codigoTrim)
            .input('id', sql.UniqueIdentifier, Id)
            .query(`
                SELECT TOP 1 [Id]
                FROM [dbo].[CodigoErp]
                WHERE [Codigo] = @codigo AND [IsSoftDeleted] = 0 AND [Id] <> @id
            `);
        if (validacion.recordset.length > 0) {
            return res.status(400).json({ Message: "Este Código ERP ya pertenece a otro cliente o proveedor." });
        }

        // Solo para la bitácora: el Código actual antes de modificarlo.
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Codigo] FROM [dbo].[CodigoErp] WHERE [Id] = @id`);
        const codigoAnterior = actual.recordset[0]?.Codigo;

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CodigoErp/ModificarCodigo", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ModifiedBy, Id, Codigo: codigoTrim })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CodigoErp/ModificarCodigo → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CodigoErp/ModificarCodigo → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Modificó el Código ERP a "${codigoTrim}"`,
            referencia: codigoTrim,
            antes: { Codigo: codigoAnterior || "—" },
            despues: { Codigo: codigoTrim }
        });

        return res.status(200).json({ Message: "Código ERP modificado con éxito", Data: data });

    } catch (error) {
        console.error("Error en modificarCodigoErpCliente:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/eliminarCodigoErpCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, ModifiedBy } = req.body;

        if (!Id) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Código antes de eliminarlo.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Codigo] FROM [dbo].[CodigoErp] WHERE [Id] = @id`);
        const codigoAnterior = actual.recordset[0]?.Codigo;

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CodigoErp/Delete", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ModifiedBy, Id })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CodigoErp/Delete → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CodigoErp/Delete → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: "Eliminó un Código ERP de Cliente",
            referencia: codigoAnterior || Id,
            antes: { Codigo: codigoAnterior || "—" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Código ERP eliminado con éxito", Data: data });

    } catch (error) {
        console.error("Error en eliminarCodigoErpCliente:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Catálogo de Ciudades: vive en un tercer servicio externo (seguimientoapi.vesta-accelerate.com,
// distinto de personasapi/cfows), sin filtro por País en el propio endpoint — trae las ~1000
// ciudades de todos los países y se filtra aquí por el País seleccionado para el Sitio.
app.post('/ciudadesPorPais', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PaisKey } = req.body;
        const pais = PAISES_PROVEEDOR_CLIENTE[PaisKey];
        if (!pais) {
            return res.status(400).json({ Message: "Debe seleccionar un País válido." });
        }

        const resp = await fetch("https://seguimientoapi.vesta-accelerate.com/api/Ciudad/Index");

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Ciudad/Index → HTTP ${resp.status}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        const todas = Array.isArray(data?.Message) ? data.Message : [];
        const filtradas = todas
            .filter((c) => String(c.PaisId).toUpperCase() === String(pais.id).toUpperCase())
            .map((c) => ({ Id: c.Id, Descripcion: c.Descripcion }))
            .sort((a, b) => a.Descripcion.localeCompare(b.Descripcion));

        return res.json(filtradas);

    } catch (error) {
        console.error("Error en ciudadesPorPais:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Sitios ya registrados para un cliente puntual (Sitio.Discriminator = 'SitioCliente'), para
// mostrar la lista y ofrecer "agregar otro" igual que en los demás pasos.
app.post('/sitiosCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaClienteId } = req.body;
        if (!PersonaClienteId) {
            return res.status(400).json({ Message: "El cliente es requerido." });
        }

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('personaId', sql.UniqueIdentifier, PersonaClienteId)
            .query(`
                SELECT [Id], [Direccion], [PaisDescripcion], [CiudadDescripcion], [TipoDeSitioDescripcion], [Codigo]
                FROM [dbo].[Sitio]
                WHERE [PersonaJuridicaClienteId] = @personaId
                  AND [Discriminator] = 'SitioCliente'
                  AND [IsSoftDeleted] = 0
                ORDER BY [CreatedDate] DESC
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en sitiosCliente:", error);
        return res.status(500).json({ Message: "Error al validar Sitios del cliente", Error: error.message });
    }
});

app.post('/crearSitioCliente', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaClienteId, Direccion, PaisKey, CiudadId, CiudadDescripcion, CoordenadaX, CoordenadaY } = req.body;

        const direccionTrim = (Direccion || "").trim();
        const ciudadIdTrim = (CiudadId || "").trim();
        const ciudadDescTrim = (CiudadDescripcion || "").trim();
        const pais = PAISES_PROVEEDOR_CLIENTE[PaisKey];
        const coordX = Number(CoordenadaX);
        const coordY = Number(CoordenadaY);

        if (!PersonaClienteId) {
            return res.status(400).json({ Message: "El cliente es requerido." });
        }
        if (!direccionTrim) {
            return res.status(400).json({ Message: "La Dirección es requerida." });
        }
        if (!pais) {
            return res.status(400).json({ Message: "Debe seleccionar un País válido." });
        }
        if (!ciudadIdTrim || !ciudadDescTrim) {
            return res.status(400).json({ Message: "Debe seleccionar una Ciudad." });
        }
        if (!Number.isFinite(coordX) || !Number.isFinite(coordY)) {
            return res.status(400).json({ Message: "Las Coordenadas deben ser numéricas." });
        }

        // El Tipo de Sitio no lo elige el usuario: depende del País (regla del negocio). Nicaragua
        // y Costa Rica todavía no tienen una regla confirmada.
        const tipoSitio = TIPO_SITIO_POR_PAIS[PaisKey];
        if (!tipoSitio) {
            return res.status(400).json({ Message: `El Tipo de Sitio para ${pais.descripcion} todavía no está definido. Contacta a un administrador.` });
        }

        // El Nombre no lo escribe el usuario: es el mismo con el que el cliente quedó registrado
        // en Personas. El Código ERP tampoco: se toma del Código ERP ya creado para este cliente
        // en el mismo País del Sitio (ver /crearCodigoErpCliente, paso previo obligatorio).
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const personaInfo = await poolPersonas.request()
            .input('personaId', sql.UniqueIdentifier, PersonaClienteId)
            .query(`SELECT [Nombre] FROM [dbo].[Persona] WHERE [Id] = @personaId`);
        if (personaInfo.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el cliente." });
        }
        const nombrePersona = personaInfo.recordset[0].Nombre;

        const codigoErpInfo = await poolPersonas.request()
            .input('personaId2', sql.UniqueIdentifier, PersonaClienteId)
            .input('paisId', sql.VarChar, pais.id)
            .query(`
                SELECT TOP 1 [Codigo] FROM [dbo].[CodigoErp]
                WHERE [PersonaJuridicaClienteId] = @personaId2 AND [Pais] = @paisId AND [IsSoftDeleted] = 0
                ORDER BY [CreatedDate] DESC
            `);
        if (codigoErpInfo.recordset.length === 0) {
            return res.status(400).json({ Message: `Debe crear primero un Código ERP para ${pais.descripcion} antes de agregar un Sitio en ese País.` });
        }
        const codigoErp = codigoErpInfo.recordset[0].Codigo;

        const body = {
            Nombre: nombrePersona,
            Direccion: direccionTrim,
            PaisId: pais.id,
            PaisDescripcion: pais.descripcion,
            CiudadId: ciudadIdTrim,
            CiudadDescripcion: ciudadDescTrim,
            CoordenadaX: coordX,
            CoordenadaY: coordY,
            // El campo real que exige SitioClienteServiceApi/Create es "PersonaJuridicaClienteId"
            // (confirmado en el swagger; el ejemplo original decía "PersonaClienteId" y la API lo
            // rechazaba con "PersonaJuridicaClienteId no null, no empty").
            PersonaJuridicaClienteId: PersonaClienteId,
            TipoDeSitioId: tipoSitio.id,
            TipoDeSitioDescripcion: tipoSitio.descripcion,
            Referencia: generarReferencia(nombrePersona),
            TipoPersonaDestino: "3",
            Codigo: codigoErp,
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/SitioClienteServiceApi/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`SitioClienteServiceApi/Create → HTTP ${resp.status} para ${nombrePersona}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`SitioClienteServiceApi/Create → ${nombrePersona}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Sitio "${direccionTrim}" (${tipoSitio.descripcion}) para el Cliente "${nombrePersona}"`,
            referencia: direccionTrim,
            despues: { Dirección: direccionTrim, Tipo: tipoSitio.descripcion, Cliente: nombrePersona }
        });

        return res.status(200).json({ Message: "Sitio creado con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearSitioCliente:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Campos fijos que exige Cliente/Create y no se le piden al usuario. TipoPersonaDestino aquí
// SÍ viaja dentro del propio Create (a diferencia de Proveedor, que lo asigna en una llamada
// aparte a SetTipoPersonaDestino porque Proveedor/Create no lo acepta).
const CLIENTE_CFO_DEFAULTS = {
    SolicitudEspecieFiscalTipo: 1,
    TipoPersonaDestino: 3,
};

// Tenants (bases contables) disponibles para crear el Proveedor/Cliente en CFO. Cada uno es un
// Tenant real e independiente — verificado contra CfoNetCore.dbo.Tenant (Nombre y SociedadFiscal,
// que coincide exactamente con el campo "sociedad" de PAISES_PROVEEDOR_CLIENTE: 9095/SV01/GT01/
// NI01/CR01). OJO: antes este catálogo tenía El Salvador, Guatemala y Nicaragua apuntando los
// tres al mismo TenantId "174E784C..." (pensando que compartían Tenant); en realidad ese Id es
// SOLO el de Guatemala ("VESTA LOGISTIC, S.A. (GT)") — El Salvador y Nicaragua tienen cada uno
// su propio Tenant real, que no estaba en el catálogo. Se corrigió aquí.
const TENANTS_PROVEEDOR_CFO = {
    honduras: { id: "30D1014C-D443-42EE-8015-005FB0D9FA00", label: "Honduras" },
    elSalvador: { id: "C7194841-BB94-4903-ADD7-0065CC7AF42C", label: "El Salvador" },
    guatemala: { id: "174E784C-CEDA-4758-A7F5-0063C3454B73", label: "Guatemala" },
    nicaragua: { id: "2B45F90A-6691-4829-BA76-0F7B53790453", label: "Nicaragua" },
    costaRica: { id: "13A8389D-9064-4A5B-A156-2235B8A2751A", label: "Costa Rica" },
    corporacionDinant: { id: "8092E57D-03A5-44D3-B271-0F27EBF3D818", label: "Corporación Dinant" },
    dinantExports: { id: "CF884F18-6C35-4703-A48B-21FD0680B2CE", label: "Dinant Exports" },
};

// Tenants en los que un proveedor (por PersonaId) ya está creado en CFO. Se consulta directo
// contra CfoNetCore.dbo.Proveedor (no solo lo creado en esta sesión) para poder avisar si el
// usuario intenta crear de nuevo un Tenant que ya existe, aunque sea en una sesión distinta.
app.post('/proveedoresCfoPorPersona', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaId } = req.body;
        if (!PersonaId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('personaId', sql.UniqueIdentifier, PersonaId)
            .query(`
                SELECT
                    p.[Id], p.[TenantId], p.[AplicaRetencion], p.[IsProveedorSujetoExcluido], p.[Moneda_Value],
                    p.[OficialDePagoId], opPago.[Nombre] AS OficialDePagoNombre,
                    p.[OficialSolicitudDePagoId], opSolicitud.[Nombre] AS OficialSolicitudDePagoNombre
                FROM [dbo].[Proveedor] p
                LEFT JOIN [dbo].[Operador] opPago ON opPago.[Id] = p.[OficialDePagoId]
                LEFT JOIN [dbo].[Operador] opSolicitud ON opSolicitud.[Id] = p.[OficialSolicitudDePagoId]
                WHERE p.[PersonaId] = @personaId AND p.[IsSoftDeleted] = 0
            `);

        // Los Sitios y Materiales son varios por Proveedor, así que se traen aparte y se agrupan
        // por ProveedorId en vez de venir en la misma fila que Moneda/Oficiales.
        const proveedorIds = resultado.recordset.map((row) => row.Id);
        const sitiosPorProveedor = {};
        const materialesPorProveedor = {};
        if (proveedorIds.length > 0) {
            const requestSitios = pool.request();
            const paramsSitios = proveedorIds.map((id, i) => {
                const nombre = `pid${i}`;
                requestSitios.input(nombre, sql.UniqueIdentifier, id);
                return `@${nombre}`;
            });
            const resultadoSitios = await requestSitios.query(`
                SELECT ps.[ProveedorId], s.[Id], s.[Nombre]
                FROM [dbo].[ProveedorSitio] ps
                JOIN [dbo].[Sitio] s ON s.[Id] = ps.[SitioId]
                WHERE ps.[ProveedorId] IN (${paramsSitios.join(', ')})
                  AND ps.[IsSoftDeleted] = 0 AND s.[IsSoftDeleted] = 0
                ORDER BY s.[Nombre]
            `);
            resultadoSitios.recordset.forEach((row) => {
                const clave = String(row.ProveedorId).toUpperCase();
                if (!sitiosPorProveedor[clave]) sitiosPorProveedor[clave] = [];
                sitiosPorProveedor[clave].push({ Id: row.Id, Nombre: row.Nombre });
            });

            const requestMateriales = pool.request();
            const paramsMateriales = proveedorIds.map((id, i) => {
                const nombre = `mid${i}`;
                requestMateriales.input(nombre, sql.UniqueIdentifier, id);
                return `@${nombre}`;
            });
            const resultadoMateriales = await requestMateriales.query(`
                SELECT [ProveedorId], [Id], [Descripcion], [CodigoMaterial]
                FROM [dbo].[MaterialProveedor]
                WHERE [ProveedorId] IN (${paramsMateriales.join(', ')}) AND [IsSoftDeleted] = 0
                ORDER BY [Descripcion]
            `);
            resultadoMateriales.recordset.forEach((row) => {
                const clave = String(row.ProveedorId).toUpperCase();
                if (!materialesPorProveedor[clave]) materialesPorProveedor[clave] = [];
                materialesPorProveedor[clave].push({ Id: row.Id, Descripcion: row.Descripcion, CodigoMaterial: row.CodigoMaterial });
            });
        }

        // El Salvador/Guatemala/Nicaragua comparten el mismo TenantId real (una sola fila en la
        // base), pero se muestran como renglones individuales — uno por cada País que coincide —
        // en vez de fusionarlos en un solo renglón combinado: así se puede seguir viendo/editando
        // cada País por separado en pantalla. Lo que si no debe pasar es permitir "crear" de nuevo
        // para otro País del mismo grupo pensando que es un registro aparte — eso lo evita
        // /crearProveedorCfo consultando existentesKeys (ver SeccionProveedorCfo), que marca los
        // 3 como "ya existe" aunque solo haya una fila real detrás.
        const filas = resultado.recordset.flatMap((row) =>
            Object.entries(TENANTS_PROVEEDOR_CFO)
                .filter(([, t]) => String(t.id).toUpperCase() === String(row.TenantId).toUpperCase())
                .map(([key, t]) => ({
                    Id: row.Id,
                    TenantKey: key,
                    Pais: t.label,
                    AplicaRetencion: !!row.AplicaRetencion,
                    IsProveedorSujetoExcluido: !!row.IsProveedorSujetoExcluido,
                    MonedaValue: row.Moneda_Value ?? null,
                    OficialDePagoNombre: row.OficialDePagoNombre || null,
                    OficialSolicitudDePagoNombre: row.OficialSolicitudDePagoNombre || null,
                    Sitios: sitiosPorProveedor[String(row.Id).toUpperCase()] || [],
                    Materiales: materialesPorProveedor[String(row.Id).toUpperCase()] || []
                }))
        );

        return res.json(filas);

    } catch (error) {
        console.error("Error en proveedoresCfoPorPersona:", error);
        return res.status(500).json({ Message: "Error al validar Proveedor en CFO", Error: error.message });
    }
});

// TipoPersonaDestino en el sistema externo: 4 = Proveedor, 3 = Cliente. Este módulo por ahora
// solo crea Proveedores, así que siempre se asigna 4 automáticamente al crear — no es una opción
// que el usuario deba elegir. El 3 se usará cuando se implemente la creación de Clientes.
const TIPO_PERSONA_DESTINO_PROVEEDOR = 4;

app.post('/crearProveedorCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaId, TenantKey, AplicaRetencion, IsProveedorSujetoExcluido, CreatedBy } = req.body;
        const tenant = TENANTS_PROVEEDOR_CFO[TenantKey];

        if (!PersonaId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }
        if (!tenant) {
            return res.status(400).json({ Message: "Debe seleccionar un País/Tenant válido." });
        }
        if (typeof AplicaRetencion !== "boolean") {
            return res.status(400).json({ Message: "Debe indicar si aplica retención." });
        }
        if (typeof IsProveedorSujetoExcluido !== "boolean") {
            return res.status(400).json({ Message: "Debe indicar si es Proveedor Sujeto Excluido." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }

        // El Nombre no se toma de un campo libre del frontend: se extrae de Personas, que es
        // donde quedó registrado cuando se creó/validó el proveedor.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const personaInfo = await poolPersonas.request()
            .input('personaId', sql.UniqueIdentifier, PersonaId)
            .query(`SELECT [Nombre] FROM [dbo].[Persona] WHERE [Id] = @personaId`);

        if (personaInfo.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el proveedor en Personas." });
        }
        const nombre = personaInfo.recordset[0].Nombre;

        const body = {
            Nombre: nombre,
            AplicaRetencion,
            CreatedBy,
            PersonaId,
            TenantId: tenant.id,
            IsProveedorSujetoExcluido,
        };

        const resp = await fetch("https://cfows.azurewebsites.net/api/Proveedor/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Proveedor/Create → HTTP ${resp.status} para ${PersonaId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`Proveedor/Create → ${PersonaId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        // Todo Proveedor creado desde este módulo es, por definición, un Proveedor (no un
        // Cliente), así que el TipoPersonaDestino se asigna aquí mismo, automáticamente, sin
        // pedírselo al usuario. Si esta llamada fallara no se revierte la creación del
        // Proveedor (ya se confirmó con éxito); solo se deja registrado en el log del servidor.
        const proveedorCfoId = data?.ProveedorVm?.Id;
        if (proveedorCfoId) {
            try {
                const respTipo = await fetch("https://cfows.azurewebsites.net/api/Proveedor/SetTipoPersonaDestino", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ Id: proveedorCfoId, TipoPersonaDestino: TIPO_PERSONA_DESTINO_PROVEEDOR, ModifiedBy: CreatedBy })
                });
                if (!respTipo.ok) {
                    console.error(`Proveedor/SetTipoPersonaDestino (automático) → HTTP ${respTipo.status} para ${proveedorCfoId}:`, await respTipo.text());
                }
            } catch (errorTipo) {
                console.error("Error al asignar TipoPersonaDestino automáticamente:", errorTipo);
            }
        } else {
            console.error(`Proveedor/Create no devolvió ProveedorVm.Id para ${PersonaId}; no se pudo asignar TipoPersonaDestino automáticamente.`);
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Proveedor en CFO "${nombre}" (${tenant.label})`,
            referencia: nombre,
            despues: { Nombre: nombre, Tenant: tenant.label }
        });

        return res.status(200).json({ Message: "Proveedor creado en CFO con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearProveedorCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Catálogo de Monedas de pago disponibles para un Proveedor en CFO (api/Proveedor/SetMoneda).
// Los valores son los códigos ISO 4217 numéricos que ya usa el sistema (ver también Moneda:
// 558 en DOCUMENTO_PROVISIONAL_NIC más abajo).
const MONEDAS_PROVEEDOR_CFO = {
    lempiras: { value: 340, label: "Lempiras (HNL)" },
    dolares: { value: 840, label: "Dólares (USD)" },
    cordobas: { value: 558, label: "Córdobas (NIO)" },
    colones: { value: 188, label: "Colones (CRC)" },
    quetzales: { value: 320, label: "Quetzales (GTQ)" },
};

app.post('/asignarMonedaProveedorCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, MonedaKey, ModifiedBy } = req.body;
        const moneda = MONEDAS_PROVEEDOR_CFO[MonedaKey];

        if (!Id) {
            return res.status(400).json({ Message: "El Proveedor en CFO es requerido." });
        }
        if (!moneda) {
            return res.status(400).json({ Message: "Debe seleccionar una Moneda válida." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: la Moneda actual antes de reasignarla.
        const poolAntes = await conexion(BasesDeDatos.CfoNetCore);
        const actual = await poolAntes.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Moneda_Value] FROM [dbo].[Proveedor] WHERE [Id] = @id`);
        const monedaAnterior = Object.values(MONEDAS_PROVEEDOR_CFO).find((m) => m.value === actual.recordset[0]?.Moneda_Value);

        const resp = await fetch("https://cfows.azurewebsites.net/api/Proveedor/SetMoneda", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id, Moneda: moneda.value, ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Proveedor/SetMoneda → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        // A diferencia de Create, SetMoneda devuelve el ProveedorVm directo (sin campo IsValid),
        // así que un HTTP 200 ya es la confirmación de éxito.
        const data = await resp.json().catch(() => null);
        console.log(`Proveedor/SetMoneda → ${Id}:`, JSON.stringify(data));

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Asignó la Moneda "${moneda.label}" al Proveedor en CFO`,
            referencia: Id,
            antes: { Moneda: monedaAnterior?.label || "—" },
            despues: { Moneda: moneda.label }
        });

        return res.status(200).json({ Message: "Moneda asignada con éxito", Data: data });

    } catch (error) {
        console.error("Error en asignarMonedaProveedorCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Tenants en los que un cliente (por PersonaId) ya está creado en CFO. Igual que
// /proveedoresCfoPorPersona, se consulta directo contra CfoNetCore.dbo.Cliente (no solo lo
// creado en esta sesión) para avisar si el usuario intenta repetir un Tenant ya existente.
app.post('/clientesCfoPorPersona', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaId } = req.body;
        if (!PersonaId) {
            return res.status(400).json({ Message: "El cliente es requerido." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('personaId', sql.UniqueIdentifier, PersonaId)
            .query(`
                SELECT [Id], [TenantId], [Moneda_Value], [MonedaPagoMinimo_Value]
                FROM [dbo].[Cliente]
                WHERE [PersonaId] = @personaId AND [IsSoftDeleted] = 0
            `);

        // Varias claves del catálogo pueden compartir el mismo TenantId real (El Salvador,
        // Guatemala y Nicaragua usan la misma base contable), pero se muestran como renglones
        // individuales — uno por País — igual que en /proveedoresCfoPorPersona; lo que se evita
        // es permitir crear de nuevo para otro País del mismo grupo (ver existentesKeys en
        // SeccionClienteCfo del frontend, si se agrega esa validación ahí también).
        const filas = resultado.recordset.flatMap((row) =>
            Object.entries(TENANTS_PROVEEDOR_CFO)
                .filter(([, t]) => String(t.id).toUpperCase() === String(row.TenantId).toUpperCase())
                .map(([key, t]) => ({
                    Id: row.Id,
                    TenantKey: key,
                    Pais: t.label,
                    MonedaValue: row.Moneda_Value ?? null,
                    MonedaPagoMinimoValue: row.MonedaPagoMinimo_Value ?? null,
                }))
        );

        return res.json(filas);

    } catch (error) {
        console.error("Error en clientesCfoPorPersona:", error);
        return res.status(500).json({ Message: "Error al validar Cliente en CFO", Error: error.message });
    }
});

app.post('/crearClienteCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaId, TenantKey, MonedaKey, MonedaPagoMinimoKey, CreatedBy } = req.body;
        const tenant = TENANTS_PROVEEDOR_CFO[TenantKey];
        const moneda = MONEDAS_PROVEEDOR_CFO[MonedaKey];
        const monedaPagoMinimo = MONEDAS_PROVEEDOR_CFO[MonedaPagoMinimoKey];

        if (!PersonaId) {
            return res.status(400).json({ Message: "El cliente es requerido." });
        }
        if (!tenant) {
            return res.status(400).json({ Message: "Debe seleccionar un País/Tenant válido." });
        }
        if (!moneda) {
            return res.status(400).json({ Message: "Debe seleccionar una Moneda válida." });
        }
        if (!monedaPagoMinimo) {
            return res.status(400).json({ Message: "Debe seleccionar una Moneda de Pago Mínimo válida." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }

        // El Nombre no se toma de un campo libre del frontend: se extrae de Personas, que es
        // donde quedó registrado cuando se creó/validó el cliente.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const personaInfo = await poolPersonas.request()
            .input('personaId', sql.UniqueIdentifier, PersonaId)
            .query(`SELECT [Nombre] FROM [dbo].[Persona] WHERE [Id] = @personaId`);

        if (personaInfo.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el cliente en Personas." });
        }
        const nombre = personaInfo.recordset[0].Nombre;

        const body = {
            Nombre: nombre,
            CreatedBy,
            Moneda: moneda.value,
            SolicitudEspecieFiscalTipo: CLIENTE_CFO_DEFAULTS.SolicitudEspecieFiscalTipo,
            PersonaId,
            TenantId: tenant.id,
            TipoPersonaDestino: CLIENTE_CFO_DEFAULTS.TipoPersonaDestino,
            MonedaPagoMinimo: monedaPagoMinimo.value,
        };

        const resp = await fetch("https://cfows.azurewebsites.net/api/Cliente/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Cliente/Create → HTTP ${resp.status} para ${PersonaId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`Cliente/Create → ${PersonaId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Cliente en CFO "${nombre}" (${tenant.label})`,
            referencia: nombre,
            despues: { Nombre: nombre, Tenant: tenant.label }
        });

        return res.status(200).json({ Message: "Cliente creado en CFO con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearClienteCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Operadores (CfoNetCore.dbo.Operador) candidatos a Oficial de Pago / Oficial de Solicitud de
// Pago de un Proveedor. Se busca por nombre parcial porque el usuario solo conoce el nombre del
// operador, no su Id.
app.post('/buscarOperador', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Nombre } = req.body;
        const nombreTrim = (Nombre || "").trim();
        if (!nombreTrim) {
            return res.status(400).json({ Message: "Ingrese al menos el nombre del Operador para buscar." });
        }

        // Se busca palabra por palabra (nombre, apellido, sea el primero o el segundo, en
        // cualquier orden) en vez de la frase completa tal cual, para que "Maria Fiallos"
        // encuentre a "Maria Alejandra Fiallos Pineda" aunque no queden juntas en el campo.
        const palabras = nombreTrim.split(/\s+/).filter(Boolean);

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const request = pool.request();
        const condiciones = palabras.map((palabra, i) => {
            const nombreParam = `palabra${i}`;
            request.input(nombreParam, sql.VarChar, `%${palabra}%`);
            return `[Nombre] LIKE @${nombreParam}`;
        });

        const resultado = await request.query(`
            SELECT TOP 20 [Id], [Nombre]
            FROM [dbo].[Operador]
            WHERE (${condiciones.join(' AND ')}) AND [IsSoftDeleted] = 0
            ORDER BY [Nombre]
        `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en buscarOperador:", error);
        return res.status(500).json({ Message: "Error al buscar el Operador", Error: error.message });
    }
});

app.post('/asignarOficialSolicitudDePagoProveedorCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { ProveedorId, OficialSolicitudDePagoId, ModifiedBy } = req.body;

        if (!ProveedorId) {
            return res.status(400).json({ Message: "El Proveedor en CFO es requerido." });
        }
        if (!OficialSolicitudDePagoId) {
            return res.status(400).json({ Message: "Debe seleccionar un Operador." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Oficial actual y el nuevo, por nombre (no el GUID).
        const poolAntes = await conexion(BasesDeDatos.CfoNetCore);
        const nombres = await poolAntes.request()
            .input('proveedorId', sql.UniqueIdentifier, ProveedorId)
            .input('nuevoId', sql.UniqueIdentifier, OficialSolicitudDePagoId)
            .query(`
                SELECT
                    (SELECT op.[Nombre] FROM [dbo].[Proveedor] p LEFT JOIN [dbo].[Operador] op ON op.[Id] = p.[OficialSolicitudDePagoId] WHERE p.[Id] = @proveedorId) AS Anterior,
                    (SELECT [Nombre] FROM [dbo].[Operador] WHERE [Id] = @nuevoId) AS Nuevo
            `);
        const oficialAnterior = nombres.recordset[0]?.Anterior;
        const oficialNuevo = nombres.recordset[0]?.Nuevo;

        const resp = await fetch("https://cfows.azurewebsites.net/api/Proveedor/SetOficialSolicitudDePago", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ProveedorId, OficialSolicitudDePagoId, ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Proveedor/SetOficialSolicitudDePago → HTTP ${resp.status} para ${ProveedorId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: "Asignó el Oficial de Solicitud de Pago al Proveedor en CFO",
            referencia: ProveedorId,
            antes: { Oficial: oficialAnterior || "—" },
            despues: { Oficial: oficialNuevo || "—" }
        });

        return res.status(200).json({ Message: "Oficial de Solicitud de Pago asignado con éxito" });

    } catch (error) {
        console.error("Error en asignarOficialSolicitudDePagoProveedorCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/asignarOficialDePagoProveedorCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { ProveedorId, OficialDePagoId, ModifiedBy } = req.body;

        if (!ProveedorId) {
            return res.status(400).json({ Message: "El Proveedor en CFO es requerido." });
        }
        if (!OficialDePagoId) {
            return res.status(400).json({ Message: "Debe seleccionar un Operador." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Oficial actual y el nuevo, por nombre (no el GUID).
        const poolAntes = await conexion(BasesDeDatos.CfoNetCore);
        const nombres = await poolAntes.request()
            .input('proveedorId', sql.UniqueIdentifier, ProveedorId)
            .input('nuevoId', sql.UniqueIdentifier, OficialDePagoId)
            .query(`
                SELECT
                    (SELECT op.[Nombre] FROM [dbo].[Proveedor] p LEFT JOIN [dbo].[Operador] op ON op.[Id] = p.[OficialDePagoId] WHERE p.[Id] = @proveedorId) AS Anterior,
                    (SELECT [Nombre] FROM [dbo].[Operador] WHERE [Id] = @nuevoId) AS Nuevo
            `);
        const oficialAnterior = nombres.recordset[0]?.Anterior;
        const oficialNuevo = nombres.recordset[0]?.Nuevo;

        const resp = await fetch("https://cfows.azurewebsites.net/api/Proveedor/SetOficialDePago", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ProveedorId, OficialDePagoId, ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Proveedor/SetOficialDePago → HTTP ${resp.status} para ${ProveedorId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: "Asignó el Oficial de Pago al Proveedor en CFO",
            referencia: ProveedorId,
            antes: { Oficial: oficialAnterior || "—" },
            despues: { Oficial: oficialNuevo || "—" }
        });

        return res.status(200).json({ Message: "Oficial de Pago asignado con éxito" });

    } catch (error) {
        console.error("Error en asignarOficialDePagoProveedorCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Catálogo completo de Sitios (CfoNetCore.dbo.Sitio) para el desplegable de "agregar Sitio" a
// un Proveedor en CFO. Es una lista corta (decenas de filas), así que se trae completa en vez
// de buscarla por nombre.
app.post('/listarSitios', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request().query(`
            SELECT [Id], [Nombre]
            FROM [dbo].[Sitio]
            WHERE [IsSoftDeleted] = 0
            ORDER BY [Nombre]
        `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en listarSitios:", error);
        return res.status(500).json({ Message: "Error al listar los Sitios", Error: error.message });
    }
});

// Marca fija que exige AddProveedorSitio y no varía entre asignaciones (así lo confirmó el
// negocio con el ejemplo de JSON compartido).
const MARCA_SITIO_DEFAULT = 0;

app.post('/agregarSitioProveedorCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { ProveedorId, SitioId, CreatedBy } = req.body;

        if (!ProveedorId) {
            return res.status(400).json({ Message: "El Proveedor en CFO es requerido." });
        }
        if (!SitioId) {
            return res.status(400).json({ Message: "Debe seleccionar un Sitio." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/Proveedor/AddProveedorSitio", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ ProveedorId, SitioId, CreatedBy, Marca: MARCA_SITIO_DEFAULT })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Proveedor/AddProveedorSitio → HTTP ${resp.status} para ${ProveedorId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        // Solo para la bitácora: el nombre del Sitio en vez de su Id crudo.
        let nombreSitio = null;
        try {
            const poolNombre = await conexion(BasesDeDatos.CfoNetCore);
            const resSitio = await poolNombre.request().input('id', sql.UniqueIdentifier, SitioId).query(`
                SELECT [Nombre] FROM [dbo].[Sitio] WHERE [Id] = @id
            `);
            nombreSitio = resSitio.recordset[0]?.Nombre || null;
        } catch {
            // Si falla, la bitácora solo se queda sin el nombre; no se interrumpe la respuesta.
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Agregó el Sitio "${nombreSitio || SitioId}" al Proveedor en CFO`,
            referencia: ProveedorId,
            despues: { Sitio: nombreSitio || "—" }
        });

        return res.status(200).json({ Message: "Sitio agregado con éxito" });

    } catch (error) {
        console.error("Error en agregarSitioProveedorCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Catálogo completo de MaterialTenant (CfoNetCore.dbo.MaterialTenant) para el Tenant del
// registro de Proveedor en CFO con el que se está trabajando, para que el usuario elija el más
// adecuado de la lista en vez de tener que saber de memoria la Cuenta Mayor y el Código ERP.
app.post('/listarMaterialesTenant', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { TenantKey } = req.body;
        const tenant = TENANTS_PROVEEDOR_CFO[TenantKey];

        if (!tenant) {
            return res.status(400).json({ Message: "No se pudo determinar el País/Tenant de este registro." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const resultado = await pool.request()
            .input('tenantId', sql.UniqueIdentifier, tenant.id)
            .query(`
                SELECT [Id], [Descripcion], [CuentaMayor], [CodigoErpReembolso]
                FROM [dbo].[MaterialTenant]
                WHERE [TenantId] = @tenantId AND [IsSoftDeleted] = 0
                ORDER BY [Descripcion]
            `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en listarMaterialesTenant:", error);
        return res.status(500).json({ Message: "Error al listar los Materiales Tenant", Error: error.message });
    }
});

app.post('/agregarMaterialProveedorCfo', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaId, MaterialTenantId, Descripcion, CreatedBy } = req.body;
        const descripcionTrim = (Descripcion || "").trim();

        if (!PersonaId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }
        if (!MaterialTenantId) {
            return res.status(400).json({ Message: "Debe buscar y encontrar el Material Tenant (Cuenta Mayor + Código ERP) antes de crear." });
        }
        if (!descripcionTrim) {
            return res.status(400).json({ Message: "El Nombre del Material es requerido." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }

        // Igual que la Referencia del Proveedor: primera letra de cada una de las primeras 3
        // palabras del Nombre (o las primeras 3 letras si es una sola palabra). Al reutilizar
        // siempre el mismo Nombre para Honduras/Corporación Dinant/Dinant Exports, este código
        // sale idéntico en los tres sin necesidad de lógica extra.
        const codigoMaterial = generarReferencia(descripcionTrim);

        const body = {
            Descripcion: descripcionTrim,
            // A diferencia de lo que parecía por la columna guardada, el API SÍ espera aquí el
            // Id crudo de la Persona (Personas.dbo.Persona.Id): internamente busca el Proveedor
            // por PersonaId + el Tenant del MaterialTenantId dado. Mandar el Id de Proveedor en
            // CFO por Tenant (como Moneda/Oficiales/Sitios) da "No existe proveedor".
            PersonaId,
            MaterialTenantId,
            CreatedBy,
            CodigoMaterial: codigoMaterial,
        };

        const resp = await fetch("https://cfows.azurewebsites.net/api/MaterialProveedor/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`MaterialProveedor/Create → HTTP ${resp.status} para ${PersonaId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`MaterialProveedor/Create → ${PersonaId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Agregó el Material "${descripcionTrim}" (${codigoMaterial}) al Proveedor en CFO`,
            referencia: PersonaId,
            despues: { Material: descripcionTrim, "Código": codigoMaterial }
        });

        return res.status(200).json({ Message: "Material agregado con éxito", Data: data, CodigoMaterial: codigoMaterial });

    } catch (error) {
        console.error("Error en agregarMaterialProveedorCfo:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Da de alta un Material Tenant nuevo en el catálogo (CfoNetCore.dbo.MaterialTenant) cuando el
// usuario ya tiene la Cuenta Mayor y el Código ERP pero todavía no existe para el País/Tenant
// que necesita. El TenantId se resuelve del mismo catálogo fijo que usa el resto del módulo.
app.post('/crearMaterialTenant', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { CuentaMayor, CodigoErp, Descripcion, TenantKey, CreatedBy } = req.body;
        const cuentaMayorTrim = (CuentaMayor || "").trim();
        const codigoErpTrim = (CodigoErp || "").trim();
        const descripcionTrim = (Descripcion || "").trim();
        const tenant = TENANTS_PROVEEDOR_CFO[TenantKey];

        if (!cuentaMayorTrim) {
            return res.status(400).json({ Message: "La Cuenta Mayor es requerida." });
        }
        if (!codigoErpTrim) {
            return res.status(400).json({ Message: "El Código ERP es requerido." });
        }
        if (!descripcionTrim) {
            return res.status(400).json({ Message: "La Descripción es requerida." });
        }
        if (!tenant) {
            return res.status(400).json({ Message: "Debe seleccionar un País/Tenant válido." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }

        const body = {
            CodigoErpReembolso: codigoErpTrim,
            CuentaMayor: cuentaMayorTrim,
            CreatedBy,
            Descripcion: descripcionTrim,
            TenantId: tenant.id,
        };

        const resp = await fetch("https://cfows.azurewebsites.net/api/MaterialTenant/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`MaterialTenant/Create → HTTP ${resp.status} para ${cuentaMayorTrim}/${codigoErpTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`MaterialTenant/Create → ${descripcionTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Material Tenant "${descripcionTrim}" (${tenant.label})`,
            referencia: `${cuentaMayorTrim} / ${codigoErpTrim}`,
            despues: { Material: descripcionTrim, Tenant: tenant.label, "Cuenta Mayor": cuentaMayorTrim, "Código ERP": codigoErpTrim }
        });

        return res.status(200).json({
            Message: "Material Tenant creado con éxito",
            Data: data,
            Id: data?.MaterialTenantVm?.Id,
            Descripcion: descripcionTrim,
            CuentaMayor: cuentaMayorTrim,
            CodigoErpReembolso: codigoErpTrim
        });

    } catch (error) {
        console.error("Error en crearMaterialTenant:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// --- Cuentas de Banco del Proveedor (api de Personas: CuentaBancoPersonaService/Banco/TipoCuenta) ---
// A diferencia de Moneda/Oficiales/Sitios/Materiales (que son por Tenant/Proveedor en CFO), la
// Cuenta de Banco cuelga directo de la Persona (PersonaId = Personas.dbo.Persona.Id), verificado
// contra Personas.dbo.CuentaBancoPersona.PersonaId.

// Mismos 5 países que PAISES_PROVEEDOR_CLIENTE (mismos Ids), pero con la descripción en el mismo
// formato (Title Case) que ya usan los Bancos reales existentes en Personas.dbo.Banco — a
// diferencia de PAISES_PROVEEDOR_CLIENTE.descripcion, que está en MAYÚSCULAS para otro consumo.
const PAISES_BANCO = {
    honduras: { id: "65507ECF-249E-454B-A95A-0061BA0FA2BA", descripcion: "Honduras" },
    elSalvador: { id: "174E784C-CEDA-4758-A7F5-0063C3454B73", descripcion: "El Salvador" },
    guatemala: { id: "30D1014C-D443-42EE-8015-005FB0D9FA00", descripcion: "Guatemala" },
    nicaragua: { id: "C7194841-BB94-4903-ADD7-0065CC7AF42C", descripcion: "Nicaragua" },
    costaRica: { id: "27E0710C-A5BC-4C77-AFC7-137AF86DE6AA", descripcion: "Costa Rica" },
};

// El API de Personas espera el código de Moneda como texto (enum serializado por nombre), pero
// en Personas.dbo.CuentaBancoPersona.Moneda queda guardado como el mismo entero ISO 4217 que ya
// usa CfoNetCore.dbo.Proveedor.Moneda_Value — se verificó contra datos reales de esa tabla.
const MONEDAS_CUENTA_BANCO = {
    lempiras: { codigo: "HNL", valorIso: 340, label: "Lempiras (HNL)" },
    dolares: { codigo: "USD", valorIso: 840, label: "Dólares (USD)" },
    cordobas: { codigo: "NIO", valorIso: 558, label: "Córdobas (NIO)" },
    colones: { codigo: "CRC", valorIso: 188, label: "Colones (CRC)" },
    quetzales: { codigo: "GTQ", valorIso: 320, label: "Quetzales (GTQ)" },
};

// Create espera el entero crudo (probado contra el servicio real: mandar el nombre del enum
// como texto da "Input string was not in a correct format"), pero ModificarTipoPersonaDestino
// sí espera el nombre del enum como texto — también probado contra el servicio real. 4/3 son
// los mismos valores que ya usa CfoNetCore.dbo.Proveedor.TipoPersonaDestino, y el API los
// nombra como "JuridicaProveedor"/"JuridicaCliente" (con el prefijo "Juridica").
const TIPO_PERSONA_DESTINO_CUENTA_BANCO = {
    proveedor: { valorCreate: 4, valorModificar: "JuridicaProveedor", label: "Proveedor" },
    cliente: { valorCreate: 3, valorModificar: "JuridicaCliente", label: "Cliente" },
};

// Solo estas dos opciones (Cheques/Ahorro), con los Ids reales de Personas.dbo.TipoCuenta — hay
// una tercera fila duplicada ("AHORRO") en esa tabla que no se expone aquí a propósito.
const TIPOS_CUENTA_BANCO = {
    cheques: { id: "6FAC7AE8-491E-4078-87F9-148C89B76DD7", descripcion: "Cheques" },
    ahorro: { id: "899C726F-99C6-4C15-8913-148C89CE0A12", descripcion: "Ahorro" },
};

app.post('/cuentasBancoPersona', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { PersonaId } = req.body;
        if (!PersonaId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }

        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('personaId', sql.UniqueIdentifier, PersonaId)
            .query(`
                SELECT [Id], [BancoId], [Numero], [BancoNombre], [TipoCuentaDescripcion], [Moneda], [TipoPersonaDestino], [CuentaH2H]
                FROM [dbo].[CuentaBancoPersona]
                WHERE [PersonaId] = @personaId AND [IsSoftDeleted] = 0
                ORDER BY [BancoNombre]
            `);

        const filas = resultado.recordset.map((row) => {
            const monedaEntry = Object.values(MONEDAS_CUENTA_BANCO).find((m) => m.valorIso === row.Moneda);
            return {
                Id: row.Id,
                BancoId: row.BancoId,
                Numero: row.Numero,
                BancoNombre: row.BancoNombre,
                TipoCuentaDescripcion: row.TipoCuentaDescripcion,
                Moneda: monedaEntry?.label || String(row.Moneda),
                TipoPersonaDestino: row.TipoPersonaDestino === 4 ? "Proveedor" : row.TipoPersonaDestino === 3 ? "Cliente" : String(row.TipoPersonaDestino),
                CuentaH2H: !!row.CuentaH2H
            };
        });

        return res.json(filas);

    } catch (error) {
        console.error("Error en cuentasBancoPersona:", error);
        return res.status(500).json({ Message: "Error al listar las Cuentas de Banco", Error: error.message });
    }
});

// Catálogo completo de Bancos (Personas.dbo.Banco) para el buscador de "agregar Cuenta de
// Banco". Es una lista corta (decenas de filas), así que se trae completa.
app.post('/listarBancos', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request().query(`
            SELECT [Id], [Nombre], [PaisDescripcion]
            FROM [dbo].[Banco]
            WHERE [IsSoftDeleted] = 0
            ORDER BY [Nombre]
        `);

        return res.json(resultado.recordset);

    } catch (error) {
        console.error("Error en listarBancos:", error);
        return res.status(500).json({ Message: "Error al listar los Bancos", Error: error.message });
    }
});

app.post('/crearBanco', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Nombre, PaisKey } = req.body;
        const nombreTrim = (Nombre || "").trim();
        const pais = PAISES_BANCO[PaisKey];

        if (!nombreTrim) {
            return res.status(400).json({ Message: "El Nombre del Banco es requerido." });
        }
        if (!pais) {
            return res.status(400).json({ Message: "Debe seleccionar un País válido." });
        }

        const body = {
            Nombre: nombreTrim,
            PaisId: pais.id,
            PaisDescripcion: pais.descripcion,
            Swift: "",
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/Banco/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`Banco/Create → HTTP ${resp.status} para ${nombreTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`Banco/Create → ${nombreTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "El servicio externo rechazó la solicitud." });
        }

        // La respuesta cruda no tiene schema documentado (no se sabe con certeza el campo del
        // Id), así que se re-consulta el Banco recién creado por Nombre + País, igual que se
        // hace con Persona/Proveedor tras crearlo.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const nuevoBanco = await poolPersonas.request()
            .input('nombre', sql.VarChar, nombreTrim)
            .input('paisId', sql.UniqueIdentifier, pais.id)
            .query(`
                SELECT TOP 1 [Id] FROM [dbo].[Banco]
                WHERE [Nombre] = @nombre AND [PaisId] = @paisId AND [IsSoftDeleted] = 0
                ORDER BY [CreatedDate] DESC
            `);
        const bancoId = nuevoBanco.recordset[0]?.Id || null;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó el Banco "${nombreTrim}" (${pais.descripcion})`,
            referencia: nombreTrim,
            despues: { Banco: nombreTrim, "País": pais.descripcion }
        });

        return res.status(200).json({ Message: "Banco creado con éxito", Id: bancoId, Nombre: nombreTrim, PaisDescripcion: pais.descripcion });

    } catch (error) {
        console.error("Error en crearBanco:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/crearCuentaBancoPersona', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Numero, PersonaId, BancoId, BancoNombre, TipoCuentaKey, MonedaKey, TipoPersonaDestinoKey, CreatedBy } = req.body;
        const numeroTrim = (Numero || "").trim();
        const bancoNombreTrim = (BancoNombre || "").trim();
        const tipoCuenta = TIPOS_CUENTA_BANCO[TipoCuentaKey];
        const moneda = MONEDAS_CUENTA_BANCO[MonedaKey];
        const tipoPersonaDestino = TIPO_PERSONA_DESTINO_CUENTA_BANCO[TipoPersonaDestinoKey];

        if (!numeroTrim) {
            return res.status(400).json({ Message: "El Número de Cuenta es requerido." });
        }
        if (!PersonaId) {
            return res.status(400).json({ Message: "El proveedor es requerido." });
        }
        if (!BancoId || !bancoNombreTrim) {
            return res.status(400).json({ Message: "Debe seleccionar un Banco." });
        }
        if (!tipoCuenta) {
            return res.status(400).json({ Message: "Debe seleccionar el Tipo de Cuenta." });
        }
        if (!moneda) {
            return res.status(400).json({ Message: "Debe seleccionar la Moneda." });
        }
        if (!tipoPersonaDestino) {
            return res.status(400).json({ Message: "Debe indicar si es Proveedor o Cliente." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }

        const body = {
            Numero: numeroTrim,
            PersonaId,
            BancoId,
            BancoNombre: bancoNombreTrim,
            TipoCuentaId: tipoCuenta.id,
            TipoCuentaDescripcion: tipoCuenta.descripcion,
            Moneda: moneda.codigo,
            TipoPersonaDestino: tipoPersonaDestino.valorCreate,
            CuentaH2H: true,
        };

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CuentaBancoPersonaService/Create", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CuentaBancoPersonaService/Create → HTTP ${resp.status} para ${numeroTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CuentaBancoPersonaService/Create → ${numeroTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "El servicio externo rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Creó la Cuenta de Banco "${numeroTrim}" (${bancoNombreTrim})`,
            referencia: PersonaId,
            despues: { "Número de Cuenta": numeroTrim, Banco: bancoNombreTrim, "Tipo de Cuenta": tipoCuenta.descripcion, Moneda: moneda.codigo }
        });

        return res.status(200).json({ Message: "Cuenta de Banco creada con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearCuentaBancoPersona:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/modificarCuentaBancoNumero', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, BancoId, BancoNombre, Numero, ModifiedBy } = req.body;
        const numeroTrim = (Numero || "").trim();
        const bancoNombreTrim = (BancoNombre || "").trim();

        if (!Id) {
            return res.status(400).json({ Message: "La Cuenta de Banco es requerida." });
        }
        if (!BancoId || !bancoNombreTrim) {
            return res.status(400).json({ Message: "Debe seleccionar un Banco." });
        }
        if (!numeroTrim) {
            return res.status(400).json({ Message: "El Número de Cuenta es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Banco/Número actuales antes de modificarlos.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Numero], [BancoNombre] FROM [dbo].[CuentaBancoPersona] WHERE [Id] = @id`);
        const cuentaAnterior = actual.recordset[0];

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CuentaBancoPersonaService/ModificarBancoIdNombreYNumero", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id, ModifiedBy, BancoId, BancoNombre: bancoNombreTrim, Numero: numeroTrim })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CuentaBancoPersonaService/ModificarBancoIdNombreYNumero → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CuentaBancoPersonaService/ModificarBancoIdNombreYNumero → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "El servicio externo rechazó la solicitud." });
        }

        // El formulario manda Número y Banco juntos siempre (vienen precargados), así
        // que solo se incluye en la bitácora el que realmente cambió de valor.
        const antesCuenta = {};
        const despuesCuenta = {};
        if ((cuentaAnterior?.Numero || "") !== numeroTrim) {
            antesCuenta.Numero = cuentaAnterior?.Numero || "—";
            despuesCuenta.Numero = numeroTrim;
        }
        if ((cuentaAnterior?.BancoNombre || "") !== bancoNombreTrim) {
            antesCuenta.Banco = cuentaAnterior?.BancoNombre || "—";
            despuesCuenta.Banco = bancoNombreTrim;
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Modificó la Cuenta de Banco a "${numeroTrim}" (${bancoNombreTrim})`,
            referencia: Id,
            antes: antesCuenta,
            despues: despuesCuenta
        });

        return res.status(200).json({ Message: "Cuenta de Banco modificada con éxito" });

    } catch (error) {
        console.error("Error en modificarCuentaBancoNumero:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/modificarCuentaBancoTipoPersonaDestino', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, TipoPersonaDestinoKey, ModifiedBy } = req.body;
        const tipoPersonaDestino = TIPO_PERSONA_DESTINO_CUENTA_BANCO[TipoPersonaDestinoKey];

        if (!Id) {
            return res.status(400).json({ Message: "La Cuenta de Banco es requerida." });
        }
        if (!tipoPersonaDestino) {
            return res.status(400).json({ Message: "Debe indicar si es Proveedor o Cliente." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Tipo Persona Destino actual antes de modificarlo.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [TipoPersonaDestino] FROM [dbo].[CuentaBancoPersona] WHERE [Id] = @id`);
        const tipoAnterior = Object.values(TIPO_PERSONA_DESTINO_CUENTA_BANCO)
            .find((t) => t.valorCreate === actual.recordset[0]?.TipoPersonaDestino);

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CuentaBancoPersonaService/ModificarTipoPersonaDestino", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id, ModifiedBy, TipoPersonaDestino: tipoPersonaDestino.valorModificar })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CuentaBancoPersonaService/ModificarTipoPersonaDestino → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CuentaBancoPersonaService/ModificarTipoPersonaDestino → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "El servicio externo rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: `Modificó el Tipo Persona Destino de la Cuenta de Banco a "${tipoPersonaDestino.label}"`,
            referencia: Id,
            antes: { TipoPersonaDestino: tipoAnterior?.label || "—" },
            despues: { TipoPersonaDestino: tipoPersonaDestino.label }
        });

        return res.status(200).json({ Message: "Tipo Persona Destino modificado con éxito" });

    } catch (error) {
        console.error("Error en modificarCuentaBancoTipoPersonaDestino:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/eliminarCuentaBancoPersona', requirePermission('cfo', 'crearProveedorCliente'), async (req, res) => {
    try {
        const { Id, ModifiedBy } = req.body;

        if (!Id) {
            return res.status(400).json({ Message: "La Cuenta de Banco es requerida." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }

        // Solo para la bitácora: el Banco/Número antes de eliminarla.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const actual = await poolPersonas.request()
            .input('id', sql.UniqueIdentifier, Id)
            .query(`SELECT [Numero], [BancoNombre] FROM [dbo].[CuentaBancoPersona] WHERE [Id] = @id`);
        const cuentaAnterior = actual.recordset[0];

        const resp = await fetch("https://personasapi.vesta-accelerate.com/api/CuentaBancoPersonaService/Delete", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id, ModifiedBy })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`CuentaBancoPersonaService/Delete → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`CuentaBancoPersonaService/Delete → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "El servicio externo rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearProveedorCliente",
            moduloLabel: "Crear Proveedor / Cliente",
            accion: "Eliminó una Cuenta de Banco",
            referencia: cuentaAnterior?.Numero || Id,
            antes: { Numero: cuentaAnterior?.Numero || "—", Banco: cuentaAnterior?.BancoNombre || "—" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Cuenta de Banco eliminada con éxito" });

    } catch (error) {
        console.error("Error en eliminarCuentaBancoPersona:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// --- Eliminar y Modificar Línea Material (CfoNetCore: LineaMaterialFlat / LineaMaterialVariable) ---
// Ambas cuelgan de SalesOrderDetalle → SalesOrder, así que sin una SalesOrder ya creada para la
// Referencia Operativa no hay nada que buscar (el usuario debe validar primero en la Matriz de
// Acción y en Habilitar SalesOrder).

const MONEDAS_LINEA_MATERIAL = { 340: "Lempiras (HNL)", 840: "Dólares (USD)", 558: "Córdobas (NIO)", 188: "Colones (CRC)", 320: "Quetzales (GTQ)" };
function monedaLineaMaterialLabel(value) {
    return MONEDAS_LINEA_MATERIAL[value] || (value != null ? String(value) : "—");
}

// Material Fijo y Material Variable son la misma clase de comando en la API externa
// (SalesOrderService+UpdateLineaMaterialFlat/Variable+Command: Id, Valor, Costo, Currency_Value,
// Observacion, ModifiedBy, IsSoftDeleted) — eliminar es la misma llamada que modificar, solo que
// con IsSoftDeleted:true, confirmado en el swagger de cfows.
const TIPOS_LINEA_MATERIAL = {
    fijo: { url: "https://cfows.azurewebsites.net/api/SalesOrder/UpdateLineaMaterialFlat", label: "Material Fijo" },
    variable: { url: "https://cfows.azurewebsites.net/api/SalesOrder/UpdateLineaMaterialVariable", label: "Material Variable" },
};

// Variante "List" de los mismos dos comandos: un solo ModifiedBy/Observacion compartido para
// todo el lote, más un arreglo con un {Id, IsSoftDeleted} por cada Línea — permite eliminar
// varias de una sola llamada en vez de una por una.
const TIPOS_LINEA_MATERIAL_LOTE = {
    fijo: { url: "https://cfows.azurewebsites.net/api/SalesOrder/UpdateLineaMaterialFlatList", label: "Material Fijo" },
    variable: { url: "https://cfows.azurewebsites.net/api/SalesOrder/UpdateLineaMaterialVariableList", label: "Material Variable" },
};

// Acepta una sola Referencia Operativa (referencia) o varias (referencias) -- cuando son
// varias, junta las Líneas de Material de todas sus SalesOrder en una sola lista, cada fila
// con su propia ReferenciaOperativa, para poder verlas/editarlas/eliminarlas juntas.
app.post('/lineasMaterialPorReferencia', requirePermission('cfo', 'eliminarModificarLineaMaterial'), async (req, res) => {
    try {
        const { referencia, referencias } = req.body;
        const listaReferencias = [...new Set((Array.isArray(referencias) ? referencias : (referencia ? [referencia] : []))
            .map((r) => String(r).trim()).filter(Boolean))];
        if (listaReferencias.length === 0) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        const permitidasAduana = await referenciasPermitidasPorAduana(req, listaReferencias);
        const referenciasFiltradas = permitidasAduana === null ? listaReferencias : listaReferencias.filter((r) => permitidasAduana.has(r));
        // Si el usuario está restringido y NINGUNA de las Referencias pedidas quedó dentro de
        // sus Aduanas, se avisa eso puntualmente -- sin esto, caía en el mensaje genérico de
        // "No existe SalesOrder" (con el flag NoExisteSalesOrder que el frontend usa para
        // mostrar los botones de Matriz de Acción/Habilitar SalesOrder, que no aplica aquí).
        if (permitidasAduana !== null && referenciasFiltradas.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const requestSo = pool.request();
        const parametrosSo = referenciasFiltradas.map((valor, i) => {
            const nombre = `ref${i}`;
            requestSo.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });
        const so = referenciasFiltradas.length === 0 ? { recordset: [] } : await requestSo.query(`
            SELECT [Id], [Status_Value], [ReferenciaOperativa]
            FROM [dbo].[SalesOrder]
            WHERE [ReferenciaOperativa] IN (${parametrosSo.join(", ")}) AND [IsSoftDeleted] = 0
        `);

        if (so.recordset.length === 0) {
            return res.status(404).json({
                Message: "No existe una SalesOrder creada para esta Referencia Operativa. Valide primero en la Matriz de Acción y en Habilitar SalesOrder.",
                NoExisteSalesOrder: true
            });
        }

        const referenciaPorSoId = {};
        for (const fila of so.recordset) referenciaPorSoId[fila.Id] = fila.ReferenciaOperativa;
        const salesOrderIds = so.recordset.map((f) => f.Id);

        const requestFijos = pool.request();
        const paramsFijos = salesOrderIds.map((id, i) => {
            const nombre = `so${i}`;
            requestFijos.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const fijos = await requestFijos.query(`
            SELECT LMF.[Id], LMF.[Descripcion], LMF.[MaterialErp], LMF.[Valor], LMF.[Costo], LMF.[Currency_Value], LMF.[Observacion], LMF.[CreatedDate], SD.[SalesOrderId]
            FROM [dbo].[LineaMaterialFlat] LMF
            JOIN [dbo].[SalesOrderDetalle] SD ON SD.[Id] = LMF.[SalesOrderDetalleId]
            JOIN [dbo].[SalesOrder] SO ON SO.[Id] = SD.[SalesOrderId]
            WHERE SD.[SalesOrderId] IN (${paramsFijos.join(", ")}) AND LMF.[IsSoftDeleted] = 0
            ORDER BY SO.[ReferenciaOperativa] ASC, LMF.[Descripcion] ASC
        `);

        const requestVariables = pool.request();
        const paramsVariables = salesOrderIds.map((id, i) => {
            const nombre = `so${i}`;
            requestVariables.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const variables = await requestVariables.query(`
            SELECT LV.[Id], LV.[Descripcion], LV.[MaterialErp], LV.[Valor], LV.[Costo], LV.[Currency_Value], LV.[Observacion], LV.[CreatedDate], SD.[SalesOrderId]
            FROM [dbo].[LineaMaterialVariable] LV
            JOIN [dbo].[SalesOrderDetalle] SD ON SD.[Id] = LV.[SalesOrderDetalleId]
            JOIN [dbo].[SalesOrder] SO ON SO.[Id] = SD.[SalesOrderId]
            WHERE SD.[SalesOrderId] IN (${paramsVariables.join(", ")}) AND LV.[IsSoftDeleted] = 0
            ORDER BY SO.[ReferenciaOperativa] ASC, LV.[Descripcion] ASC
        `);

        const conExtras = (filas) => filas.map((f) => ({
            ...f,
            MonedaLabel: monedaLineaMaterialLabel(f.Currency_Value),
            ReferenciaOperativa: referenciaPorSoId[f.SalesOrderId] || null,
        }));

        const referenciasEncontradas = new Set(so.recordset.map((f) => f.ReferenciaOperativa));
        const noEncontradas = listaReferencias.filter((r) => !referenciasEncontradas.has(r));

        return res.json({
            MaterialesFijos: conExtras(fijos.recordset),
            MaterialesVariables: conExtras(variables.recordset),
            NoEncontradas: noEncontradas,
        });

    } catch (error) {
        console.error("Error en lineasMaterialPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener Líneas de Material", Error: error.message });
    }
});

// Materiales Fijos/Variables que SÍ están configurados en la negociación (Componente) de esta
// Referencia Operativa, pero que no necesariamente están agregados todavía como Línea de
// Material del SalesOrder — son los candidatos que se pueden agregar con /agregarLineaMaterial.
// Solo se puede agregar un material si su MaterialFlatSegmento/MaterialVariableSegmento existe
// en la negociación; por eso se resuelven aparte del listado de líneas ya creadas.
app.post('/materialesDisponiblesPorReferencia', requirePermission('cfo', 'eliminarModificarLineaMaterial'), async (req, res) => {
    try {
        const { referencia } = req.body;
        const referenciaTrim = (referencia || "").trim();
        if (!referenciaTrim) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);

        // Mismo primer paso que /cuadrillaPorReferencia: resolver el Componente (y su Segmento,
        // el "Segmentos[0].Id" que exige AddLineaMaterial) de la negociación de esta referencia.
        const base = await pool.request()
            .input('referencia', sql.VarChar, referenciaTrim)
            .query(`
                SELECT TOP 1 SO.[Id] AS SalesOrderId, C.[Id] AS ComponenteId, C.[SegmentoId], C.[Descripcion] AS ComponenteDescripcion
                FROM [dbo].[SalesOrderDetalle] SD
                LEFT JOIN [dbo].[SalesOrder] SO ON SO.[Id] = SD.[SalesOrderId]
                LEFT JOIN [dbo].[Componente] C ON C.[Id] = SD.[ComponenteId]
                WHERE SO.[ReferenciaOperativa] = @referencia AND SO.[IsSoftDeleted] = 0
            `);

        const fila = base.recordset[0];
        if (!fila || !fila.ComponenteId) {
            return res.status(404).json({
                Message: "No existe una SalesOrder creada para esta Referencia Operativa. Valide primero en la Matriz de Acción y en Habilitar SalesOrder.",
                NoExisteSalesOrder: true
            });
        }

        const variables = await pool.request()
            .input('cid', sql.UniqueIdentifier, fila.ComponenteId)
            .input('soId', sql.UniqueIdentifier, fila.SalesOrderId)
            .query(`
                SELECT
                    MVV.[Id] AS MaterialVariableValorId,
                    MS.[Id] AS MaterialVariableSegmentoId,
                    MVV.[Valor],
                    MVV.[Costo],
                    MS.[CodigoErp],
                    MF.[Descripcion] AS NombreMaterial,
                    MS.[Currency_Value],
                    CASE WHEN EXISTS (
                        SELECT 1 FROM [dbo].[LineaMaterialVariable] LV
                        JOIN [dbo].[SalesOrderDetalle] SD2 ON SD2.[Id] = LV.[SalesOrderDetalleId]
                        WHERE SD2.[SalesOrderId] = @soId AND LV.[MaterialVariableValorId] = MVV.[Id] AND LV.[IsSoftDeleted] = 0
                    ) THEN 1 ELSE 0 END AS YaAgregado
                FROM [dbo].[MaterialVariableValor] MVV
                JOIN [dbo].[MaterialVariableSegmento] MS ON MS.[Id] = MVV.[MaterialVariableSegmentoId]
                JOIN [dbo].[MaterialVariable] MF ON MF.[Id] = MS.[MaterialVariableId]
                WHERE MVV.[ComponenteId] = @cid AND MVV.[IsSoftDeleted] = 0
                ORDER BY MF.[Descripcion] ASC
            `);

        const fijos = await pool.request()
            .input('cid', sql.UniqueIdentifier, fila.ComponenteId)
            .input('soId', sql.UniqueIdentifier, fila.SalesOrderId)
            .query(`
                SELECT
                    MFV.[Id] AS MaterialFlatValorId,
                    MS.[Id] AS MaterialFlatSegmentoId,
                    MFV.[Valor],
                    MFV.[Costo],
                    MS.[CodigoErp],
                    MF.[Descripcion] AS NombreMaterial,
                    MS.[Currency_Value],
                    CASE WHEN EXISTS (
                        SELECT 1 FROM [dbo].[LineaMaterialFlat] LF
                        JOIN [dbo].[SalesOrderDetalle] SD2 ON SD2.[Id] = LF.[SalesOrderDetalleId]
                        WHERE SD2.[SalesOrderId] = @soId AND LF.[MaterialFlatValorId] = MFV.[Id] AND LF.[IsSoftDeleted] = 0
                    ) THEN 1 ELSE 0 END AS YaAgregado
                FROM [dbo].[MaterialFlatValor] MFV
                JOIN [dbo].[MaterialFlatSegmento] MS ON MS.[Id] = MFV.[MaterialFlatSegmentoId]
                JOIN [dbo].[MaterialFlat] MF ON MF.[Id] = MS.[MaterialFlatId]
                WHERE MFV.[ComponenteId] = @cid AND MFV.[IsSoftDeleted] = 0
                ORDER BY MF.[Descripcion] ASC
            `);

        const conMoneda = (filas) => filas.map((f) => ({ ...f, MonedaLabel: monedaLineaMaterialLabel(f.Currency_Value), YaAgregado: !!f.YaAgregado }));

        return res.json({
            SalesOrderId: fila.SalesOrderId,
            SegmentoId: fila.SegmentoId,
            ComponenteDescripcion: fila.ComponenteDescripcion,
            MaterialesFijosDisponibles: conMoneda(fijos.recordset),
            MaterialesVariablesDisponibles: conMoneda(variables.recordset),
        });

    } catch (error) {
        console.error("Error en materialesDisponiblesPorReferencia:", error);
        return res.status(500).json({ Message: "Error al obtener materiales disponibles", Error: error.message });
    }
});

app.post('/agregarLineaMaterial', requirePermission('cfo', 'eliminarModificarLineaMaterial'), async (req, res) => {
    try {
        const { ReferenciaOperativa, SegmentoId, MaterialFlatSegmentoIds, MaterialVariableSegmentoIds, CreatedBy } = req.body;
        const referenciaTrim = (ReferenciaOperativa || "").trim();
        const flatIds = Array.isArray(MaterialFlatSegmentoIds) ? MaterialFlatSegmentoIds.filter(Boolean) : [];
        const variableIds = Array.isArray(MaterialVariableSegmentoIds) ? MaterialVariableSegmentoIds.filter(Boolean) : [];

        if (!referenciaTrim) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!SegmentoId) {
            return res.status(400).json({ Message: "Falta el Segmento de la negociación (vuelva a buscar la Referencia Operativa)." });
        }
        if (flatIds.length === 0 && variableIds.length === 0) {
            return res.status(400).json({ Message: "Debe seleccionar al menos un material para agregar." });
        }
        if (!CreatedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });
        }
        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        // Un mismo Segmento puede llevar materiales Fijos y Variables mezclados en la misma
        // llamada (confirmado en el swagger de cfows: CommandSegmento acepta ambos arreglos).
        const segmento = { Id: SegmentoId };
        if (flatIds.length > 0) segmento.MaterialFlatSegmentoIds = flatIds;
        if (variableIds.length > 0) segmento.MaterialVariableSegmentos = variableIds.map((id) => ({ Id: id, Parametro: 1 }));

        const body = {
            ReferenciaOperativa: referenciaTrim,
            Tipo: 1,
            CreatedBy,
            Segmentos: [segmento]
        };

        const resp = await fetch("https://cfows.azurewebsites.net/api/SalesOrder/AddLineaMaterial", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`SalesOrder/AddLineaMaterial → HTTP ${resp.status} para ${referenciaTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`SalesOrder/AddLineaMaterial → ${referenciaTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        // Solo para la bitácora: el nombre de cada Material agregado, en vez de solo el conteo
        // (los Ids de Segmento no dicen nada al leer el reporte después).
        let nombresFlat = [];
        let nombresVariable = [];
        try {
            const poolNombres = await conexion(BasesDeDatos.CfoNetCore);
            if (flatIds.length > 0) {
                const reqFlat = poolNombres.request();
                flatIds.forEach((id, i) => reqFlat.input(`f${i}`, sql.UniqueIdentifier, id));
                const resFlat = await reqFlat.query(`
                    SELECT MF.[Descripcion]
                    FROM [dbo].[MaterialFlatSegmento] MS
                    JOIN [dbo].[MaterialFlat] MF ON MF.[Id] = MS.[MaterialFlatId]
                    WHERE MS.[Id] IN (${flatIds.map((_, i) => `@f${i}`).join(", ")})
                `);
                nombresFlat = resFlat.recordset.map((r) => r.Descripcion);
            }
            if (variableIds.length > 0) {
                const reqVar = poolNombres.request();
                variableIds.forEach((id, i) => reqVar.input(`v${i}`, sql.UniqueIdentifier, id));
                const resVar = await reqVar.query(`
                    SELECT MF.[Descripcion]
                    FROM [dbo].[MaterialVariableSegmento] MS
                    JOIN [dbo].[MaterialVariable] MF ON MF.[Id] = MS.[MaterialVariableId]
                    WHERE MS.[Id] IN (${variableIds.map((_, i) => `@v${i}`).join(", ")})
                `);
                nombresVariable = resVar.recordset.map((r) => r.Descripcion);
            }
        } catch {
            // Si falla, la bitácora solo se queda sin los nombres; no se interrumpe la respuesta.
        }
        const nombresTodos = [...nombresFlat, ...nombresVariable];

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "eliminarModificarLineaMaterial",
            moduloLabel: "Eliminar y Modificar Línea Material",
            accion: `Agregó ${flatIds.length + variableIds.length} material(es) (${flatIds.length} fijo(s), ${variableIds.length} variable(s)): ${nombresTodos.join(", ") || "sin nombre disponible"}`,
            referencia: referenciaTrim,
            despues: { Materiales: nombresTodos.join(", ") || "—" }
        });

        return res.status(200).json({ Message: "Material(es) agregado(s) con éxito", Data: data });

    } catch (error) {
        console.error("Error en agregarLineaMaterial:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/modificarLineaMaterial', requirePermission('cfo', 'eliminarModificarLineaMaterial'), async (req, res) => {
    try {
        const { Tipo, Id, Valor, Costo, MonedaValue, ModifiedBy, Observacion } = req.body;
        const tipo = TIPOS_LINEA_MATERIAL[Tipo];

        if (!tipo) {
            return res.status(400).json({ Message: "Tipo de Línea de Material inválido." });
        }
        if (!Id) {
            return res.status(400).json({ Message: "La Línea de Material es requerida." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar la observación (motivo del cambio)." });
        }
        if (!(await lineaMaterialPermitidaPorAduana(req, Tipo, Id))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const body = { Id, ModifiedBy, Observacion: Observacion.trim(), IsSoftDeleted: false };
        if (Valor !== undefined && Valor !== null && Valor !== "") body.Valor = Number(Valor);
        if (Costo !== undefined && Costo !== null && Costo !== "") body.Costo = Number(Costo);
        if (MonedaValue !== undefined && MonedaValue !== null && MonedaValue !== "") body.Currency_Value = Number(MonedaValue);

        // Solo para la bitácora: Valor/Costo/Moneda actuales antes de modificarlos, y la
        // ReferenciaOperativa del Sales Order (la que se usa en el día a día), no el Id crudo.
        const tablaPorTipo = { fijo: "LineaMaterialFlat", variable: "LineaMaterialVariable" };
        let lineaAnterior = null;
        try {
            const poolAntes = await conexion(BasesDeDatos.CfoNetCore);
            const consultaAntes = await poolAntes.request()
                .input('id', sql.UniqueIdentifier, Id)
                .query(`
                    SELECT L.[Valor], L.[Costo], L.[Currency_Value], SO.[ReferenciaOperativa]
                    FROM [dbo].[${tablaPorTipo[Tipo]}] L
                    JOIN [dbo].[SalesOrderDetalle] SD ON SD.[Id] = L.[SalesOrderDetalleId]
                    JOIN [dbo].[SalesOrder] SO ON SO.[Id] = SD.[SalesOrderId]
                    WHERE L.[Id] = @id
                `);
            lineaAnterior = consultaAntes.recordset[0];
        } catch {
            // Si falla, la bitácora solo queda sin el "antes"; no se interrumpe la respuesta.
        }

        const resp = await fetch(tipo.url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`${tipo.url} (modificar) → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`${tipo.url} (modificar) → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        // El formulario manda Valor/Costo/Moneda siempre (son precargados con el valor
        // actual), así que no basta con ver si se mandó -- solo se incluye en la
        // bitácora el dato que de verdad cambió de valor.
        const antesLinea = {};
        const despuesLinea = {};
        if (body.Valor !== undefined && Number(lineaAnterior?.Valor) !== body.Valor) {
            antesLinea.Valor = lineaAnterior?.Valor ?? "—";
            despuesLinea.Valor = body.Valor;
        }
        if (body.Costo !== undefined && Number(lineaAnterior?.Costo) !== body.Costo) {
            antesLinea.Costo = lineaAnterior?.Costo ?? "—";
            despuesLinea.Costo = body.Costo;
        }
        if (body.Currency_Value !== undefined && Number(lineaAnterior?.Currency_Value) !== body.Currency_Value) {
            antesLinea.Moneda = monedaLineaMaterialLabel(lineaAnterior?.Currency_Value);
            despuesLinea.Moneda = monedaLineaMaterialLabel(body.Currency_Value);
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "eliminarModificarLineaMaterial",
            moduloLabel: "Eliminar y Modificar Línea Material",
            accion: `Modificó ${tipo.label}`,
            referencia: lineaAnterior?.ReferenciaOperativa || Id,
            motivo: Observacion,
            antes: antesLinea,
            despues: despuesLinea
        });

        return res.status(200).json({ Message: `${tipo.label} modificado con éxito`, Data: data });

    } catch (error) {
        console.error("Error en modificarLineaMaterial:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

app.post('/eliminarLineaMaterial', requirePermission('cfo', 'eliminarModificarLineaMaterial'), async (req, res) => {
    try {
        const { Tipo, Id, ModifiedBy, Observacion } = req.body;
        const tipo = TIPOS_LINEA_MATERIAL[Tipo];

        if (!tipo) {
            return res.status(400).json({ Message: "Tipo de Línea de Material inválido." });
        }
        if (!Id) {
            return res.status(400).json({ Message: "La Línea de Material es requerida." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar la observación (motivo de la eliminación)." });
        }
        if (!(await lineaMaterialPermitidaPorAduana(req, Tipo, Id))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        // Solo para la bitácora: la Descripción de la Línea antes de eliminarla.
        const tablaPorTipo = { fijo: "LineaMaterialFlat", variable: "LineaMaterialVariable" };
        let descripcionAnterior = null;
        try {
            const poolAntes = await conexion(BasesDeDatos.CfoNetCore);
            const consultaAntes = await poolAntes.request()
                .input('id', sql.UniqueIdentifier, Id)
                .query(`SELECT [Descripcion] FROM [dbo].[${tablaPorTipo[Tipo]}] WHERE [Id] = @id`);
            descripcionAnterior = consultaAntes.recordset[0]?.Descripcion;
        } catch {
            // Si falla, la bitácora solo queda sin la descripción; no se interrumpe la respuesta.
        }

        const resp = await fetch(tipo.url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ Id, ModifiedBy, Observacion: Observacion.trim(), IsSoftDeleted: true })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`${tipo.url} (eliminar) → HTTP ${resp.status} para ${Id}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`${tipo.url} (eliminar) → ${Id}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "eliminarModificarLineaMaterial",
            moduloLabel: "Eliminar y Modificar Línea Material",
            accion: `Eliminó ${tipo.label}`,
            referencia: descripcionAnterior || Id,
            motivo: Observacion,
            antes: { Estado: "Activo" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: `${tipo.label} eliminado con éxito`, Data: data });

    } catch (error) {
        console.error("Error en eliminarLineaMaterial:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Elimina varias Líneas de Material del mismo tipo (todas Fijas o todas Variables) de una sola
// vez, con un único motivo compartido para todo el lote.
// Azure rechaza el lote completo si se mandan más de 50 líneas de una vez ("Favor enviar
// máximo 50 lineas", confirmado en producción con un lote de 54) -- se reparte en llamadas
// de a lo sumo este tamaño en vez de fallar entero cuando el usuario selecciona más de 50.
const LIMITE_LOTE_LINEA_MATERIAL = 50;
function dividirEnLotes(arr, tam) {
    const lotes = [];
    for (let i = 0; i < arr.length; i += tam) lotes.push(arr.slice(i, i + tam));
    return lotes;
}

app.post('/eliminarLineasMaterial', requirePermission('cfo', 'eliminarModificarLineaMaterial'), async (req, res) => {
    try {
        const { Tipo, Ids, ModifiedBy, Observacion } = req.body;
        const tipo = TIPOS_LINEA_MATERIAL_LOTE[Tipo];
        const idsLista = Array.isArray(Ids) ? Ids.filter(Boolean) : [];

        if (!tipo) {
            return res.status(400).json({ Message: "Tipo de Línea de Material inválido." });
        }
        if (idsLista.length === 0) {
            return res.status(400).json({ Message: "Debe seleccionar al menos una Línea de Material." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar la observación (motivo de la eliminación)." });
        }

        // Azure rechaza con "No existen los lineaMaterial..." cualquier Id que ya esté
        // IsSoftDeleted=1 de su lado -- pasa cuando la pantalla todavía muestra una línea que
        // ya se eliminó en un intento anterior (ej. el primer lote de una división por 50 sí
        // se aplicó, pero la pantalla no se refrescó). Se filtran aparte ANTES de llamar a
        // Azure: esas ya están eliminadas de verdad, así que se reportan como tal sin
        // intentar eliminarlas de nuevo (evita el error y limpia la vista igual).
        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const tablaPorTipo = { fijo: "LineaMaterialFlat", variable: "LineaMaterialVariable" };
        const requestEstado = pool.request();
        const paramsEstado = idsLista.map((id, i) => {
            const nombre = `id${i}`;
            requestEstado.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const estadoActual = await requestEstado.query(`
            SELECT LM.[Id], LM.[IsSoftDeleted], SO.[ReferenciaOperativa]
            FROM [dbo].[${tablaPorTipo[Tipo]}] LM
            JOIN [dbo].[SalesOrderDetalle] SD ON SD.[Id] = LM.[SalesOrderDetalleId]
            JOIN [dbo].[SalesOrder] SO ON SO.[Id] = SD.[SalesOrderId]
            WHERE LM.[Id] IN (${paramsEstado.join(", ")})
        `);
        const yaEliminadoPorId = {};
        for (const fila of estadoActual.recordset) yaEliminadoPorId[String(fila.Id).toUpperCase()] = !!fila.IsSoftDeleted;

        // Si el usuario está restringido, cualquier Id de otra Aduana no debe pasar
        // silenciosamente como "ya eliminado" -- se rechaza la operación entera para no dejar
        // pasar un intento de tocar algo fuera de su alcance.
        const permitidasAduana = await referenciasPermitidasPorAduana(req, estadoActual.recordset.map((f) => f.ReferenciaOperativa));
        if (permitidasAduana !== null) {
            const idsPermitidos = new Set(
                estadoActual.recordset
                    .filter((f) => permitidasAduana.has(f.ReferenciaOperativa))
                    .map((f) => String(f.Id).toUpperCase())
            );
            const idsFueraDeAlcance = idsLista.filter((id) => !idsPermitidos.has(id.toUpperCase()));
            if (idsFueraDeAlcance.length > 0) {
                return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
            }
        }

        const idsYaEliminados = idsLista.filter((id) => yaEliminadoPorId[id.toUpperCase()] === true);
        const idsPorEliminar = idsLista.filter((id) => yaEliminadoPorId[id.toUpperCase()] !== true);

        const lotes = dividirEnLotes(idsPorEliminar, LIMITE_LOTE_LINEA_MATERIAL);
        const idsEliminados = [...idsYaEliminados];
        let ultimoError = null;

        for (const lote of lotes) {
            const body = {
                ModifiedBy,
                Observacion: Observacion.trim(),
                List: lote.map((id) => ({ Id: id, IsSoftDeleted: true }))
            };

            const resp = await fetch(tipo.url, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(body)
            });

            if (!resp.ok) {
                const errData = await resp.text();
                console.error(`${tipo.url} (eliminar lote) → HTTP ${resp.status} para ${lote.length} líneas:`, errData, "Ids:", JSON.stringify(lote));
                ultimoError = errData;
                break;
            }

            const data = await resp.json().catch(() => null);
            console.log(`${tipo.url} (eliminar lote) → ${lote.length} líneas:`, JSON.stringify(data));

            if (data?.IsValid === false) {
                ultimoError = mensajeDeAzure(data) || "Azure rechazó la solicitud.";
                break;
            }

            idsEliminados.push(...lote);
        }

        const idsEliminadosAhora = idsEliminados.filter((id) => !idsYaEliminados.includes(id));
        if (idsEliminadosAhora.length > 0) {
            registrarActividad({
                usuarioId: req.user.id,
                usuarioNombre: req.user.nombreCompleto,
                areaKey: "cfo",
                areaLabel: "CFO",
                moduloKey: "eliminarModificarLineaMaterial",
                moduloLabel: "Eliminar y Modificar Línea Material",
                accion: `Eliminó ${idsEliminadosAhora.length} ${tipo.label}(s) en lote`,
                referencia: idsEliminadosAhora.join(", "),
                motivo: Observacion,
                antes: { Estado: "Activo" },
                despues: { Estado: "Eliminado" }
            });
        }

        const notaYaEliminados = idsYaEliminados.length > 0
            ? ` (${idsYaEliminados.length} ya estaban eliminadas de un intento anterior)`
            : "";

        // Nada se eliminó (ni ahora ni antes): error real, se reporta como tal.
        if (idsEliminados.length === 0 && ultimoError) {
            return res.status(400).json({ Message: "Error al comunicarse con el servicio externo", Detail: ultimoError });
        }

        // Algunas líneas sí se eliminaron antes de que un lote posterior fallara -- se reporta
        // como éxito parcial (200) en vez de error, para que el frontend sí refleje lo que ya
        // se aplicó en vez de dejar la pantalla como si nada hubiera pasado.
        if (ultimoError) {
            return res.status(200).json({
                Message: `Se eliminaron ${idsEliminados.length} de ${idsLista.length} línea(s)${notaYaEliminados}; el resto falló: ${typeof ultimoError === "string" ? ultimoError : JSON.stringify(ultimoError)}`,
                IdsEliminados: idsEliminados,
                Completo: false
            });
        }

        return res.status(200).json({
            Message: `${idsEliminados.length} ${tipo.label}(s) eliminado(s) con éxito${notaYaEliminados}`,
            IdsEliminados: idsEliminados,
            Completo: true
        });

    } catch (error) {
        console.error("Error en eliminarLineasMaterial:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// --- Crear Documentos (después de Facturación): Provisionales / Fiscales / Internos ---
// Un solo módulo con varias secciones, construidas una a la vez. Esta primera parte es
// Documentos Provisionales (api/DocumentoProvisional/CreateMany).

// Por ahora estos documentos solo se manejan para Honduras y Guatemala (División confirmada
// como "9095" para ambas); el resto de países se habilita cuando el negocio confirme su
// propia División — no se debe adivinar ese valor, causaría un documento mal enrutado.
const PAISES_DOCUMENTO_POST_FACTURACION = {
    honduras: { paisId: PAISES_PROVEEDOR_CLIENTE.honduras.id, tenantId: TENANTS_PROVEEDOR_CFO.honduras.id, division: "9095", label: "Honduras" },
    guatemala: { paisId: PAISES_PROVEEDOR_CLIENTE.guatemala.id, tenantId: TENANTS_PROVEEDOR_CFO.guatemala.id, division: "9095", label: "Guatemala" },
};

const MONEDAS_DOCUMENTO_POST_FACTURACION = { 340: "Lempiras (HNL)", 840: "Dólares (USD)", 558: "Córdobas (NIO)", 188: "Colones (CRC)", 320: "Quetzales (GTQ)" };

const DUENOS_DOCUMENTO = { 1: "Vesta", 2: "Cliente" };

app.post('/docProvisionalBuscarProveedores', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const nombreTrim = (req.body.nombre || "").trim();
        if (!nombreTrim) {
            return res.status(400).json({ Message: "Ingrese un nombre para buscar." });
        }
        // Antes se filtraba por Persona.Discriminator = 'PersonaJuridicaProveedor', pero eso
        // depende de un dato de Personas que no siempre está bien etiquetado -- hay Personas
        // que SÍ tienen un Proveedor real creado en CFO (dbo.Proveedor) aunque en Personas no
        // traigan ese Discriminator. Por eso ahora se busca por nombre en Personas (sin filtrar
        // por Discriminator, igual que documentosPostFacturacionBuscarPersonas) y luego se
        // cruza contra CFO para quedarse solo con los que de verdad son Proveedor ahí -- CFO
        // manda sobre esa clasificación, no la etiqueta de Personas.
        const poolPersonas = await conexion(BasesDeDatos.Personas);
        const candidatos = await poolPersonas.request()
            .input('nombre', sql.VarChar, `%${nombreTrim}%`)
            .query(`
                SELECT TOP 100 Id AS PersonaId, Nombre, IdFiscal
                FROM [dbo].[Persona]
                WHERE IsSoftDeleted = 0
                  AND Nombre LIKE @nombre
                ORDER BY Nombre
            `);
        if (candidatos.recordset.length === 0) {
            return res.json([]);
        }

        const poolCfo = await conexion(BasesDeDatos.CfoNetCore);
        const requestCfo = poolCfo.request();
        const parametros = candidatos.recordset.map((c, i) => {
            const nombreParam = `p${i}`;
            requestCfo.input(nombreParam, sql.UniqueIdentifier, c.PersonaId);
            return `@${nombreParam}`;
        });
        const proveedoresCfo = await requestCfo.query(`
            SELECT DISTINCT PersonaId
            FROM [dbo].[Proveedor]
            WHERE IsSoftDeleted = 0 AND PersonaId IN (${parametros.join(", ")})
        `);
        const idsConProveedorCfo = new Set(proveedoresCfo.recordset.map((p) => String(p.PersonaId).toUpperCase()));

        const resultado = candidatos.recordset
            .filter((c) => idsConProveedorCfo.has(String(c.PersonaId).toUpperCase()))
            .slice(0, 15);
        return res.json(resultado);
    } catch (error) {
        console.error("Error en docProvisionalBuscarProveedores:", error);
        return res.status(500).json({ Message: "Error al buscar Proveedores", Error: error.message });
    }
});

// Búsqueda de Persona SIN filtrar por Discriminator (a diferencia de docProvisionalBuscarProveedores,
// aquí puede ser cualquier persona, no solo un Proveedor): para elegir a nombre de quién debe
// aparecer en pantalla el Documento (CreatedBy / SolicitanteDocumentoId), que no siempre es
// quien está autorizando la acción en BAC-EX. Mismo query que especieFiscalBuscarPersonas.
app.post('/documentosPostFacturacionBuscarPersonas', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const nombreTrim = (req.body.nombre || "").trim();
        if (!nombreTrim) {
            return res.status(400).json({ Message: "Ingrese un nombre para buscar." });
        }
        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('nombre', sql.VarChar, `%${nombreTrim}%`)
            .query(`
                SELECT TOP 15
                    Id AS PersonaId,
                    CASE
                        WHEN Apellido IS NOT NULL AND LTRIM(RTRIM(Apellido)) <> ''
                             AND CHARINDEX(UPPER(LTRIM(RTRIM(Apellido))), UPPER(Nombre)) = 0
                        THEN Nombre + ' ' + Apellido
                        ELSE Nombre
                    END AS Nombre,
                    IdFiscal
                FROM [dbo].[Persona]
                WHERE IsSoftDeleted = 0
                  AND Nombre LIKE @nombre
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en documentosPostFacturacionBuscarPersonas:", error);
        return res.status(500).json({ Message: "Error al buscar Personas", Error: error.message });
    }
});

// Resuelve el Cliente (dbo.Cliente en CFO) de una Referencia Operativa: primero se busca en
// HojaDeRuta (su ClienteId ahí ES directamente el PersonaId real — confirmado contra datos
// reales, no hace falta cruzar por nombre) y luego se busca la fila de CFO para ese
// PersonaId + el Tenant del País elegido (el Id propio de dbo.Cliente NO es igual al
// PersonaId de forma confiable, se probó contra la tabla real: solo coincide en un % de
// los casos, así que siempre hay que resolverlo con esta consulta).
async function resolverClienteCfoPorReferencia(referencia, tenantId) {
    const poolHr = await conexion(BasesDeDatos.HojaDeRuta);
    const hr = await poolHr.request()
        .input('referencia', sql.VarChar, referencia)
        .query(`SELECT TOP 1 ClienteId, ClienteDescripcion FROM HojaRuta WHERE NumeroHojaRuta = @referencia`);
    const filaHr = hr.recordset[0];
    if (!filaHr || !filaHr.ClienteId) {
        return { error: "No existe Hoja de Ruta para esta Referencia Operativa.", NoExisteHojaRuta: true };
    }
    const poolCfo = await conexion(BasesDeDatos.CfoNetCore);
    const cliente = await poolCfo.request()
        .input('personaId', sql.UniqueIdentifier, filaHr.ClienteId)
        .input('tenantId', sql.UniqueIdentifier, tenantId)
        .query(`SELECT TOP 1 Id FROM [dbo].[Cliente] WHERE PersonaId = @personaId AND TenantId = @tenantId AND IsSoftDeleted = 0`);
    if (!cliente.recordset[0]) {
        return {
            error: `El Cliente "${filaHr.ClienteDescripcion}" no está creado en CFO para este País. Créelo primero en Crear Proveedor/Cliente.`,
            NoExisteClienteCfo: true,
            ClienteDescripcion: filaHr.ClienteDescripcion
        };
    }
    return { ClienteId: cliente.recordset[0].Id, ClienteDescripcion: filaHr.ClienteDescripcion };
}

app.post('/docProvisionalClientePorReferencia', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const { referencia, paisKey } = req.body;
        const referenciaTrim = (referencia || "").trim();
        const pais = PAISES_DOCUMENTO_POST_FACTURACION[paisKey];
        if (!referenciaTrim) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!pais) {
            return res.status(400).json({ Message: "Seleccione un País válido." });
        }
        const resultado = await resolverClienteCfoPorReferencia(referenciaTrim, pais.tenantId);
        if (resultado.error) {
            return res.status(404).json(resultado);
        }
        return res.json(resultado);
    } catch (error) {
        console.error("Error en docProvisionalClientePorReferencia:", error);
        return res.status(500).json({ Message: "Error al resolver el Cliente de la Referencia Operativa", Error: error.message });
    }
});

// Resuelve el Proveedor (dbo.Proveedor en CFO) de una Persona + Tenant (mismo motivo que
// resolverClienteCfoPorReferencia: el Id de dbo.Proveedor no es igual al PersonaId de forma
// confiable), y trae la lista de Materiales que ese Proveedor ya tiene agregados en CFO.
async function resolverProveedorCfoPorPersona(proveedorPersonaId, tenantId) {
    const poolCfo = await conexion(BasesDeDatos.CfoNetCore);
    const proveedor = await poolCfo.request()
        .input('personaId', sql.UniqueIdentifier, proveedorPersonaId)
        .input('tenantId', sql.UniqueIdentifier, tenantId)
        .query(`SELECT TOP 1 Id FROM [dbo].[Proveedor] WHERE PersonaId = @personaId AND TenantId = @tenantId AND IsSoftDeleted = 0`);
    const filaProveedor = proveedor.recordset[0];
    if (!filaProveedor) {
        return { error: "Este Proveedor no está creado en CFO para el País seleccionado. Créelo primero en Crear Proveedor/Cliente.", NoExisteProveedorCfo: true };
    }
    const materiales = await poolCfo.request()
        .input('proveedorId', sql.UniqueIdentifier, filaProveedor.Id)
        .query(`
            SELECT Id, Descripcion, CodigoMaterial
            FROM [dbo].[MaterialProveedor]
            WHERE ProveedorId = @proveedorId AND IsSoftDeleted = 0
            ORDER BY Descripcion
        `);
    return { ProveedorId: filaProveedor.Id, Materiales: materiales.recordset };
}

app.post('/docProvisionalProveedorEnCfo', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const { proveedorPersonaId, paisKey } = req.body;
        const pais = PAISES_DOCUMENTO_POST_FACTURACION[paisKey];
        if (!proveedorPersonaId) {
            return res.status(400).json({ Message: "Seleccione un Proveedor." });
        }
        if (!pais) {
            return res.status(400).json({ Message: "Seleccione un País válido." });
        }
        const resultado = await resolverProveedorCfoPorPersona(proveedorPersonaId, pais.tenantId);
        if (resultado.error) {
            return res.status(404).json(resultado);
        }
        return res.json(resultado);
    } catch (error) {
        console.error("Error en docProvisionalProveedorEnCfo:", error);
        return res.status(500).json({ Message: "Error al resolver el Proveedor en CFO", Error: error.message });
    }
});

app.post('/crearDocumentoProvisionalPostFacturacion', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const {
            ReferenciaOperativa, PaisKey, Moneda, Observacion, DuenoDocumento,
            ProveedorPersonaId, MaterialProveedorId, Cantidad, PrecioVenta, Impuesto, CreatedBy
        } = req.body;

        const referenciaTrim = (ReferenciaOperativa || "").trim();
        const observacionTrim = (Observacion || "").trim();
        const pais = PAISES_DOCUMENTO_POST_FACTURACION[PaisKey];
        const cantidadNum = Number(Cantidad);
        const precioVentaNum = Number(PrecioVenta);
        const impuestoNum = Number(Impuesto);

        if (!referenciaTrim) return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        if (!pais) return res.status(400).json({ Message: "Seleccione un País válido." });
        if (!MONEDAS_DOCUMENTO_POST_FACTURACION[Moneda]) return res.status(400).json({ Message: "Seleccione una Moneda válida." });
        if (!observacionTrim) return res.status(400).json({ Message: "La Observación es requerida." });
        if (!DUENOS_DOCUMENTO[DuenoDocumento]) return res.status(400).json({ Message: "Seleccione el Dueño del Documento." });
        if (!ProveedorPersonaId) return res.status(400).json({ Message: "Seleccione un Proveedor." });
        if (!MaterialProveedorId) return res.status(400).json({ Message: "Seleccione un Material." });
        if (!Number.isInteger(cantidadNum) || cantidadNum < 1 || cantidadNum > 10) {
            return res.status(400).json({ Message: "La Cantidad debe ser un número entero entre 1 y 10." });
        }
        if (!Number.isFinite(precioVentaNum) || precioVentaNum < 0) return res.status(400).json({ Message: "El Precio de Venta debe ser un número válido." });
        if (!Number.isFinite(impuestoNum) || impuestoNum < 0) return res.status(400).json({ Message: "El Impuesto debe ser un número válido." });
        if (!CreatedBy) return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });

        // Se vuelve a resolver Cliente y Proveedor (no se confía en lo que ya se resolvió en
        // pantalla) por si algo cambió entre que se buscó y que se dio "Crear".
        const [datosCliente, datosProveedor] = await Promise.all([
            resolverClienteCfoPorReferencia(referenciaTrim, pais.tenantId),
            resolverProveedorCfoPorPersona(ProveedorPersonaId, pais.tenantId)
        ]);
        if (datosCliente.error) return res.status(404).json(datosCliente);
        if (datosProveedor.error) return res.status(404).json(datosProveedor);

        const materialValido = datosProveedor.Materiales.some((m) => String(m.Id).toUpperCase() === String(MaterialProveedorId).toUpperCase());
        if (!materialValido) {
            return res.status(400).json({ Message: "El Material seleccionado no pertenece a este Proveedor. Vuelva a seleccionarlo." });
        }

        const total = Math.round((precioVentaNum + impuestoNum) * 100) / 100;

        const resp = await fetch("https://cfows.azurewebsites.net/api/DocumentoProvisional/CreateMany", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                DocumentoProvisionales: [{
                    ReferenciaOperativa: referenciaTrim,
                    Moneda: Number(Moneda),
                    Observacion: observacionTrim,
                    PaisId: pais.paisId,
                    DueñoDocumento: Number(DuenoDocumento),
                    Division: pais.division,
                    // El API espera aquí el Id crudo de la Persona (Personas.dbo.Persona.Id), no
                    // el Id interno de CfoNetCore.dbo.Proveedor -- mismo caso confirmado en
                    // MaterialProveedor/Create: mandar el Id de Proveedor en CFO da "No existe
                    // proveedor" aunque el Proveedor sí exista para ese Tenant.
                    ProveedorId: ProveedorPersonaId,
                    ClienteId: datosCliente.ClienteId,
                    CreatedBy,
                    DocumentoProvisionalDetalles: [{
                        Cantidad: cantidadNum,
                        PrecioVenta: precioVentaNum,
                        Impuesto: impuestoNum,
                        Total: total,
                        MaterialProveedorId
                    }],
                    TenantId: pais.tenantId
                }],
                ContextoId: pais.tenantId,
                SolicitanteDocumentoId: CreatedBy
            })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`DocumentoProvisional/CreateMany → HTTP ${resp.status} para ${referenciaTrim}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`DocumentoProvisional/CreateMany → ${referenciaTrim}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearDocumentosPostFacturacion",
            moduloLabel: "Crear Documentos (Post Facturación)",
            accion: `Creó Documento Provisional (${pais.label})`,
            referencia: referenciaTrim,
            despues: { Cantidad: cantidadNum, "Precio Venta": precioVentaNum, Impuesto: impuestoNum, Total: total }
        });

        return res.status(200).json({ Message: "Documento Provisional creado con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearDocumentoProvisionalPostFacturacion:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Segunda parte del módulo: Documentos Fiscales (api/DocumentoFiscal/CreateMany). Mismo
// Cliente/Proveedor/País/Tenant que Provisionales (mismas funciones resolverClienteCfoPorReferencia
// / resolverProveedorCfoPorPersona); lo que cambia es el endpoint externo, el nombre del arreglo
// de detalle (DocumentoFiscalDetalles) y los campos propios de Fiscal: FechaEmision,
// FechaVencimiento y NumeroDocumentoFiscal (obligatorios) y CAI (opcional — no todos los
// documentos fiscales tienen CAI asignado).
app.post('/crearDocumentoFiscalPostFacturacion', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const {
            ReferenciaOperativa, PaisKey, Moneda, Observacion, DuenoDocumento,
            ProveedorPersonaId, MaterialProveedorId, Cantidad, PrecioVenta, Impuesto,
            FechaEmision, FechaVencimiento, CAI, NumeroDocumentoFiscal, CreatedBy
        } = req.body;

        const referenciaTrim = (ReferenciaOperativa || "").trim();
        const observacionTrim = (Observacion || "").trim();
        const caiTrim = (CAI || "").trim();
        const numeroDocumentoFiscalTrim = (NumeroDocumentoFiscal || "").trim();
        const pais = PAISES_DOCUMENTO_POST_FACTURACION[PaisKey];
        const cantidadNum = Number(Cantidad);
        const precioVentaNum = Number(PrecioVenta);
        const impuestoNum = Number(Impuesto);

        if (!referenciaTrim) return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        if (!pais) return res.status(400).json({ Message: "Seleccione un País válido." });
        if (!MONEDAS_DOCUMENTO_POST_FACTURACION[Moneda]) return res.status(400).json({ Message: "Seleccione una Moneda válida." });
        if (!observacionTrim) return res.status(400).json({ Message: "La Observación es requerida." });
        if (!DUENOS_DOCUMENTO[DuenoDocumento]) return res.status(400).json({ Message: "Seleccione el Dueño del Documento." });
        if (!ProveedorPersonaId) return res.status(400).json({ Message: "Seleccione un Proveedor." });
        if (!MaterialProveedorId) return res.status(400).json({ Message: "Seleccione un Material." });
        if (!Number.isInteger(cantidadNum) || cantidadNum < 1 || cantidadNum > 10) {
            return res.status(400).json({ Message: "La Cantidad debe ser un número entero entre 1 y 10." });
        }
        if (!Number.isFinite(precioVentaNum) || precioVentaNum < 0) return res.status(400).json({ Message: "El Precio de Venta debe ser un número válido." });
        if (!Number.isFinite(impuestoNum) || impuestoNum < 0) return res.status(400).json({ Message: "El Impuesto debe ser un número válido." });
        if (!FechaEmision) return res.status(400).json({ Message: "La Fecha de Emisión es requerida." });
        if (!FechaVencimiento) return res.status(400).json({ Message: "La Fecha de Vencimiento es requerida." });
        if (!numeroDocumentoFiscalTrim) return res.status(400).json({ Message: "El Número de Documento Fiscal es requerido." });
        if (!CreatedBy) return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });

        // Se vuelve a resolver Cliente y Proveedor (no se confía en lo que ya se resolvió en
        // pantalla) por si algo cambió entre que se buscó y que se dio "Crear".
        const [datosCliente, datosProveedor] = await Promise.all([
            resolverClienteCfoPorReferencia(referenciaTrim, pais.tenantId),
            resolverProveedorCfoPorPersona(ProveedorPersonaId, pais.tenantId)
        ]);
        if (datosCliente.error) return res.status(404).json(datosCliente);
        if (datosProveedor.error) return res.status(404).json(datosProveedor);

        const materialValido = datosProveedor.Materiales.some((m) => String(m.Id).toUpperCase() === String(MaterialProveedorId).toUpperCase());
        if (!materialValido) {
            return res.status(400).json({ Message: "El Material seleccionado no pertenece a este Proveedor. Vuelva a seleccionarlo." });
        }

        const total = Math.round((precioVentaNum + impuestoNum) * 100) / 100;

        const resp = await fetch("https://cfows.azurewebsites.net/api/DocumentoFiscal/CreateMany", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                Documentos: [{
                    ReferenciaOperativa: referenciaTrim,
                    Moneda: Number(Moneda),
                    Observacion: observacionTrim,
                    PaisId: pais.paisId,
                    DueñoDocumento: Number(DuenoDocumento),
                    Division: pais.division,
                    // Ver nota en DocumentoProvisional/CreateMany: el API espera el Id crudo de
                    // Personas.dbo.Persona, no el Id interno de CfoNetCore.dbo.Proveedor.
                    ProveedorId: ProveedorPersonaId,
                    ClienteId: datosCliente.ClienteId,
                    CreatedBy,
                    DocumentoFiscalDetalles: [{
                        Cantidad: cantidadNum,
                        PrecioVenta: precioVentaNum,
                        Impuesto: impuestoNum,
                        Total: total,
                        MaterialProveedorId
                    }],
                    FechaEmision,
                    FechaVencimiento,
                    TenantId: pais.tenantId,
                    CAI: caiTrim || null,
                    NumeroDocumentoFiscal: numeroDocumentoFiscalTrim
                }],
                ContextoId: pais.tenantId,
                SolicitanteDocumentoId: CreatedBy
            })
        });

        // A diferencia de los demás endpoints de este módulo, DocumentoFiscal/CreateMany no usa
        // "IsValid" de forma confiable para indicar éxito/error (se confirmó contra un caso real:
        // devolvió IsValid:false, HTTP 200 y el documento ya creado dentro de "Message" — tratarlo
        // como error habría hecho que el usuario reintentara y duplicara el documento). Tampoco usa
        // el HTTP status de forma confiable para errores de negocio (ej. "No existe cliente" llega
        // como HTTP 400 pero con un body JSON completo). Lo único confiable es "Exception": si viene
        // con contenido, sí falló; si viene null, se creó el documento aunque IsValid diga false.
        const rawBody = await resp.text();
        let data = null;
        try { data = JSON.parse(rawBody); } catch { /* body no es JSON */ }

        console.log(`DocumentoFiscal/CreateMany → ${referenciaTrim}: HTTP ${resp.status}`, rawBody);

        if (!data) {
            console.error(`DocumentoFiscal/CreateMany → respuesta no-JSON para ${referenciaTrim}:`, rawBody);
            return res.status(resp.status || 500).json({ Message: "Error al comunicarse con el servicio externo", Detail: rawBody });
        }

        if (data.Exception) {
            return res.status(400).json({ Message: data.Exception.Message || mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearDocumentosPostFacturacion",
            moduloLabel: "Crear Documentos (Post Facturación)",
            accion: `Creó Documento Fiscal (${pais.label})`,
            referencia: referenciaTrim,
            despues: { Cantidad: cantidadNum, "Precio Venta": precioVentaNum, Impuesto: impuestoNum, Total: total, "N° Documento Fiscal": numeroDocumentoFiscalTrim }
        });

        return res.status(200).json({ Message: "Documento Fiscal creado con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearDocumentoFiscalPostFacturacion:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Tercera parte del módulo: Documentos Internos (api/DocumentoInterno/CreateMany). Mismo
// Cliente/Proveedor/País/Tenant que Provisionales y Fiscales, pero a diferencia de esos dos,
// el contrato de este endpoint NO lleva DueñoDocumento ni Division, y el body tampoco lleva
// SolicitanteDocumentoId a nivel raíz (confirmado contra el JSON de ejemplo real). La
// Observación aquí es un motivo de negocio que escribe el usuario (ej. "proveedor no está
// constituido"), no el nombre del material como en Provisional/Fiscal.
app.post('/crearDocumentoInternoPostFacturacion', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const {
            ReferenciaOperativa, PaisKey, Moneda, Observacion,
            ProveedorPersonaId, MaterialProveedorId, Cantidad, PrecioVenta, Impuesto, CreatedBy
        } = req.body;

        const referenciaTrim = (ReferenciaOperativa || "").trim();
        const observacionTrim = (Observacion || "").trim();
        const pais = PAISES_DOCUMENTO_POST_FACTURACION[PaisKey];
        const cantidadNum = Number(Cantidad);
        const precioVentaNum = Number(PrecioVenta);
        const impuestoNum = Number(Impuesto);

        if (!referenciaTrim) return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        if (!pais) return res.status(400).json({ Message: "Seleccione un País válido." });
        if (!MONEDAS_DOCUMENTO_POST_FACTURACION[Moneda]) return res.status(400).json({ Message: "Seleccione una Moneda válida." });
        if (!observacionTrim) return res.status(400).json({ Message: "La Observación es requerida." });
        if (!ProveedorPersonaId) return res.status(400).json({ Message: "Seleccione un Proveedor." });
        if (!MaterialProveedorId) return res.status(400).json({ Message: "Seleccione un Material." });
        if (!Number.isInteger(cantidadNum) || cantidadNum < 1 || cantidadNum > 10) {
            return res.status(400).json({ Message: "La Cantidad debe ser un número entero entre 1 y 10." });
        }
        if (!Number.isFinite(precioVentaNum) || precioVentaNum < 0) return res.status(400).json({ Message: "El Precio de Venta debe ser un número válido." });
        if (!Number.isFinite(impuestoNum) || impuestoNum < 0) return res.status(400).json({ Message: "El Impuesto debe ser un número válido." });
        if (!CreatedBy) return res.status(400).json({ Message: "El usuario que autoriza (CreatedBy) es requerido." });

        // Se vuelve a resolver Cliente y Proveedor (no se confía en lo que ya se resolvió en
        // pantalla) por si algo cambió entre que se buscó y que se dio "Crear".
        const [datosCliente, datosProveedor] = await Promise.all([
            resolverClienteCfoPorReferencia(referenciaTrim, pais.tenantId),
            resolverProveedorCfoPorPersona(ProveedorPersonaId, pais.tenantId)
        ]);
        if (datosCliente.error) return res.status(404).json(datosCliente);
        if (datosProveedor.error) return res.status(404).json(datosProveedor);

        const materialValido = datosProveedor.Materiales.some((m) => String(m.Id).toUpperCase() === String(MaterialProveedorId).toUpperCase());
        if (!materialValido) {
            return res.status(400).json({ Message: "El Material seleccionado no pertenece a este Proveedor. Vuelva a seleccionarlo." });
        }

        const total = Math.round((precioVentaNum + impuestoNum) * 100) / 100;

        const resp = await fetch("https://cfows.azurewebsites.net/api/DocumentoInterno/CreateMany", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                Documentos: [{
                    ReferenciaOperativa: referenciaTrim,
                    Moneda: Number(Moneda),
                    Observacion: observacionTrim,
                    PaisId: pais.paisId,
                    // Ver nota en DocumentoProvisional/CreateMany: el API espera el Id crudo de
                    // Personas.dbo.Persona, no el Id interno de CfoNetCore.dbo.Proveedor.
                    ProveedorId: ProveedorPersonaId,
                    ClienteId: datosCliente.ClienteId,
                    CreatedBy,
                    TenantId: pais.tenantId,
                    DocumentoDetalles: [{
                        Cantidad: cantidadNum,
                        PrecioVenta: precioVentaNum,
                        Impuesto: impuestoNum,
                        Total: total,
                        MaterialProveedorId
                    }]
                }],
                ContextoId: pais.tenantId
            })
        });

        // Mismo cuidado que en DocumentoFiscal/CreateMany: no confiar en "IsValid" ni en el HTTP
        // status para decidir éxito/error — solo "Exception" es confiable.
        const rawBody = await resp.text();
        let data = null;
        try { data = JSON.parse(rawBody); } catch { /* body no es JSON */ }

        console.log(`DocumentoInterno/CreateMany → ${referenciaTrim}: HTTP ${resp.status}`, rawBody);

        if (!data) {
            console.error(`DocumentoInterno/CreateMany → respuesta no-JSON para ${referenciaTrim}:`, rawBody);
            return res.status(resp.status || 500).json({ Message: "Error al comunicarse con el servicio externo", Detail: rawBody });
        }

        if (data.Exception) {
            return res.status(400).json({ Message: data.Exception.Message || mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearDocumentosPostFacturacion",
            moduloLabel: "Crear Documentos (Post Facturación)",
            accion: `Creó Documento Interno (${pais.label})`,
            referencia: referenciaTrim,
            despues: { Cantidad: cantidadNum, "Precio Venta": precioVentaNum, Impuesto: impuestoNum, Total: total }
        });

        return res.status(200).json({ Message: "Documento Interno creado con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearDocumentoInternoPostFacturacion:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Elimina un Documento (Provisional/Fiscal/Interno) recién creado desde este mismo módulo, sin
// tener que ir al módulo Eliminar Documento — misma llamada externa que usa ese módulo
// (Documento/DCUpdateISDCreated, o el de DocumentoFiscalLiquidacion según Discriminator), pero
// bajo el permiso propio de este módulo, para que "deshacer" no dependa de tener también acceso
// a Eliminar Documento.
app.post('/docProvisionalEliminarCreado', requirePermission('cfo', 'crearDocumentosPostFacturacion'), async (req, res) => {
    try {
        const { DocumentoId, ModifiedBy, Observacion } = req.body;

        if (!DocumentoId) {
            return res.status(400).json({ Message: "El documento es requerido." });
        }
        if (!ModifiedBy) {
            return res.status(400).json({ Message: "El usuario que autoriza (ModifiedBy) es requerido." });
        }
        if (!Observacion || !Observacion.trim()) {
            return res.status(400).json({ Message: "Debe indicar el motivo de la eliminación." });
        }

        const pool = await conexion(BasesDeDatos.CfoNetCore);
        const validacion = await pool.request()
            .input('documentoId', sql.UniqueIdentifier, DocumentoId)
            .query(`
                SELECT [IsSoftDeleted], [Discriminator], [ReferenciaOperativa]
                FROM [dbo].[Documento]
                WHERE [Id] = @documentoId
            `);

        if (validacion.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró el documento." });
        }

        const { IsSoftDeleted, Discriminator, ReferenciaOperativa: referenciaOperativa } = validacion.recordset[0];

        if (IsSoftDeleted) {
            return res.status(400).json({ Message: "El documento ya fue eliminado." });
        }

        const esFiscalLiquidacion = Discriminator === 'DocumentoFiscalLiquidacion';
        const urlEliminar = esFiscalLiquidacion
            ? "https://cfows.azurewebsites.net/api/DocumentoFiscalLiquidacion/DCUpdateISDCreatedFiscal"
            : "https://cfows.azurewebsites.net/api/Documento/DCUpdateISDCreated";

        const resp = await fetch(urlEliminar, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ Id: DocumentoId, ModifiedBy, Observacion, EnviarCorreo: true })
        });

        if (!resp.ok) {
            const errData = await resp.text();
            console.error(`${urlEliminar} → HTTP ${resp.status} para ${DocumentoId}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }

        const data = await resp.json().catch(() => null);
        console.log(`${urlEliminar} → ${DocumentoId}:`, JSON.stringify(data));

        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearDocumentosPostFacturacion",
            moduloLabel: "Crear Documentos (Post Facturación)",
            accion: "Eliminó Documento recién creado (creado por error)",
            referencia: referenciaOperativa || DocumentoId,
            motivo: Observacion,
            antes: { Estado: "Activo" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Documento eliminado con éxito", Data: data });

    } catch (error) {
        console.error("Error en docProvisionalEliminarCreado:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Módulo Crear Especie Fiscal (api/SolicitudEspecieFiscal/Create). A diferencia de Provisional/
// Fiscal/Interno, aquí el ClienteId que se manda es directamente HojaRuta.ClienteId (NO se
// vuelve a resolver contra CfoNetCore.dbo.Cliente) y el AduanaId sale de la misma fila de
// HojaRuta — ambos confirmados con el usuario. El Tenant es siempre el mismo (Honduras) sin
// importar el país de la Referencia Operativa, así que no hay selector de País en este módulo.
const ESPECIES_FISCALES = {
    "1AA7D461-9CE7-42FF-85CE-15F033E6394D": "Sello de Botella",
    "AC1D4799-DE87-4ADD-8354-15F033FF8170": "Sello Plástico",
    "BC478EE0-C7C1-46EE-A880-14D3AA4788C5": "Marchamo Internacional",
    "BEF0D50A-EC1B-419E-9186-1610A396B181": "DUA / Poliza",
    "E2A7BDBA-D759-42E1-83FC-177148C81768": "Declaración BCH",
    "EA62F20C-552C-49B5-B497-1E1D71C5DC0C": "Marchamos de Uso Aduanero",
    "7D951863-A3BC-4188-ACD9-24E82EA20CEE": "Marchamo Nacional $",
    "B6A4CF72-E9F2-4B74-B4AF-2430D1AED16E": "Poliza $",
};

async function resolverClienteAduanaPorReferencia(referencia) {
    const pool = await conexion(BasesDeDatos.HojaDeRuta);
    const result = await pool.request()
        .input('referencia', sql.VarChar, referencia)
        .query(`SELECT TOP 1 ClienteId, ClienteDescripcion, AduanaId, AduanaDescripcion FROM HojaRuta WHERE NumeroHojaRuta = @referencia`);
    const fila = result.recordset[0];
    if (!fila || !fila.ClienteId) {
        return { error: "No existe Hoja de Ruta para esta Referencia Operativa.", NoExisteHojaRuta: true };
    }
    if (!fila.AduanaId) {
        return { error: "Esta Referencia Operativa no tiene Aduana asignada en la Hoja de Ruta.", NoExisteHojaRuta: true };
    }
    return {
        ClienteId: fila.ClienteId,
        ClienteDescripcion: fila.ClienteDescripcion,
        AduanaId: fila.AduanaId,
        AduanaDescripcion: fila.AduanaDescripcion,
    };
}

app.post('/especieFiscalDatosPorReferencia', requirePermission('cfo', 'crearEspecieFiscal'), async (req, res) => {
    try {
        const referenciaTrim = (req.body.referencia || "").trim();
        if (!referenciaTrim) {
            return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        }
        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }
        const resultado = await resolverClienteAduanaPorReferencia(referenciaTrim);
        if (resultado.error) {
            return res.status(404).json(resultado);
        }
        return res.json(resultado);
    } catch (error) {
        console.error("Error en especieFiscalDatosPorReferencia:", error);
        return res.status(500).json({ Message: "Error al resolver el Cliente/Aduana de la Referencia Operativa", Error: error.message });
    }
});

// Búsqueda de Persona SIN filtrar por Discriminator (a diferencia de docProvisionalBuscarProveedores,
// que solo busca Proveedores): aquí la persona puede ser cualquiera — típicamente un colaborador de
// Vesta a cuyo nombre debe aparecer la Especie Fiscal en pantalla.
app.post('/especieFiscalBuscarPersonas', requirePermission('cfo', 'crearEspecieFiscal'), async (req, res) => {
    try {
        const nombreTrim = (req.body.nombre || "").trim();
        if (!nombreTrim) {
            return res.status(400).json({ Message: "Ingrese un nombre para buscar." });
        }
        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('nombre', sql.VarChar, `%${nombreTrim}%`)
            .query(`
                SELECT TOP 15
                    Id AS PersonaId,
                    -- "Nombre" normalmente ya trae nombre(s) + apellido(s), pero en algunos
                    -- registros el Apellido queda por fuera; se agrega solo si no está ya
                    -- incluido, para no duplicarlo ni mostrar un nombre incompleto.
                    CASE
                        WHEN Apellido IS NOT NULL AND LTRIM(RTRIM(Apellido)) <> ''
                             AND CHARINDEX(UPPER(LTRIM(RTRIM(Apellido))), UPPER(Nombre)) = 0
                        THEN Nombre + ' ' + Apellido
                        ELSE Nombre
                    END AS Nombre,
                    IdFiscal
                FROM [dbo].[Persona]
                WHERE IsSoftDeleted = 0
                  AND Nombre LIKE @nombre
                ORDER BY Nombre
            `);
        return res.json(resultado.recordset);
    } catch (error) {
        console.error("Error en especieFiscalBuscarPersonas:", error);
        return res.status(500).json({ Message: "Error al buscar Personas", Error: error.message });
    }
});

app.post('/crearEspecieFiscal', requirePermission('cfo', 'crearEspecieFiscal'), async (req, res) => {
    try {
        const { ReferenciaOperativa, Cantidad, CreatedBy, EspecieFiscalId, Observacion } = req.body;

        const referenciaTrim = (ReferenciaOperativa || "").trim();
        const observacionTrim = (Observacion || "").trim();
        const cantidadNum = Number(Cantidad);
        const especieFiscalIdUpper = String(EspecieFiscalId || "").toUpperCase();

        if (!referenciaTrim) return res.status(400).json({ Message: "La Referencia Operativa es requerida." });
        if (!Number.isInteger(cantidadNum) || cantidadNum < 1) return res.status(400).json({ Message: "La Cantidad debe ser un número entero mayor o igual a 1." });
        if (!CreatedBy) return res.status(400).json({ Message: "Seleccione a nombre de quién se crea la Especie Fiscal." });
        if (!ESPECIES_FISCALES[especieFiscalIdUpper]) return res.status(400).json({ Message: "Seleccione una Especie Fiscal válida." });
        if (!observacionTrim) return res.status(400).json({ Message: "La Observación es requerida." });
        if (!(await referenciaPermitidaPorAduana(req, referenciaTrim))) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        // Se vuelve a resolver Cliente/Aduana (no se confía en lo que ya se resolvió en pantalla)
        // por si algo cambió entre que se buscó la Referencia y que se dio "Crear".
        const datosReferencia = await resolverClienteAduanaPorReferencia(referenciaTrim);
        if (datosReferencia.error) return res.status(404).json(datosReferencia);

        const resp = await fetch("https://cfows.azurewebsites.net/api/SolicitudEspecieFiscal/Create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                ReferenciaOperativa: referenciaTrim,
                Cantidad: cantidadNum,
                CreatedBy,
                ClienteId: datosReferencia.ClienteId,
                EspecieFiscalId,
                Tipo: 1,
                AduanaId: datosReferencia.AduanaId,
                Observacion: observacionTrim,
                TenantId: PAISES_DOCUMENTO_POST_FACTURACION.honduras.tenantId
            })
        });

        // Mismo cuidado que en DocumentoFiscal/DocumentoInterno CreateMany: no confiar en
        // "IsValid" ni en el HTTP status por sí solos — solo "Exception" es confiable.
        const rawBody = await resp.text();
        let data = null;
        try { data = JSON.parse(rawBody); } catch { /* body no es JSON */ }

        console.log(`SolicitudEspecieFiscal/Create → ${referenciaTrim}: HTTP ${resp.status}`, rawBody);

        if (!data) {
            console.error(`SolicitudEspecieFiscal/Create → respuesta no-JSON para ${referenciaTrim}:`, rawBody);
            return res.status(resp.status || 500).json({ Message: "Error al comunicarse con el servicio externo", Detail: rawBody });
        }

        if (data.Exception) {
            return res.status(400).json({ Message: data.Exception.Message || mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearEspecieFiscal",
            moduloLabel: "Crear Especie Fiscal",
            accion: `Creó Especie Fiscal (${ESPECIES_FISCALES[especieFiscalIdUpper]})`,
            referencia: referenciaTrim,
            despues: { "Especie Fiscal": ESPECIES_FISCALES[especieFiscalIdUpper], Cantidad: cantidadNum }
        });

        return res.status(200).json({ Message: "Especie Fiscal creada con éxito", Data: data });

    } catch (error) {
        console.error("Error en crearEspecieFiscal:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

// Valores de SolicitudEspecieFiscal.Status_Value, confirmados contra el catálogo real de Azure
// (GET /api/Enum/GetSolicitudEspecieFiscalStatus). Si aparece un valor no listado aquí (ej. si
// Azure agrega uno nuevo más adelante), se muestra el número tal cual en vez de adivinar una
// etiqueta.
const ESTADOS_ESPECIE_FISCAL = { 1: "Creado", 2: "Aprobado", 3: "Denegado", 4: "Cargado" };

app.post('/especiesFiscalesPorReferencia', requirePermission('cfo', 'crearEspecieFiscal'), async (req, res) => {
    try {
        const { referencias } = req.body;
        const listaReferenciasPedidas = Array.isArray(referencias)
            ? referencias.map((r) => String(r).trim()).filter(Boolean)
            : [];
        if (listaReferenciasPedidas.length === 0) {
            return res.status(400).json({ Message: "Debe indicar al menos una Referencia Operativa." });
        }
        const permitidasAduana = await referenciasPermitidasPorAduana(req, listaReferenciasPedidas);
        const listaReferencias = permitidasAduana === null ? listaReferenciasPedidas : listaReferenciasPedidas.filter((r) => permitidasAduana.has(r));
        if (permitidasAduana !== null && listaReferencias.length === 0) {
            return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
        }

        const poolCfo = await conexion(BasesDeDatos.CfoNetCore);
        const request = poolCfo.request();
        const parametros = listaReferencias.map((valor, i) => {
            const nombre = `ref${i}`;
            request.input(nombre, sql.VarChar, valor);
            return `@${nombre}`;
        });

        const resultado = listaReferencias.length === 0 ? { recordset: [] } : await request.query(`
            SELECT SEF.ReferenciaOperativa, SEF.Observacion, SEF.Status_Value, SEF.CreatedBy,
                   MV.Descripcion, SEF.ClienteId, SEF.Id, SEF.Correlativo
            FROM dbo.SolicitudEspecieFiscal SEF
            LEFT JOIN dbo.MaterialVariable MV ON MV.Id = SEF.MaterialVariableId
            WHERE SEF.ReferenciaOperativa IN (${parametros.join(", ")})
              AND SEF.IsSoftDeleted = 0
        `);

        const filas = resultado.recordset;

        // ClienteId y CreatedBy son PersonaId — se resuelven a nombre en un solo viaje a
        // Personas en vez de mostrar el GUID crudo (lo que pidió el usuario).
        const idsPersonas = [...new Set(
            filas.flatMap((f) => [f.ClienteId, f.CreatedBy])
                .filter(Boolean)
                .map((id) => String(id).toUpperCase())
        )];
        const nombresPorId = {};
        if (idsPersonas.length > 0) {
            const poolPersonas = await conexion(BasesDeDatos.Personas);
            const requestPersonas = poolPersonas.request();
            const parametrosPersonas = idsPersonas.map((id, i) => {
                const nombre = `p${i}`;
                requestPersonas.input(nombre, sql.UniqueIdentifier, id);
                return `@${nombre}`;
            });
            const personas = await requestPersonas.query(`
                SELECT Id, Nombre FROM [dbo].[Persona] WHERE Id IN (${parametrosPersonas.join(", ")})
            `);
            for (const p of personas.recordset) {
                nombresPorId[String(p.Id).toUpperCase()] = p.Nombre;
            }

            // Algunos registros (ej. creados desde Swagger, no desde este módulo) guardan en
            // ClienteId el Id de CfoNetCore.dbo.Cliente en vez del PersonaId directo — se
            // confirmó contra un caso real. Para los que no se resolvieron como Persona
            // directa, se intenta esta segunda vía antes de darse por vencido.
            const faltantes = idsPersonas.filter((id) => !nombresPorId[id]);
            if (faltantes.length > 0) {
                const requestClientes = poolCfo.request();
                const parametrosClientes = faltantes.map((id, i) => {
                    const nombre = `c${i}`;
                    requestClientes.input(nombre, sql.UniqueIdentifier, id);
                    return `@${nombre}`;
                });
                const clientes = await requestClientes.query(`
                    SELECT Id, PersonaId FROM [dbo].[Cliente] WHERE Id IN (${parametrosClientes.join(", ")})
                `);
                const personaIdsViaCliente = [...new Set(clientes.recordset.map((c) => c.PersonaId).filter(Boolean))];
                if (personaIdsViaCliente.length > 0) {
                    const requestPersonas2 = poolPersonas.request();
                    const parametrosPersonas2 = personaIdsViaCliente.map((id, i) => {
                        const nombre = `p2_${i}`;
                        requestPersonas2.input(nombre, sql.UniqueIdentifier, id);
                        return `@${nombre}`;
                    });
                    const personas2 = await requestPersonas2.query(`
                        SELECT Id, Nombre FROM [dbo].[Persona] WHERE Id IN (${parametrosPersonas2.join(", ")})
                    `);
                    const nombrePorPersonaId = {};
                    for (const p of personas2.recordset) {
                        nombrePorPersonaId[String(p.Id).toUpperCase()] = p.Nombre;
                    }
                    for (const c of clientes.recordset) {
                        const nombre = c.PersonaId && nombrePorPersonaId[String(c.PersonaId).toUpperCase()];
                        if (nombre) nombresPorId[String(c.Id).toUpperCase()] = nombre;
                    }
                }
            }
        }

        const resultados = filas.map((f) => ({
            Id: f.Id,
            Correlativo: f.Correlativo,
            ReferenciaOperativa: f.ReferenciaOperativa,
            EspecieFiscal: f.Descripcion,
            Cliente: f.ClienteId ? (nombresPorId[String(f.ClienteId).toUpperCase()] || null) : null,
            CreadoPor: f.CreatedBy ? (nombresPorId[String(f.CreatedBy).toUpperCase()] || null) : null,
            Observacion: f.Observacion,
            Estado: ESTADOS_ESPECIE_FISCAL[f.Status_Value] || String(f.Status_Value),
        }));
        return res.json(resultados);

    } catch (error) {
        console.error("Error en especiesFiscalesPorReferencia:", error);
        return res.status(500).json({ Message: "Error al buscar Especies Fiscales", Error: error.message });
    }
});

app.post('/eliminarEspecieFiscal', requirePermission('cfo', 'crearEspecieFiscal'), async (req, res) => {
    try {
        const { List, Observacion, ModifiedBy } = req.body;

        const ids = Array.isArray(List) ? List.map((id) => String(id).trim()).filter(Boolean) : [];
        const observacionTrim = (Observacion || "").trim();

        if (ids.length === 0) return res.status(400).json({ Message: "Seleccione al menos una Especie Fiscal para eliminar." });
        if (!observacionTrim) return res.status(400).json({ Message: "Debe indicar el motivo de la eliminación." });
        if (!ModifiedBy) return res.status(400).json({ Message: "El usuario que autoriza es requerido." });

        // Este endpoint llama a Azure directo con solo los Id -- revalida que TODOS pertenezcan
        // a una Aduana permitida si el usuario está restringido.
        const poolValidacionEspecie = await conexion(BasesDeDatos.CfoNetCore);
        const requestValidacionEspecie = poolValidacionEspecie.request();
        const parametrosIds = ids.map((id, i) => {
            const nombre = `sef${i}`;
            requestValidacionEspecie.input(nombre, sql.UniqueIdentifier, id);
            return `@${nombre}`;
        });
        const especiesConReferencia = await requestValidacionEspecie.query(`
            SELECT SEF.Id, SEF.ReferenciaOperativa FROM dbo.SolicitudEspecieFiscal SEF WHERE SEF.Id IN (${parametrosIds.join(", ")})
        `);
        const permitidasAduana = await referenciasPermitidasPorAduana(req, especiesConReferencia.recordset.map((f) => f.ReferenciaOperativa));
        if (permitidasAduana !== null) {
            const idsPermitidos = new Set(
                especiesConReferencia.recordset
                    .filter((f) => permitidasAduana.has(f.ReferenciaOperativa))
                    .map((f) => String(f.Id).toUpperCase())
            );
            const idsFueraDeAlcance = ids.filter((id) => !idsPermitidos.has(id.toUpperCase()));
            if (idsFueraDeAlcance.length > 0) {
                return res.status(403).json({ Message: MENSAJE_FUERA_DE_ADUANA });
            }
        }

        const resp = await fetch("https://cfows.azurewebsites.net/api/SolicitudEspecieFiscal/ListDeleteEspecieFiscal", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ModifiedBy, Observacion: observacionTrim, List: ids })
        });

        // Mismo cuidado que en DocumentoFiscal/DocumentoInterno CreateMany: solo "Exception"
        // es confiable para detectar un error real.
        const rawBody = await resp.text();
        let data = null;
        try { data = JSON.parse(rawBody); } catch { /* body no es JSON */ }

        console.log(`SolicitudEspecieFiscal/ListDeleteEspecieFiscal → HTTP ${resp.status} para ${ids.join(", ")}:`, rawBody);

        if (!data) {
            console.error(`SolicitudEspecieFiscal/ListDeleteEspecieFiscal → respuesta no-JSON:`, rawBody);
            return res.status(resp.status || 500).json({ Message: "Error al comunicarse con el servicio externo", Detail: rawBody });
        }

        if (data.Exception) {
            return res.status(400).json({ Message: data.Exception.Message || mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearEspecieFiscal",
            moduloLabel: "Crear Especie Fiscal",
            accion: `Eliminó ${ids.length} Especie(s) Fiscal(es)`,
            referencia: ids.join(", "),
            motivo: observacionTrim,
            antes: { Estado: "Activo" },
            despues: { Estado: "Eliminado" }
        });

        return res.status(200).json({ Message: "Especie(s) Fiscal(es) eliminada(s) con éxito", Data: data });

    } catch (error) {
        console.error("Error en eliminarEspecieFiscal:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

export default app;