import { Router } from "express";
import sql from "mssql";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { conexion, BasesDeDatos } from "../database/database.js";
import { registrarActividad } from "../database/authDb.js";
import { invalidarCacheUsuariosAsignarRoles } from "./AsignarRolesCfo.routes.js";

const app = Router();
app.use(requireAuth);

// Requisito mínimo de contraseña: 8+ caracteres, mayúscula, minúscula, dígito Y carácter
// especial (a diferencia de ResetPasswordCfo.routes.js, aquí el usuario pidió explícitamente
// exigir también un carácter especial).
function contrasenaValida(contrasena) {
    return typeof contrasena === "string"
        && contrasena.length >= 8
        && /[A-Z]/.test(contrasena)
        && /[a-z]/.test(contrasena)
        && /[0-9]/.test(contrasena)
        && /[^A-Za-z0-9]/.test(contrasena);
}

// vestaauthws no tiene un endpoint para "solo verificar si un correo ya tiene login" --
// TestLoginData es el único que distingue ambos casos de forma confiable: devuelve 400 si el
// correo NO existe como usuario, y 200 (true/false según la contraseña) si SÍ existe. Se le
// manda una contraseña aleatoria que casi con certeza no es la real, así que para un correo que
// sí existe esto va a devolver 200 "false" -- no nos importa el valor, solo que respondió 200
// en vez de 400. Confirmado en vivo: correo inexistente -> 400 "Bad request... Logged and
// Reported."; correo existente + password incorrecta -> 200 "false".
async function existeUsuarioEnCfo(correoTrim) {
    const params = new URLSearchParams({
        Email: correoTrim,
        Password: `NoEsLaReal-${Math.random().toString(36).slice(2)}!9Z`
    });
    const respuesta = await fetch(`https://vestaauthws.azurewebsites.net/api/AccountApi/TestLoginData?${params.toString()}`, {
        method: "POST"
    });
    return respuesta.ok;
}

// Resuelve el PersonaId automáticamente a partir del correo, en vez de que el admin busque
// por nombre: en dbo.Persona (base Personas) el correo real de cada colaborador/contacto se
// guarda en la columna "NombreUsuario" (confirmado contra datos reales -- ej. Persona de
// Kleimer tiene NombreUsuario = "kgvalladares@grupovesta.net"). No es 100% único (hay ~200
// correos duplicados entre Personas distintas, sobre todo contactos externos antiguos), así
// que se devuelven TODAS las coincidencias para que el admin elija si hay más de una, en vez
// de asumir la primera a ciegas. También avisa aquí mismo si ese correo YA tiene un usuario
// creado en CFO, para no dejar siquiera escribir una contraseña en ese caso.
app.post('/crearUsuarioCfoBuscarPersonaPorCorreo', requireAdmin, async (req, res) => {
    try {
        const correoTrim = (req.body.correo || "").trim();
        if (!correoTrim) {
            return res.status(400).json({ Message: "Ingrese un correo para validar." });
        }
        const pool = await conexion(BasesDeDatos.Personas);
        const resultado = await pool.request()
            .input('correo', sql.VarChar, correoTrim)
            .query(`
                SELECT TOP 5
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
                  AND LOWER(LTRIM(RTRIM(NombreUsuario))) = LOWER(@correo)
                ORDER BY Nombre
            `);
        if (resultado.recordset.length === 0) {
            return res.status(404).json({ Message: "No se encontró ninguna Persona en CFO con ese correo." });
        }

        const yaExisteUsuario = await existeUsuarioEnCfo(correoTrim);
        return res.json({ personas: resultado.recordset, yaExisteUsuario });
    } catch (error) {
        console.error("Error en crearUsuarioCfoBuscarPersonaPorCorreo:", error);
        return res.status(500).json({ Message: "Error al validar el correo", Error: error.message });
    }
});

// Crea un usuario/login nuevo en el sistema CFO real (vestaauthws.azurewebsites.net, el mismo
// servicio de identidad de ResetPasswordCfo.routes.js) para una Persona que ya existe en CFO.
// Confirmado en el Swagger de ese servicio (api/AccountApi/PostRegister): el body exige Email,
// PersonaId (GUID de una Persona ya existente) y Password/ConfirmPassword.
app.post('/crearUsuarioCfo', requireAdmin, async (req, res) => {
    try {
        const { correo, personaId, contrasena, confirmarContrasena } = req.body || {};
        const correoTrim = (correo || "").trim();

        if (!correoTrim) {
            return res.status(400).json({ Message: "Ingrese el correo del nuevo usuario." });
        }
        if (!personaId) {
            return res.status(400).json({ Message: "Seleccione la Persona a la que pertenece este usuario." });
        }
        if (contrasena !== confirmarContrasena) {
            return res.status(400).json({ Message: "Las contraseñas no coinciden." });
        }
        if (!contrasenaValida(contrasena)) {
            return res.status(400).json({ Message: "La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula, número y carácter especial." });
        }

        // Revalida aquí (no solo confiar en el chequeo que ya hizo el cliente al validar el
        // correo) que no exista ya un usuario con ese correo en CFO.
        if (await existeUsuarioEnCfo(correoTrim)) {
            return res.status(409).json({ Message: "Ya existe un usuario en CFO con ese correo." });
        }

        const respuesta = await fetch(`https://vestaauthws.azurewebsites.net/api/AccountApi/PostRegister`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                Email: correoTrim,
                PersonaId: personaId,
                Password: contrasena,
                ConfirmPassword: confirmarContrasena
            })
        });

        if (!respuesta.ok) {
            const textoError = await respuesta.text().catch(() => "");
            console.error(`PostRegister → HTTP ${respuesta.status} para ${correoTrim}:`, textoError);
            return res.status(400).json({ Message: "No se pudo crear el usuario. Verifique que el correo no esté ya registrado en CFO." });
        }

        invalidarCacheUsuariosAsignarRoles();

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "admin",
            areaLabel: "Administración",
            moduloKey: "crearUsuarioCfo",
            moduloLabel: "Crear Usuario CFO",
            accion: "Creó usuario en CFO",
            referencia: correoTrim,
            despues: { Correo: correoTrim, PersonaId: personaId }
        });

        return res.json({ Message: "Usuario creado con éxito en CFO." });
    } catch (error) {
        console.error("Error en crearUsuarioCfo:", error);
        return res.status(500).json({ Message: "Error al crear el usuario", Error: error.message });
    }
});

export default app;
