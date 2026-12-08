import { useState, useEffect, useRef } from "react";
import { apiFetch } from "../apiClient.js";
import { useToast } from "../components/Toast.jsx";
import PasswordField from "../components/PasswordField.jsx";

export const meta = {
  label: "Crear Usuario CFO",
  icon: "👤",
  desc: "Crea un usuario/login nuevo en el sistema CFO para una Persona que ya existe",
};

function contrasenaValida(contrasena) {
  return contrasena.length >= 8
    && /[A-Z]/.test(contrasena)
    && /[a-z]/.test(contrasena)
    && /[0-9]/.test(contrasena)
    && /[^A-Za-z0-9]/.test(contrasena);
}

export default function CrearUsuarioCfo() {
  const [correo, setCorreo] = useState("");
  const [validando, setValidando] = useState(false);
  const [personaCoincidencias, setPersonaCoincidencias] = useState([]);
  const [personaSeleccionada, setPersonaSeleccionada] = useState(null);
  const [usuarioYaExiste, setUsuarioYaExiste] = useState(false);
  const [correoError, setCorreoError] = useState(null);
  // Evita relanzar la validación cuando el correo que queda en el input es el mismo que
  // ya se validó con éxito (ej. justo después de validar, o al elegir entre varias
  // coincidencias) -- mismo truco que la búsqueda de Persona por nombre en otros módulos.
  const ultimoValidadoRef = useRef("");

  const [contrasena, setContrasena] = useState("");
  const [confirmarContrasena, setConfirmarContrasena] = useState("");
  const [creando, setCreando] = useState(false);
  const showToast = useToast();

  // Valida el correo automáticamente mientras se escribe (con debounce) y, si existe una
  // sola Persona con ese correo en CFO, selecciona su PersonaId sin que el admin tenga que
  // hacer nada más. El correo real de cada Persona vive en la columna NombreUsuario de
  // dbo.Persona (no hay una columna "Correo" separada) -- confirmado contra datos reales.
  useEffect(() => {
    const correoTrim = correo.trim();
    setPersonaSeleccionada(null);
    setPersonaCoincidencias([]);
    setUsuarioYaExiste(false);
    setCorreoError(null);

    if (!correoTrim || correoTrim === ultimoValidadoRef.current) {
      setValidando(false);
      return;
    }
    setValidando(true);
    const timer = setTimeout(async () => {
      try {
        const resp = await apiFetch(`/crearUsuarioCfoBuscarPersonaPorCorreo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ correo: correoTrim })
        });
        const data = await resp.json().catch(() => null);
        ultimoValidadoRef.current = correoTrim;
        if (!resp.ok) {
          setCorreoError(data?.Message || "No se encontró ninguna Persona en CFO con ese correo.");
          return;
        }
        const personas = Array.isArray(data?.personas) ? data.personas : [];
        setUsuarioYaExiste(!!data?.yaExisteUsuario);
        if (personas.length === 1) {
          setPersonaSeleccionada(personas[0]);
        } else if (personas.length > 1) {
          setPersonaCoincidencias(personas);
        }
      } catch (error) {
        setCorreoError("⚠️ Error de conexión con el servidor al validar el correo");
      } finally {
        setValidando(false);
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [correo]);

  const handleSeleccionarPersona = (p) => {
    setPersonaSeleccionada(p);
    setPersonaCoincidencias([]);
  };

  const handleCrear = async () => {
    const correoTrim = correo.trim();
    if (!personaSeleccionada?.PersonaId) {
      showToast("Ingrese un correo que corresponda a una Persona ya existente en CFO", "warn");
      return;
    }
    if (usuarioYaExiste) {
      showToast("Ya existe un usuario en CFO con ese correo", "warn");
      return;
    }
    if (contrasena !== confirmarContrasena) {
      showToast("Las contraseñas no coinciden", "warn");
      return;
    }
    if (!contrasenaValida(contrasena)) {
      showToast("La contraseña debe tener al menos 8 caracteres, con mayúscula, minúscula, número y carácter especial", "warn");
      return;
    }

    if (!window.confirm(
      `¿Confirma crear el usuario de CFO?\n\n` +
      `Persona: ${personaSeleccionada.Nombre}\nCorreo: ${correoTrim}`
    )) {
      return;
    }

    setCreando(true);
    try {
      const resp = await apiFetch(`/crearUsuarioCfo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ correo: correoTrim, personaId: personaSeleccionada.PersonaId, contrasena, confirmarContrasena })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al crear el usuario", "warn");
        return;
      }
      showToast(data?.Message || "✓ Usuario creado con éxito", "ok");
      setCorreo("");
      ultimoValidadoRef.current = "";
      setPersonaSeleccionada(null);
      setContrasena("");
      setConfirmarContrasena("");
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setCreando(false);
    }
  };

  return (
    <div style={{ maxWidth: "520px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          1. Correo del nuevo usuario
        </div>
        <div className="field" style={{ marginBottom: "10px" }}>
          <input
            type="email"
            value={correo}
            onChange={(e) => setCorreo(e.target.value)}
            placeholder="usuario@grupovesta.net"
            disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
          {validando && <p style={{ fontSize: "12px", color: "#697386", margin: "6px 0 0" }}>Validando correo...</p>}
        </div>

        {correoError && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "8px", padding: "12px 16px", color: "#991b1b", fontSize: "13px" }}>
            {correoError}
          </div>
        )}

        {personaCoincidencias.length > 0 && (
          <>
            <p style={{ fontSize: "12px", color: "#697386", margin: "0 0 8px" }}>
              Hay más de una Persona con este correo en CFO -- seleccione la correcta:
            </p>
            <div className="doc-table-wrap" style={{ marginBottom: "10px", maxHeight: "220px" }}>
              <table className="doc-table" style={{ width: "100%" }}>
                <thead>
                  <tr>
                    <th>Nombre</th>
                    <th>ID Fiscal</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {personaCoincidencias.map((p) => (
                    <tr key={p.PersonaId}>
                      <td>{p.Nombre}</td>
                      <td>{p.IdFiscal}</td>
                      <td style={{ textAlign: "right" }}>
                        <button className="btn soft" type="button" onClick={() => handleSeleccionarPersona(p)} style={{ padding: "4px 10px", fontSize: "12px" }}>
                          Seleccionar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {personaSeleccionada && !usuarioYaExiste && (
          <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "12px 16px", color: "#166534", fontSize: "13px" }}>
            ✓ Persona encontrada: <strong>{personaSeleccionada.Nombre}</strong>
          </div>
        )}

        {usuarioYaExiste && (
          <div style={{ background: "#fef2f2", border: "1px solid #fecaca", borderRadius: "8px", padding: "12px 16px", color: "#991b1b", fontSize: "13px" }}>
            ⚠️ Ya existe un usuario en CFO con ese correo. Si necesita restablecer su contraseña, use el módulo "Reset Contraseña CFO".
          </div>
        )}
      </div>

      {personaSeleccionada && !usuarioYaExiste && (
        <>
          <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
            <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
              2. Contraseña del nuevo usuario
            </div>

            <div className="field" style={{ marginBottom: "14px" }}>
              <label>Contraseña</label>
              <PasswordField
                value={contrasena}
                onChange={(e) => setContrasena(e.target.value)}
                disabled={creando}
                autoComplete="new-password"
                placeholder="Mínimo 8 caracteres: mayúscula, minúscula, número y carácter especial"
              />
            </div>

            <div className="field">
              <label>Confirmar contraseña</label>
              <PasswordField
                value={confirmarContrasena}
                onChange={(e) => setConfirmarContrasena(e.target.value)}
                disabled={creando}
                autoComplete="new-password"
              />
            </div>
          </div>

          <button
            type="button"
            className="btn primary"
            onClick={handleCrear}
            disabled={creando || !personaSeleccionada}
          >
            {creando ? "Creando..." : "Crear Usuario"}
          </button>
        </>
      )}
    </div>
  );
}
