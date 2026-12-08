import { useState } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Eliminar Gestión / Referencia",
  icon: "🗑️",
  desc: "Valida y elimina una Gestión o Referencia Operativa en los sistemas relacionados (por ahora: Hoja de Ruta)",
  kind: "danger",
};

function FilaDetalle({ cols }) {
  return (
    <tr>
      {cols.map((c, i) => (
        <td key={i}>{c ?? "—"}</td>
      ))}
    </tr>
  );
}

export default function EliminarGestionReferencia() {
  const showToast = useToast();
  const [valor, setValor] = useState("");
  const [validando, setValidando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [observacionesUad, setObservacionesUad] = useState("");
  const [eliminando, setEliminando] = useState(false);
  const [yaEliminado, setYaEliminado] = useState(false);

  const handleValidar = async () => {
    if (!valor.trim()) {
      showToast("Ingrese un número de Gestión o de Hoja de Ruta", "warn");
      return;
    }
    setValidando(true);
    setResultado(null);
    setYaEliminado(false);
    try {
      const resp = await apiFetch(`/validarEliminacionGestionReferencia`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ valor: valor.trim() })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al validar", "warn");
        return;
      }
      setResultado(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setValidando(false);
    }
  };

  const handleClear = () => {
    setValor("");
    setResultado(null);
    setObservacionesUad("");
    setYaEliminado(false);
  };

  const handleEliminar = async () => {
    if (!observacionesUad.trim()) {
      showToast("Indique la Observación (motivo de la eliminación)", "warn");
      return;
    }
    const hojasRuta = (resultado?.hojasRuta || []).map((h) => h.numeroHojaRuta);
    if (hojasRuta.length === 0) {
      showToast("No hay ninguna Hoja de Ruta para eliminar", "warn");
      return;
    }
    if (!window.confirm(
      `¿Confirma eliminar ${hojasRuta.length === 1 ? "la Hoja de Ruta" : `las ${hojasRuta.length} Hojas de Ruta`} de la Gestión ${resultado.numeroGestion}?\n\nEsta acción no se puede revertir desde aquí.`
    )) {
      return;
    }

    setEliminando(true);
    try {
      const resp = await apiFetch(`/eliminarHojaRutaSolicitudes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ hojasRuta, observacionesUad: observacionesUad.trim() })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok && resp.status !== 207) {
        showToast(data?.Message || "Error al eliminar", "warn");
        return;
      }
      showToast(data?.Message || "✓ Eliminado con éxito", resp.status === 207 ? "warn" : "ok");
      setYaEliminado(true);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setEliminando(false);
    }
  };

  const detalle = resultado?.detalle;
  const hayBloqueo = resultado?.bloqueado;

  // Para poder marcar, hoja por hoja, si tiene solicitud de permiso activa -- aunque el
  // bloqueo sea de otra Hoja de Ruta hermana dentro de la misma Gestión.
  const hojasConSolicitudActiva = new Set([
    ...(detalle?.solicitudesAforo || []).map((s) => s.NumeroHojaRuta),
    ...(detalle?.solicitudGeneracionPorHoja || []).map((s) => s.NumeroHojaRuta),
  ]);

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "100%" }}>
      <div style={{ borderBottom: "1px solid #eaeaea", paddingBottom: "15px", marginBottom: "25px" }}>
        <div className="form-title" style={{ fontSize: "22px", fontWeight: "700", color: "#1a1f36" }}>{meta.label}</div>
        <div className="form-sub" style={{ color: "#697386", marginTop: "4px" }}>{meta.desc}</div>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "24px" }}>
        <label style={{ display: "block", fontSize: "13px", fontWeight: "600", color: "#4f5b66", marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.5px" }}>
          Gestión o Referencia Operativa (Hoja de Ruta)
        </label>
        <div style={{ display: "flex", gap: "12px" }}>
          <input
            type="text"
            placeholder="Ingrese el número de Gestión o de Hoja de Ruta..."
            value={valor}
            onChange={(e) => setValor(e.target.value)}
            disabled={validando}
            style={{ flex: 1, padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
          <button className="btn primary" onClick={handleValidar} disabled={validando} style={{ padding: "0 20px" }}>
            {validando ? "Validando..." : "Validar"}
          </button>
          <button className="btn ghost" onClick={handleClear} disabled={validando} style={{ padding: "0 20px" }}>
            Limpiar
          </button>
        </div>
      </div>

      {resultado && (
        <>
          <div style={{ background: "#eef2ff", border: "1px solid #dbe3fb", borderRadius: "8px", padding: "12px 16px", marginBottom: "18px" }}>
            <span style={{ fontSize: "13px", color: "#3730a3" }}>
              Se identificó como <strong>{resultado.tipo === "gestion" ? "Gestión" : "Referencia Operativa"}</strong> de la Gestión <strong>{resultado.numeroGestion}</strong>,
              {" "}con {resultado.hojasRuta.length} Hoja{resultado.hojasRuta.length !== 1 ? "s" : ""} de Ruta asociada{resultado.hojasRuta.length !== 1 ? "s" : ""}.
            </span>
          </div>

          <div style={{ marginBottom: "20px" }}>
            <div style={{ fontSize: "12px", fontWeight: "700", color: "#4f5b66", marginBottom: "6px" }}>Hojas de Ruta de esta Gestión</div>
            <div className="doc-table-wrap">
              <table className="doc-table">
                <thead><tr><th>Hoja de Ruta</th><th>Estado</th><th>Solicitud de Permiso Activa</th></tr></thead>
                <tbody>
                  {resultado.hojasRuta.map((h, i) => (
                    <tr key={i}>
                      <td>
                        {h.numeroHojaRuta}
                        {h.numeroHojaRuta === valor.trim() && (
                          <span style={{ marginLeft: "8px", fontSize: "11px", color: "#2563eb", fontWeight: "600" }}>(buscada)</span>
                        )}
                      </td>
                      <td>{h.isSoftDeleted ? "Ya eliminada" : "Activa"}</td>
                      <td>
                        {hojasConSolicitudActiva.has(h.numeroHojaRuta) ? (
                          <span style={{ color: "#991b1b", fontWeight: "600" }}>Sí</span>
                        ) : (
                          <span style={{ color: "#166534", fontWeight: "600" }}>No</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(detalle.solicitudGeneracionGestion.length > 0 || detalle.solicitudPago.length > 0) && (
              <p style={{ fontSize: "12px", color: "#92400e", marginTop: "6px" }}>
                ⚠️ Además, la Gestión completa tiene Solicitud de Generación y/o Solicitud de Pago activas a su nivel
                (no ligadas a una Hoja de Ruta en particular) — ver detalle abajo.
              </p>
            )}
          </div>

          {hayBloqueo ? (
            <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "16px", marginBottom: "20px" }}>
              <div style={{ fontSize: "14px", fontWeight: "700", color: "#991b1b", marginBottom: "8px" }}>
                ⛔ No se puede eliminar todavía
              </div>
              <p style={{ fontSize: "13px", color: "#991b1b", marginBottom: "14px" }}>
                Esta Gestión tiene solicitudes de permisos activas. Debe consultar con los encargados de CFO
                si se puede eliminar antes de continuar.
              </p>

              {detalle.solicitudesAforo.length > 0 && (
                <div style={{ marginBottom: "14px" }}>
                  <div style={{ fontSize: "12px", fontWeight: "700", color: "#7f1d1d", marginBottom: "6px" }}>Solicitud de Permisos (Aforos)</div>
                  <div className="doc-table-wrap">
                    <table className="doc-table">
                      <thead><tr><th>Hoja de Ruta</th><th>Gestor</th><th>Estado</th><th>Descripción</th></tr></thead>
                      <tbody>
                        {detalle.solicitudesAforo.map((s, i) => (
                          <FilaDetalle key={i} cols={[s.NumeroHojaRuta, s.GestorNombre, s.Estado_DisplayName, s.Descripcion]} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {detalle.solicitudGeneracionPorHoja.length > 0 && (
                <div style={{ marginBottom: "14px" }}>
                  <div style={{ fontSize: "12px", fontWeight: "700", color: "#7f1d1d", marginBottom: "6px" }}>Solicitud de Generación (por Hoja de Ruta)</div>
                  <div className="doc-table-wrap">
                    <table className="doc-table">
                      <thead><tr><th>Hoja de Ruta</th><th>Gestor</th><th>Estado</th><th>Descripción</th><th>Referencia Pago</th></tr></thead>
                      <tbody>
                        {detalle.solicitudGeneracionPorHoja.map((s, i) => (
                          <FilaDetalle key={i} cols={[s.NumeroHojaRuta, s.GestorNombre, s.Estado_DisplayName, s.Descripcion, s.ReferenciaPago]} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {detalle.solicitudGeneracionGestion.length > 0 && (
                <div style={{ marginBottom: "14px" }}>
                  <div style={{ fontSize: "12px", fontWeight: "700", color: "#7f1d1d", marginBottom: "6px" }}>Solicitud de Generación (a nivel de Gestión)</div>
                  <div className="doc-table-wrap">
                    <table className="doc-table">
                      <thead><tr><th>Observación</th></tr></thead>
                      <tbody>
                        {detalle.solicitudGeneracionGestion.map((s, i) => (
                          <FilaDetalle key={i} cols={[s.SolicitudGeneracionObservacion]} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {detalle.solicitudPago.length > 0 && (
                <div>
                  <div style={{ fontSize: "12px", fontWeight: "700", color: "#7f1d1d", marginBottom: "6px" }}>Solicitud de Pago (a nivel de Gestión)</div>
                  <div className="doc-table-wrap">
                    <table className="doc-table">
                      <thead><tr><th>SolicitudPagoId</th></tr></thead>
                      <tbody>
                        {detalle.solicitudPago.map((s, i) => (
                          <FilaDetalle key={i} cols={[s.SolicitudPagoId]} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : yaEliminado ? (
            <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "16px", color: "#166534", fontSize: "14px", fontWeight: "600" }}>
              ✓ Eliminación completada en Hoja de Ruta.
            </div>
          ) : (
            <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "16px" }}>
              <div style={{ fontSize: "13.5px", color: "#166534", marginBottom: "12px" }}>
                ✓ No se encontraron solicitudes de permisos activas. Se puede proceder a eliminar en Hoja de Ruta.
              </div>

              <label style={{ display: "block", fontSize: "13px", fontWeight: "600", color: "#4f5b66", marginBottom: "6px" }}>
                Observación (motivo de la eliminación)
              </label>
              <textarea
                value={observacionesUad}
                onChange={(e) => setObservacionesUad(e.target.value)}
                disabled={eliminando}
                placeholder="Ej: Gestión cancelada por el cliente, no aplica"
                style={{ width: "100%", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", minHeight: "70px", marginBottom: "14px", fontFamily: "inherit" }}
              />

              <button className="btn danger" onClick={handleEliminar} disabled={eliminando} style={{ padding: "10px 20px" }}>
                {eliminando ? "Eliminando..." : "Eliminar en Hoja de Ruta"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
