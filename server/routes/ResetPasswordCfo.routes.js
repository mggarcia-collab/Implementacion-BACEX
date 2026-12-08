import { Router } from "express";
import bcrypt from "bcryptjs";
import { requireAuth, requireAdmin } from "../middleware/auth.js";
import { authDb, registrarActividad } from "../database/authDb.js";

const app = Router();
app.use(requireAuth);

const MENSAJE_USUARIO_NO_EXISTE = "Usuario No Existe en CFO";

// Requisito mínimo de contraseña calcado del default de ASP.NET Identity (mayúscula,
// minúscula, dígito, 8+ caracteres). Se valida ANTES de llamar la API externa para que,
// si esa llamada falla, la causa casi siempre sea de verdad "el usuario no existe" y no
// una contraseña débil -- vestaauthws devuelve el mismo 400 genérico para ambos casos,
// así que no hay forma de distinguirlos del lado de la respuesta.
function contrasenaValida(contrasena) {
    return typeof contrasena === "string"
        && contrasena.length >= 8
        && /[A-Z]/.test(contrasena)
        && /[a-z]/.test(contrasena)
        && /[0-9]/.test(contrasena);
}

// Resetea la contraseña de un usuario del sistema CFO real (un login totalmente aparte
// del de BAC-EX), contra el servicio de identidad vestaauthws.azurewebsites.net -- el
// mismo que hoy se usa manualmente desde su Swagger (api/AccountApi/ResetPassword).
// Esa API no tiene forma de "solo verificar si existe": ResetPassword es la única
// operación disponible, así que cualquier llamada que SÍ encuentre el correo le cambia
// la contraseña de verdad; por eso el formulario del cliente pide confirmación antes de
// enviar. Confirmado en pruebas: éxito -> 200 "Password reset succeded."; correo
// inexistente -> 400 "Bad request... Logged and Reported." (se traduce al mensaje pedido).
app.post('/resetPasswordCfo', requireAdmin, async (req, res) => {
    try {
        const { correo, contrasena, confirmarContrasena, miPassword } = req.body || {};
        const correoTrim = (correo || "").trim();

        if (!correoTrim) {
            return res.status(400).json({ Message: "Ingrese el correo del usuario." });
        }

        // Reautenticación: por lo sensible de la acción (cambia de inmediato una
        // contraseña real fuera de BAC-EX), se exige que el propio admin vuelva a escribir
        // SU contraseña de BAC-EX -- así una sesión ya abierta y desatendida no basta para
        // usar este módulo. Es solo verificación (SELECT + comparar el hash): nada aquí
        // escribe en la tabla "usuarios", así que el usuario de BAC-EX del admin queda
        // intocable pase lo que pase con el resultado de este chequeo.
        if (!miPassword) {
            return res.status(400).json({ Message: "Ingrese su propia contraseña para confirmar." });
        }
        const yo = authDb.prepare(`SELECT password_hash FROM usuarios WHERE id = ?`).get(req.user.id);
        const miPasswordValida = yo && await bcrypt.compare(miPassword, yo.password_hash);
        if (!miPasswordValida) {
            return res.status(401).json({ Message: "Su contraseña no es correcta." });
        }

        if (contrasena !== confirmarContrasena) {
            return res.status(400).json({ Message: "Las contraseñas no coinciden." });
        }
        if (!contrasenaValida(contrasena)) {
            return res.status(400).json({ Message: "La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula y número." });
        }

        const params = new URLSearchParams({ Email: correoTrim, Password: contrasena, ConfirmPassword: confirmarContrasena });
        const respuesta = await fetch(`https://vestaauthws.azurewebsites.net/api/AccountApi/ResetPassword?${params.toString()}`, {
            method: "POST"
        });

        if (!respuesta.ok) {
            return res.status(404).json({ Message: MENSAJE_USUARIO_NO_EXISTE });
        }

        registrarActividad({
            usuarioId: req.user.id,
            usuarioNombre: req.user.nombreCompleto,
            areaKey: "admin",
            areaLabel: "Administración",
            moduloKey: "resetPasswordCfo",
            moduloLabel: "Reset Contraseña CFO",
            accion: "Reseteó contraseña de usuario CFO",
            referencia: correoTrim,
            despues: { Acción: "Contraseña restablecida" }
        });

        return res.json({ Message: "Contraseña actualizada con éxito." });
    } catch (error) {
        console.error("Error en resetPasswordCfo:", error);
        return res.status(500).json({ Message: "Error al resetear la contraseña", Error: error.message });
    }
});

export default app;
