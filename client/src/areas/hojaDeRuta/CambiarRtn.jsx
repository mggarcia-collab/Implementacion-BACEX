import { useState } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Cambiar RTN",
  icon: "🪪",
  desc: "Cambiar el RTN de una Hoja de Ruta",
  kind: "primary",
};

export default function CambiarRtn() {
  const showToast = useToast();
  const [numeroHojaRuta, setNumeroHojaRuta] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [hojaRuta, setHojaRuta] = useState(null);
  const [rtn, setRtn] = useState("");
  const [actualizando, setActualizando] = useState(false);
  const [actualizado, setActualizado] = useState(false);

  const handleBuscar = async () => {
    if (!numeroHojaRuta.trim()) {
      showToast("Ingrese el número de Hoja de Ruta", "warn");
      return;
    }
    setBuscando(true);
    setHojaRuta(null);
    setActualizado(false);
    setRtn("");
    try {
      const resp = await apiFetch(`/cambiarRtnBuscarHojaRuta`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numeroHojaRuta: numeroHojaRuta.trim() })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "No se encontró esa Hoja de Ruta", "warn");
        return;
      }
      setHojaRuta(data);
      setRtn(data.Rtn || "");
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscando(false);
    }
  };

  const handleLimpiar = () => {
    setNumeroHojaRuta("");
    setHojaRuta(null);
    setRtn("");
    setActualizado(false);
  };

  const puedeGuardar = hojaRuta && rtn.trim() && rtn.trim() !== (hojaRuta.Rtn || "") && !actualizando;

  const handleGuardar = async () => {
    if (!puedeGuardar) return;
    if (!window.confirm(
      `¿Confirma cambiar el RTN de la Hoja de Ruta ${hojaRuta.NumeroHojaRuta}?\n\n` +
      `RTN actual: ${hojaRuta.Rtn || "—"}\nRTN nuevo: ${rtn.trim()}`
    )) {
      return;
    }
    setActualizando(true);
    try {
      const resp = await apiFetch(`/cambiarRtnActualizar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          numeroHojaRuta: hojaRuta.NumeroHojaRuta,
          rtn: rtn.trim(),
          rtnAnterior: hojaRuta.Rtn || null,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al actualizar el RTN", "warn");
        return;
      }
      showToast(data?.Message || "✓ RTN actualizado con éxito", "ok");
      setHojaRuta({ ...hojaRuta, Rtn: rtn.trim() });
      setActualizado(true);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setActualizando(false);
    }
  };

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "720px" }}>
      <div style={{ borderBottom: "1px solid #eaeaea", paddingBottom: "15px", marginBottom: "25px" }}>
        <div className="form-title" style={{ fontSize: "22px", fontWeight: "700", color: "#1a1f36" }}>{meta.label}</div>
        <div className="form-sub" style={{ color: "#697386", marginTop: "4px" }}>{meta.desc}</div>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "24px" }}>
        <label style={{ display: "block", fontSize: "13px", fontWeight: "600", color: "#4f5b66", marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.5px" }}>
          Número de Hoja de Ruta
        </label>
        <div style={{ display: "flex", gap: "12px" }}>
          <input
            type="text"
            placeholder="Ej: CH-CH-H22-902"
            value={numeroHojaRuta}
            onChange={(e) => setNumeroHojaRuta(e.target.value)}
            disabled={buscando}
            onKeyDown={(e) => { if (e.key === "Enter") handleBuscar(); }}
            style={{ flex: 1, padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
          <button className="btn primary" onClick={handleBuscar} disabled={buscando} style={{ padding: "0 20px" }}>
            {buscando ? "Buscando..." : "Buscar"}
          </button>
          <button className="btn ghost" onClick={handleLimpiar} disabled={buscando} style={{ padding: "0 20px" }}>
            Limpiar
          </button>
        </div>
      </div>

      {hojaRuta && (
        <div style={{ background: actualizado ? "#f0fdf4" : "#eef2ff", border: `1px solid ${actualizado ? "#86efac" : "#dbe3fb"}`, borderRadius: "8px", padding: "20px" }}>
          <div style={{ fontSize: "13px", color: "#3730a3", marginBottom: "16px" }}>
            Hoja de Ruta <strong>{hojaRuta.NumeroHojaRuta}</strong>
            {hojaRuta.NumeroGestion ? <> · Gestión <strong>{hojaRuta.NumeroGestion}</strong></> : null}
          </div>

          <label style={{ display: "block", fontSize: "13px", fontWeight: "600", color: "#4f5b66", marginBottom: "6px" }}>
            RTN actual
          </label>
          <div style={{ fontSize: "14px", color: "#1a1f36", marginBottom: "16px" }}>
            {hojaRuta.Rtn || "— (sin RTN registrado)"}
          </div>

          <label style={{ display: "block", fontSize: "13px", fontWeight: "600", color: "#4f5b66", marginBottom: "6px" }}>
            RTN nuevo *
          </label>
          <input
            type="text"
            placeholder="Ingrese el nuevo RTN"
            value={rtn}
            onChange={(e) => setRtn(e.target.value)}
            disabled={actualizando}
            style={{ width: "100%", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", marginBottom: "16px" }}
          />

          <button className="btn primary" onClick={handleGuardar} disabled={!puedeGuardar} style={{ padding: "10px 20px" }}>
            {actualizando ? "Guardando..." : "Guardar RTN"}
          </button>

          {actualizado && (
            <div style={{ marginTop: "14px", fontSize: "13.5px", color: "#166534", fontWeight: "600" }}>
              ✓ RTN actualizado con éxito.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
