import { Router } from "express";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { registrarActividad } from "../database/authDb.js";

const app = Router();
app.use(requireAuth);

const BASE = "https://vestaauthws.azurewebsites.net";

// Los 4 catálogos/listados que consume este módulo (Sistemas, Roles, Usuarios con sus
// claims, y Usuario+Rol+Sistema ya asignados) son GETs pesados (el último pesa ~1MB y tarda
// varios segundos) que casi no cambian entre un clic y otro del mismo admin -- se cachean en
// memoria con un TTL corto en vez de pedirlos de nuevo en cada tecla que escribe. Cualquier
// Agregar/Quitar invalida el cache de "usuarioRolSistema" para que la lista de roles actuales
// se vea al día en el siguiente fetch.
const cache = {};
async function cacheado(clave, ttlMs, fetcher) {
    const entrada = cache[clave];
    if (entrada && Date.now() - entrada.fecha < ttlMs) {
        return entrada.datos;
    }
    const datos = await fetcher();
    cache[clave] = { datos, fecha: Date.now() };
    return datos;
}
function invalidar(clave) {
    delete cache[clave];
}

// Para que, justo después de crear un usuario nuevo en CFO (CrearUsuarioCfo.routes.js), se
// pueda encontrar de inmediato aquí sin esperar a que expire el cache de 5 minutos de
// obtenerUsuarios().
export function invalidarCacheUsuariosAsignarRoles() {
    invalidar("usuarios");
}

async function obtenerSistemas() {
    return cacheado("sistemas", 30 * 60 * 1000, async () => {
        const resp = await fetch(`${BASE}/api/SistemaApi/Index`);
        if (!resp.ok) throw new Error(`SistemaApi/Index → HTTP ${resp.status}`);
        return resp.json();
    });
}

async function obtenerRoles() {
    return cacheado("roles", 30 * 60 * 1000, async () => {
        const resp = await fetch(`${BASE}/api/RoleClaimApi/Index`);
        if (!resp.ok) throw new Error(`RoleClaimApi/Index → HTTP ${resp.status}`);
        return resp.json();
    });
}

// {Id, UserName, FullName, Claims} por cada usuario registrado -- es la única forma de
// encontrar el ApplicationUserId a partir de un correo, porque GetBy (abajo) solo incluye
// usuarios que YA tienen al menos un rol asignado en algún sistema.
async function obtenerUsuarios() {
    return cacheado("usuarios", 5 * 60 * 1000, async () => {
        const resp = await fetch(`${BASE}/api/AccountApi/GetUsersWithClaims`);
        if (!resp.ok) throw new Error(`GetUsersWithClaims → HTTP ${resp.status}`);
        return resp.json();
    });
}

// {ApplicationUserId, ApplicationUserFullName, ApplicationRoleId, ApplicationRoleName,
// SistemaId, SistemaDescripcion} por cada asignación Usuario+Rol+Sistema que existe hoy --
// UserApi/GetBy no filtra de verdad por sus query params (se probó en vivo), así que se trae
// todo una vez y se filtra en código.
async function obtenerAsignaciones() {
    return cacheado("asignaciones", 5 * 60 * 1000, async () => {
        const resp = await fetch(`${BASE}/api/UserApi/GetBy`);
        if (!resp.ok) throw new Error(`UserApi/GetBy → HTTP ${resp.status}`);
        return resp.json();
    });
}

app.get('/asignarRolesSistemas', requireAdmin, async (req, res) => {
    try {
        const sistemas = await obtenerSistemas();
        return res.json(sistemas.map((s) => ({ Id: s.Id, Descripcion: s.Descripcion, TipoSistema: s.TipoSistema })));
    } catch (error) {
        console.error("Error en asignarRolesSistemas:", error);
        return res.status(500).json({ Message: "Error al obtener los Sistemas", Error: error.message });
    }
});

app.get('/asignarRolesCatalogo', requireAdmin, async (req, res) => {
    try {
        const roles = await obtenerRoles();
        return res.json([...roles].sort((a, b) => a.Name.localeCompare(b.Name)));
    } catch (error) {
        console.error("Error en asignarRolesCatalogo:", error);
        return res.status(500).json({ Message: "Error al obtener el catálogo de Roles", Error: error.message });
    }
});

app.post('/asignarRolesBuscarUsuario', requireAdmin, async (req, res) => {
    try {
        const terminoTrim = (req.body.termino || "").trim().toLowerCase();
        if (!terminoTrim || terminoTrim.length < 2) {
            return res.status(400).json({ Message: "Ingrese al menos 2 caracteres para buscar." });
        }
        const usuarios = await obtenerUsuarios();
        const resultado = usuarios
            .filter((u) =>
                (u.UserName || "").toLowerCase().includes(terminoTrim) ||
                (u.FullName || "").toLowerCase().includes(terminoTrim)
            )
            .slice(0, 20)
            .map((u) => ({ ApplicationUserId: u.Id, UserName: u.UserName, FullName: u.FullName }));
        return res.json(resultado);
    } catch (error) {
        console.error("Error en asignarRolesBuscarUsuario:", error);
        return res.status(500).json({ Message: "Error al buscar usuarios", Error: error.message });
    }
});

