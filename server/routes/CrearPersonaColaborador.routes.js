import { Router } from "express";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { registrarActividad } from "../database/authDb.js";

const app = Router();
app.use(requireAuth);

const BASE_URL = "https://personasapi.vesta-accelerate.com/api";

function mensajeDeAzure(data) {
    if (!data) return null;
    if (Array.isArray(data.Message)) return data.Message.length ? data.Message.join(' ') : null;
    return data.Message || null;
}

// Grupo Persona fijo para todo Colaborador de Grupo Vesta (confirmado por el negocio: este
// módulo solo crea Colaboradores de Grupo Vesta, nunca de otro Grupo Persona). Mismo Id que ya
// usa CLIENTE_DEFAULTS en Cfo.routes.js para "Grupo Vesta".
const GRUPO_PERSONA_VESTA = {
    Id: "30D1014C-D443-42EE-8015-005FB0D9FA00",
    Nombre: "Grupo Vesta",
};

// Cache en memoria de catálogos que casi no cambian (Tipo de ID Fiscal, Área/Categoría/Grupo
// Operacional) y de las listas grandes (Sitio Vesta, Puesto, Colaboradores) -- mismo espíritu
// que el cache de AsignarRolesCfo.routes.js, para no golpear personasapi.vesta-accelerate.com
// en cada tecla que escribe el usuario al buscar.
const cache = {};
const TTL_CATALOGOS_MS = 10 * 60 * 1000;
const TTL_LISTAS_GRANDES_MS = 5 * 60 * 1000;

async function obtenerCacheado(clave, ttlMs, cargar) {
    const ahora = Date.now();
    const entrada = cache[clave];
    if (entrada && (ahora - entrada.ts) < ttlMs) return entrada.valor;
    const valor = await cargar();
    cache[clave] = { valor, ts: ahora };
    return valor;
}

