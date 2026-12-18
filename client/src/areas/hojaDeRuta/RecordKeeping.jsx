import { useState } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Record Keeping",
  icon: "🗃️",
  desc: "Record Keeping de la Hoja de Ruta",
  kind: "primary",
};

export default function RecordKeeping() {
  const showToast = useToast();
  const [ejecutando, setEjecutando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [error, setError] = useState("");

  const handleEjecutar = async () => {
    if (!window.confirm(
      "¿Confirma ejecutar la actualización de información para correo de los Documentos Digitalizados?\n\n" +
      "Esta acción se ejecuta contra el sistema real de Hoja de Ruta y puede afectar el envío de correos."
    )) {
      return;
    }
    setEjecutando(true);
    setResultado(null);
    setError("");
    try {
      const resp = await apiFetch(`/recordKeepingEjecutar`, { method: "POST" });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al ejecutar la actualización";
        setError(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Actualización ejecutada con éxito", "ok");
      setResultado(new Date().toLocaleString("es-HN"));
    } catch (err) {
      const mensaje = "⚠️ Error de conexión con el servidor";
      setError(mensaje);
      showToast(mensaje, "warn");
    } finally {
      setEjecutando(false);
    }
  };

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "720px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Última ejecución exitosa: <strong>{resultado}</strong>.
        </div>
      )}

      {error && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
          <strong>⛔ No se pudo ejecutar la actualización:</strong><br />
          {error}
        </div>
      )}

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "15px", fontWeight: "700", color: "#1a1f36", marginBottom: "4px" }}>
          Actualizar información para correo
        </div>
        <div style={{ fontSize: "13px", color: "#697386" }}>
          Este módulo no tiene campos que llenar: ejecuta directamente la actualización de información para correo
          de los Documentos Digitalizados en el sistema de Hoja de Ruta (método <code>ActualizarInfoParaCorreo</code>).
          Úselo solo cuando necesite disparar esa actualización.
        </div>
      </div>

      <div style={{ display: "flex", gap: "10px" }}>
        <button type="button" className="btn primary" onClick={handleEjecutar} disabled={ejecutando}>
          {ejecutando ? "Ejecutando..." : "Ejecutar actualización"}
        </button>
      </div>
    </div>
  );
}