app.post('/asignarRolesDeUsuario', requireAdmin, async (req, res) => {
    try {
        const { applicationUserId, sistemaId } = req.body;
        if (!applicationUserId || !sistemaId) {
            return res.status(400).json({ Message: "Seleccione el Sistema y el usuario." });
        }
        const asignaciones = await obtenerAsignaciones();
        const actuales = asignaciones
            .filter((a) =>
                String(a.ApplicationUserId).toLowerCase() === String(applicationUserId).toLowerCase() &&
                String(a.SistemaId).toLowerCase() === String(sistemaId).toLowerCase()
            )
            .map((a) => ({ RoleId: a.ApplicationRoleId, RoleName: a.ApplicationRoleName }));
        return res.json(actuales);
    } catch (error) {
        console.error("Error en asignarRolesDeUsuario:", error);
        return res.status(500).json({ Message: "Error al obtener los roles actuales del usuario", Error: error.message });
    }
});

// Roles del usuario en TODOS los Sistemas de un vistazo (no solo el Sistema seleccionado en el
// paso 2) -- para que el admin vea de entrada en qué Sistemas ya tiene algo asignado antes de
// elegir uno en particular para agregar/quitar.
app.post('/asignarRolesDeUsuarioTodosSistemas', requireAdmin, async (req, res) => {
    try {
        const { applicationUserId } = req.body;
        if (!applicationUserId) {
            return res.status(400).json({ Message: "Seleccione el usuario." });
        }
        const asignaciones = await obtenerAsignaciones();
        const deEsteUsuario = asignaciones.filter((a) =>
            String(a.ApplicationUserId).toLowerCase() === String(applicationUserId).toLowerCase()
        );

        const porSistema = new Map();
        for (const a of deEsteUsuario) {
            if (!porSistema.has(a.SistemaId)) {
                porSistema.set(a.SistemaId, { SistemaId: a.SistemaId, SistemaDescripcion: a.SistemaDescripcion, Roles: [] });
            }
            porSistema.get(a.SistemaId).Roles.push({ RoleId: a.ApplicationRoleId, RoleName: a.ApplicationRoleName });
        }

        const resultado = [...porSistema.values()].sort((a, b) => a.SistemaDescripcion.localeCompare(b.SistemaDescripcion));
        return res.json(resultado);
    } catch (error) {
        console.error("Error en asignarRolesDeUsuarioTodosSistemas:", error);
        return res.status(500).json({ Message: "Error al obtener los roles del usuario en todos los Sistemas", Error: error.message });
    }
});

app.post('/asignarRolesAgregar', requireAdmin, async (req, res) => {
    try {
        const { applicationUserId, roleId, sistemaId } = req.body;
        if (!applicationUserId || !roleId || !sistemaId) {
            return res.status(400).json({ Message: "Seleccione el Sistema, el usuario y el Rol." });
        }

        const resp = await fetch(`${BASE}/api/UserApi/AddRolToUserInSistema`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ApplicationUserId: applicationUserId, RoleId: roleId, SistemaId: sistemaId })
        });
        if (!resp.ok) {
            const errData = await resp.text().catch(() => "");
            console.error(`AddRolToUserInSistema → HTTP ${resp.status}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }
        const data = await resp.json().catch(() => null);
        if (data?.IsValid === false) {
            const mensaje = Array.isArray(data?.Message) ? data.Message.join(" ") : (data?.Message || "Azure rechazó la solicitud.");
            return res.status(400).json({ Message: mensaje });
        }

        invalidar("asignaciones");

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "admin",
            areaLabel: "Administración",
            moduloKey: "asignarRolesCfo",
            moduloLabel: "Asignar Roles CFO",
            accion: "Asignó un rol a un usuario",
            referencia: applicationUserId,
            despues: { SistemaId: sistemaId, RoleId: roleId }
        });

        return res.json({ Message: "Rol asignado con éxito." });
    } catch (error) {
        console.error("Error en asignarRolesAgregar:", error);
        return res.status(500).json({ Message: "Error al asignar el rol", Error: error.message });
    }
});

app.post('/asignarRolesQuitar', requireAdmin, async (req, res) => {
    try {
        const { applicationUserId, roleId, sistemaId } = req.body;
        if (!applicationUserId || !roleId || !sistemaId) {
            return res.status(400).json({ Message: "Seleccione el Sistema, el usuario y el Rol." });
        }

        const resp = await fetch(`${BASE}/api/UserApi/DeleteRoleFromUserInSistema`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ApplicationUserId: applicationUserId, RoleId: roleId, SistemaId: sistemaId })
        });
        if (!resp.ok) {
            const errData = await resp.text().catch(() => "");
            console.error(`DeleteRoleFromUserInSistema → HTTP ${resp.status}:`, errData);
            return res.status(resp.status).json({ Message: "Error al comunicarse con el servicio externo", Detail: errData });
        }
        const data = await resp.json().catch(() => null);
        if (data?.IsValid === false) {
            const mensaje = Array.isArray(data?.Message) ? data.Message.join(" ") : (data?.Message || "Azure rechazó la solicitud.");
            return res.status(400).json({ Message: mensaje });
        }

        invalidar("asignaciones");

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "admin",
            areaLabel: "Administración",
            moduloKey: "asignarRolesCfo",
            moduloLabel: "Asignar Roles CFO",
            accion: "Quitó un rol a un usuario",
            referencia: applicationUserId,
            antes: { SistemaId: sistemaId, RoleId: roleId }
        });

        return res.json({ Message: "Rol removido con éxito." });
    } catch (error) {
        console.error("Error en asignarRolesQuitar:", error);
        return res.status(500).json({ Message: "Error al quitar el rol", Error: error.message });
    }
});

export default app;
