import { useState } from "react";
import { apiFetch } from "../apiClient.js";
import { useToast } from "../components/Toast.jsx";
import { useAuth } from "./AuthContext.jsx";
import PasswordField from "../components/PasswordField.jsx";

export const meta = {
  label: "Reset Contraseña CFO",
  icon: "🔑",
  desc: "Resetea la contraseña de un usuario ya creado en el sistema CFO",
};

// Modal de reautenticación: pide la propia contraseña de BAC-EX del admin antes de
// ejecutar el reset real en CFO. Es solo una verificación (el servidor hace un SELECT +
// comparar el hash) -- nunca modifica al usuario de BAC-EX que ya existe, pase lo que pase
// con el resultado. Aparte en su propio cuadro (en vez de un campo más del formulario)
// para que quede claro que es un paso de seguridad distinto, no un dato del reset en sí.
function ModalConfirmarIdentidad({ onCancelar, onConfirmar, enviando }) {
  const { usuario } = useAuth();
  const [miPassword, setMiPassword] = useState("");
  // Truco contra el autocompletado del navegador: un campo "readOnly" nunca se
  // autorrellena con una credencial guardada; se habilita recién al enfocarlo, obligando
  // a que se reescriba la contraseña a mano cada vez que aparece este modal.
  const [bloqueado, setBloqueado] = useState(true);

  const handleConfirmar = () => {
    if (!miPassword) return;
    onConfirmar(miPassword);
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(15, 23, 42, 0.5)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
      onClick={enviando ? undefined : onCancelar}
    >
      <div
        style={{ background: "#fff", borderRadius: "12px", padding: "24px", width: "100%", maxWidth: "380px", boxShadow: "0 12px 40px rgba(0,0,0,0.25)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ fontSize: "16px", fontWeight: "700", color: "#1a1f36", marginBottom: "6px" }}>Confirma tu identidad</div>
        <p style={{ fontSize: "13px", color: "#697386", marginBottom: "16px" }}>
          Por seguridad, antes de resetear la contraseña en CFO escribe tu propia contraseña de BAC-EX.
          Esto solo te verifica a ti: no modifica tu usuario de BAC-EX.
        </p>

        <div className="field" style={{ marginBottom: "14px" }}>
          <label>Usuario de BAC-EX</label>
          <div style={{
            display: "flex", alignItems: "center", gap: "8px", padding: "10px 12px",
            background: "#f3f5f8", border: "1px solid #dcdfe6", borderRadius: "6px",
            fontSize: "14px", color: "#1a1f36"
          }}>
            <span>👤</span>
            <span>{usuario?.nombreUsuario}</span>
          </div>
        </div>

        <div className="field" style={{ marginBottom: "18px" }}>
          <label>Tu contraseña de BAC-EX *</label>
          <PasswordField
            value={miPassword}
            onChange={(e) => setMiPassword(e.target.value)}
            disabled={enviando}
            autoComplete="off"
            readOnly={bloqueado}
            onFocus={() => setBloqueado(false)}
            withIcon
            autoFocus
            placeholder="Escribe tu contraseña (obligatorio)"
          />
        </div>

        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button type="button" className="btn ghost" onClick={onCancelar} disabled={enviando}>Cancelar</button>
          <button type="button" className="btn primary" onClick={handleConfirmar} disabled={enviando || !miPassword}>
            {enviando ? "Verificando..." : "Confirmar y Resetear"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ResetPasswordCfo() {
  const [correo, setCorreo] = useState("");
  const [contrasena, setContrasena] = useState("");
  const [confirmarContrasena, setConfirmarContrasena] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [modalAbierto, setModalAbierto] = useState(false);
  const showToast = useToast();

  const handleAbrirModal = () => {
    const correoTrim = correo.trim();
    if (!correoTrim) { showToast("Ingrese el correo del usuario", "warn"); return; }
    if (contrasena !== confirmarContrasena) { showToast("Las contraseñas no coinciden", "warn"); return; }
    if (contrasena.length < 8 || !/[A-Z]/.test(contrasena) || !/[a-z]/.test(contrasena) || !/[0-9]/.test(contrasena)) {
      showToast("La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula y número", "warn");
      return;
    }
    setModalAbierto(true);
  };

  const handleConfirmarEnModal = async (miPassword) => {
    const correoTrim = correo.trim();
    setEnviando(true);
    try {
      const resp = await apiFetch(`/resetPasswordCfo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ correo: correoTrim, contrasena, confirmarContrasena, miPassword })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al resetear la contraseña", "warn");
        return;
      }
      showToast(data?.Message || "✓ Contraseña actualizada con éxito", "ok");
      setModalAbierto(false);
      setCorreo("");
      setContrasena("");
      setConfirmarContrasena("");
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div style={{ maxWidth: "440px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
      </div>

      <div className="field" style={{ marginBottom: "14px" }}>
        <label>Correo del usuario (CFO)</label>
        <input
          type="email"
          value={correo}
          onChange={(e) => setCorreo(e.target.value)}
          placeholder="usuario@grupovesta.net"
          disabled={enviando}
          style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
        />
      </div>

      <div className="field" style={{ marginBottom: "14px" }}>
        <label>Nueva contraseña</label>
        <PasswordField
          value={contrasena}
          onChange={(e) => setContrasena(e.target.value)}
          disabled={enviando}
          autoComplete="new-password"
          placeholder="Mínimo 8 caracteres, con mayúscula, minúscula y número"
        />
      </div>

      <div className="field" style={{ marginBottom: "20px" }}>
        <label>Confirmar contraseña</label>
        <PasswordField
          value={confirmarContrasena}
          onChange={(e) => setConfirmarContrasena(e.target.value)}
          disabled={enviando}
          autoComplete="new-password"
        />
      </div>

      <button
        type="button"
        className="btn primary"
        onClick={handleAbrirModal}
        disabled={enviando}
      >
        Resetear Contraseña
      </button>

      {modalAbierto && (
        <ModalConfirmarIdentidad
          enviando={enviando}
          onCancelar={() => setModalAbierto(false)}
          onConfirmar={handleConfirmarEnModal}
        />
      )}
    </div>
  );
}