async function obtenerJson(ruta) {
    const resp = await fetch(`${BASE_URL}${ruta}`);
    if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} en ${ruta}`);
    }
    return resp.json();
}

const obtenerTiposIdFiscal = () => obtenerCacheado("tiposIdFiscal", TTL_CATALOGOS_MS, () => obtenerJson("/TipoIdFiscalApi/Index"));
const obtenerAreasColaborador = () => obtenerCacheado("areasColaborador", TTL_CATALOGOS_MS, () => obtenerJson("/AreaColaborador/Index"));
const obtenerCategoriasColaborador = () => obtenerCacheado("categoriasColaborador", TTL_CATALOGOS_MS, () => obtenerJson("/CategoriaColaborador/Index"));
const obtenerGruposOperacionales = () => obtenerCacheado("gruposOperacionales", TTL_CATALOGOS_MS, () => obtenerJson("/GrupoOperacional/Index"));

const obtenerSitiosVesta = () => obtenerCacheado("sitiosVesta", TTL_LISTAS_GRANDES_MS, async () => {
    const data = await obtenerJson("/SitioVestaServiceApi/Index");
    return data.map((s) => ({ Id: s.Id, Nombre: s.Nombre, PaisDescripcion: s.PaisDescripcion }));
});

const obtenerPuestos = () => obtenerCacheado("puestos", TTL_LISTAS_GRANDES_MS, async () => {
    const data = await obtenerJson("/Puesto/Index");
    return data.map((p) => ({ Id: p.Id, Descripcion: p.Descripcion, DepartamentoDescripcion: p.Departamento?.Descripcion || "" }));
});

// Lista completa de Colaboradores ya creados -- se usa para buscar Jefe Inmediato (por Nombre/
// Apellido), para validar que un ID Fiscal no esté ya registrado, y para calcular el siguiente
// Código de Empleado (máximo de los códigos numéricos de 5 dígitos + 1: confirmado inspeccionando
// los datos reales que ese es el formato real que usa el negocio en 402 de 423 códigos existentes;
// el resto son valores sueltos de prueba como "string" o siglas que no siguen un correlativo). Se
// recorta a solo los campos que hacen falta porque el endpoint real trae objetos enormes (Puesto/
// GrupoOperacional/ColaboradoresVestaACargo anidados) que no se necesitan aquí.
const obtenerColaboradores = () => obtenerCacheado("colaboradores", TTL_LISTAS_GRANDES_MS, async () => {
    const data = await obtenerJson("/PersonaColaboradorVestaServiceApi/Index");
    return data.map((c) => ({ Id: c.Id, Nombre: c.Nombre, Apellido: c.Apellido, IdFiscal: c.IdFiscal, CodigoEmpleado: c.CodigoEmpleado }));
});

function calcularSiguienteCodigoEmpleado(colaboradores) {
    const codigos = colaboradores
        .map((c) => c.CodigoEmpleado)
        .filter((c) => /^[0-9]{5}$/.test(c || ""))
        .map(Number);
    const maximo = codigos.length ? Math.max(...codigos) : 0;
    return String(maximo + 1);
}

function normalizar(texto) {
    return String(texto || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Trae de un viaje todo lo que necesita el formulario para pintarse: catálogos chicos (van en un
// <select> normal) más el Grupo Persona fijo y el siguiente Código de Empleado sugerido. Sitio
// Vesta (374 registros) y Puesto (531 registros) se traen completos para un combobox buscable en
// el cliente (filtra por cualquier palabra, no solo por el inicio, que era la limitación de un
// <select> nativo o de buscar letra por letra contra el servidor) -- a pedido del usuario, ve
// todos y los puede filtrar escribiendo. Jefe Inmediato sigue siendo una lista grande (1358
// Colaboradores) que se busca aparte, con su propio endpoint.
app.post('/crearPersonaColaboradorInit', requirePermission('cfo', 'crearPersonaColaborador'), async (req, res) => {
    try {
        const [tiposIdFiscal, areasColaborador, categoriasColaborador, gruposOperacionales, sitiosVesta, puestos, colaboradores] = await Promise.all([
            obtenerTiposIdFiscal(),
            obtenerAreasColaborador(),
            obtenerCategoriasColaborador(),
            obtenerGruposOperacionales(),
            obtenerSitiosVesta(),
            obtenerPuestos(),
            obtenerColaboradores(),
        ]);
        return res.json({
            tiposIdFiscal,
            areasColaborador,
            categoriasColaborador,
            gruposOperacionales,
            sitiosVesta: [...sitiosVesta].sort((a, b) => a.Nombre.localeCompare(b.Nombre)),
            puestos: [...puestos].sort((a, b) => a.Descripcion.localeCompare(b.Descripcion)),
            grupoPersona: GRUPO_PERSONA_VESTA,
            siguienteCodigoEmpleado: calcularSiguienteCodigoEmpleado(colaboradores),
        });
    } catch (error) {
        console.error("Error en crearPersonaColaboradorInit:", error);
        return res.status(500).json({ Message: "Error al cargar los catálogos", Error: error.message });
    }
});

app.post('/crearPersonaColaboradorBuscarJefe', requirePermission('cfo', 'crearPersonaColaborador'), async (req, res) => {
    try {
        const query = normalizar(req.body?.query);
        if (!query) return res.json([]);
        const colaboradores = await obtenerColaboradores();
        const resultado = colaboradores
            .filter((c) => normalizar(`${c.Nombre} ${c.Apellido}`).includes(query))
            .slice(0, 20);
        return res.json(resultado);
    } catch (error) {
        console.error("Error en crearPersonaColaboradorBuscarJefe:", error);
        return res.status(500).json({ Message: "Error al buscar Jefe Inmediato", Error: error.message });
    }
});

// Alerta de posible duplicado mientras se escribe Nombre/Apellido -- a diferencia del ID
// Fiscal (que sí se valida como único al crear), el nombre NO bloquea la creación: dos
// Colaboradores distintos pueden compartir nombre. Solo avisa para que el usuario revise
// antes de seguir. Reusa el mismo cache/normalizador que la búsqueda de Jefe Inmediato.
app.post('/crearPersonaColaboradorVerificarDuplicado', requirePermission('cfo', 'crearPersonaColaborador'), async (req, res) => {
    try {
        const nombre = normalizar(req.body?.Nombre).trim();
        const apellido = normalizar(req.body?.Apellido).trim();
        if (nombre.length < 2 || apellido.length < 2) return res.json([]);
        const colaboradores = await obtenerColaboradores();
        const coincidencias = colaboradores
            .filter((c) => normalizar(c.Nombre).includes(nombre) && normalizar(c.Apellido).includes(apellido))
            .slice(0, 10);
        return res.json(coincidencias);
    } catch (error) {
        console.error("Error en crearPersonaColaboradorVerificarDuplicado:", error);
        return res.status(500).json({ Message: "Error al verificar posibles duplicados", Error: error.message });
    }
});

function requerido(valor, campo, errores) {
    if (!valor || !String(valor).trim()) errores.push(`${campo} es requerido.`);
}

app.post('/crearPersonaColaborador', requirePermission('cfo', 'crearPersonaColaborador'), async (req, res) => {
    try {
        const {
            Nombre, Apellido, IdFiscal, TipoIdFiscalId, TipoIdFiscalDescripcion,
            FechaNacimiento, FechaIngreso, Cargo, Carrera, SitioVestaId,
            Correo, JefeInmediatoId, AreaColaboradorId, CategoriaColaboradorId,
            GrupoOperacionalId, PuestoId,
        } = req.body || {};

        const errores = [];
        requerido(Nombre, "Nombre", errores);
        requerido(Apellido, "Apellido", errores);
        requerido(IdFiscal, "ID Fiscal", errores);
        requerido(TipoIdFiscalId, "Tipo de ID Fiscal", errores);
        requerido(Correo, "Correo", errores);
        requerido(FechaIngreso, "Fecha de Ingreso", errores);
        requerido(SitioVestaId, "Sitio", errores);
        requerido(AreaColaboradorId, "Área", errores);
        requerido(CategoriaColaboradorId, "Categoría", errores);
        requerido(GrupoOperacionalId, "Grupo Operacional", errores);
        requerido(PuestoId, "Puesto", errores);
        if (errores.length) {
            return res.status(400).json({ Message: errores.join(" ") });
        }

        const idFiscalTrim = String(IdFiscal).trim();
        const correoTrim = String(Correo).trim();

        // Revalida contra la misma lista cacheada que alimenta la búsqueda de Jefe Inmediato (no
        // hace falta ir a Personas/SQL para esto: un ID Fiscal de Colaborador debe ser único
        // entre Colaboradores, y esa lista ya los trae a todos).
        const colaboradores = await obtenerColaboradores();
        if (colaboradores.some((c) => String(c.IdFiscal || "").trim() === idFiscalTrim)) {
            return res.status(400).json({ Message: "Ya existe un Colaborador con ese ID Fiscal." });
        }

        const codigoEmpleado = calcularSiguienteCodigoEmpleado(colaboradores);

        const body = {
            Nombre: String(Nombre).trim(),
            Apellido: String(Apellido).trim(),
            IdFiscal: idFiscalTrim,
            TipoIdFiscalId,
            TipoIdFiscalDescripcion: TipoIdFiscalDescripcion || "",
            GrupoPersonaId: GRUPO_PERSONA_VESTA.Id,
            GrupoPersonaNombre: GRUPO_PERSONA_VESTA.Nombre,
            FechaNacimiento: FechaNacimiento || null,
            FechaIngreso: FechaIngreso || null,
            Cargo: Cargo || "",
            Carrera: Carrera || "",
            SitioVestaId,
            UsuarioDescripcion: correoTrim,
            // UsuarioId espera el Guid de un ApplicationUser (login) ya existente, no un correo --
            // un Colaborador recién creado todavía no tiene un usuario de CFO asociado (eso se
            // crea aparte, en Crear Usuario CFO), así que se deja vacío. Mandar el correo aquí
            // hacía que el servicio externo tronara con "Cannot Cast From: <correo> To: Guid."
            // (confirmado en un intento real).
            UsuarioId: null,
            JefeInmediatoId: JefeInmediatoId || null,
            CodigoEmpleado: codigoEmpleado,
            CodigoErp: codigoEmpleado,
            AreaColaboradorId,
            CategoriaColaboradorId,
            GrupoOperacionalId,
            PuestoId,
        };

        const resp = await fetch(`${BASE_URL}/PersonaColaboradorVestaServiceApi/Create`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        });

        if (!resp.ok) {
            const errText = await resp.text();
            console.error(`PersonaColaboradorVestaServiceApi/Create → HTTP ${resp.status} para ${idFiscalTrim}:`, errText);
            let errData = null;
            try { errData = JSON.parse(errText); } catch { /* no era JSON */ }
            if (errData && errData.IsValid === false) {
                return res.status(400).json({ Message: errData.Exception?.Message || mensajeDeAzure(errData) || "El servicio externo rechazó la solicitud." });
            }
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errText });
        }

        const data = await resp.json().catch(() => null);
        if (data?.IsValid === false) {
            return res.status(400).json({ Message: mensajeDeAzure(data) || "Azure rechazó la solicitud." });
        }

        // Invalida el cache de Colaboradores para que el siguiente Código de Empleado sugerido y
        // las búsquedas de Jefe Inmediato ya reflejen a este nuevo Colaborador.
        delete cache.colaboradores;

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "cfo",
            areaLabel: "CFO",
            moduloKey: "crearPersonaColaborador",
            moduloLabel: "Crear Persona (Colaborador)",
            accion: `Creó el Colaborador "${body.Nombre} ${body.Apellido}"`,
            referencia: idFiscalTrim,
            despues: { Nombre: body.Nombre, Apellido: body.Apellido, "Id Fiscal": idFiscalTrim, Correo: correoTrim, "Código Empleado": codigoEmpleado }
        });

        return res.status(200).json({ Message: "Colaborador creado con éxito", Data: data, CodigoEmpleado: codigoEmpleado });

    } catch (error) {
        console.error("Error en crearPersonaColaborador:", error);
        return res.status(500).json({ Message: "Error interno del servidor", Error: error.message });
    }
});

export default app;
