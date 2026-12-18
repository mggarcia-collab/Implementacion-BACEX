import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Criterio DTI",
  icon: "📐",
  desc: "Crear un nuevo criterio DTI",
  kind: "primary",
};

// Buscador genérico con debounce (mismo patrón que en los otros módulos de Hoja de Ruta).
function BuscadorCombo({ label, placeholder, endpoint, minLength = 2, renderOpcion, renderSeleccion, valor, onSeleccionar, disabled }) {
  const [texto, setTexto] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [resultados, setResultados] = useState([]);
  const ultimaSeleccionRef = useRef("");

  useEffect(() => {
    const textoTrim = texto.trim();
    if (textoTrim.length < minLength || textoTrim === ultimaSeleccionRef.current) {
      setResultados([]);
      setBuscando(false);
      return;
    }
    setBuscando(true);
    const timer = setTimeout(async () => {
      try {
        const resp = await apiFetch(`/${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: textoTrim })
        });
        const data = await resp.json().catch(() => null);
        setResultados(resp.ok && Array.isArray(data) ? data : []);
      } catch (error) {
        setResultados([]);
      } finally {
        setBuscando(false);
      }
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texto]);

  const handleSeleccionar = (opcion) => {
    ultimaSeleccionRef.current = texto;
    setResultados([]);
    onSeleccionar(opcion);
  };

  return (
    <div className="field" style={{ marginBottom: "12px" }}>
      <label>{label}</label>
      <input
        type="text"
        placeholder={placeholder}
        value={texto}
        onChange={(e) => { setTexto(e.target.value); if (valor) onSeleccionar(null); }}
        disabled={disabled}
        style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
      />
      {buscando && <p style={{ fontSize: "12px", color: "#697386", margin: "6px 0 0" }}>Buscando...</p>}

      {resultados.length > 0 && (
        <div className="doc-table-wrap" style={{ marginTop: "8px", maxHeight: "220px" }}>
          <table className="doc-table" style={{ width: "100%" }}>
            <tbody>
              {resultados.map((r) => (
                <tr key={r.Id}>
                  <td>{renderOpcion(r)}</td>
                  <td style={{ textAlign: "right" }}>
                    <button className="btn soft" type="button" onClick={() => handleSeleccionar(r)} style={{ padding: "4px 10px", fontSize: "12px" }}>
                      Seleccionar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {valor && (
        <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "8px 12px", marginTop: "8px", color: "#166534", fontSize: "13px" }}>
          ✓ {renderSeleccion(valor)}
        </div>
      )}
    </div>
  );
}

export default function CrearCriterioDti() {
  const showToast = useToast();

  const [cliente, setCliente] = useState(null);
  const [gestorDocumentos, setGestorDocumentos] = useState(null);
  const [aduana, setAduana] = useState(null);

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  const handleLimpiar = () => {
    setCliente(null); setGestorDocumentos(null); setAduana(null);
    setResultado(null); setErrorCreacion("");
  };

  const puedeCrear = cliente && gestorDocumentos && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear el Criterio DTI?\n\n` +
      `Cliente: ${cliente.Nombre}\n` +
      `Gestor de Documentos: ${gestorDocumentos.Nombre}\n` +
      `Aduana: ${aduana?.Descripcion || "— (ninguna)"}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearCriterioDtiCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId: cliente.Id,
          clienteDescripcion: cliente.Nombre,
          gestorDocumentosId: gestorDocumentos.Id,
          gestorDocumentosNombre: gestorDocumentos.Nombre,
          aduanaId: aduana?.Id || null,
          aduanaDescripcion: aduana?.Descripcion || null,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear el Criterio DTI";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Criterio DTI creado con éxito", "ok");
      setResultado({ cliente: cliente.Nombre, gestor: gestorDocumentos.Nombre });
      handleLimpiar();
    } catch (error) {
      const mensaje = "⚠️ Error de conexión con el servidor";
      setErrorCreacion(mensaje);
      showToast(mensaje, "warn");
    } finally {
      setCreando(false);
    }
  };

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "640px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
        <p style={{ fontSize: "12px", color: "#697386", marginTop: "4px" }}>
          * Campo requerido por el sistema de Hoja de Ruta. El resto es opcional.
        </p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Criterio DTI creado para el Cliente <strong>{resultado.cliente}</strong>, asignado al Gestor de Documentos <strong>{resultado.gestor}</strong>.
        </div>
      )}

      {errorCreacion && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
          <strong>⛔ No se pudo crear el Criterio:</strong><br />
          {errorCreacion}
        </div>
      )}

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <BuscadorCombo
          label="Cliente *"
          placeholder="Nombre del Cliente"
          endpoint="crearCriterioDtiBuscarCliente"
          valor={cliente}
          onSeleccionar={setCliente}
          disabled={creando}
          renderOpcion={(c) => <>{c.Nombre} <span style={{ color: "#a3acb9" }}>({c.PaisDescripcion || "—"})</span></>}
          renderSeleccion={(c) => `${c.Nombre}${c.PaisDescripcion ? ` (${c.PaisDescripcion})` : ""}`}
        />

        <BuscadorCombo
          label="Gestor de Documentos *"
          placeholder="Nombre del Gestor de Documentos"
          endpoint="crearCriterioDtiBuscarGestor"
          valor={gestorDocumentos}
          onSeleccionar={setGestorDocumentos}
          disabled={creando}
          renderOpcion={(g) => <>{g.Nombre} {g.SitioVestaNombre ? <span style={{ color: "#a3acb9" }}>({g.SitioVestaNombre})</span> : null}</>}
          renderSeleccion={(g) => g.Nombre}
        />

        <BuscadorCombo
          label="Aduana (solo si aplica)"
          placeholder="Nombre de la Aduana"
          endpoint="crearCriterioDtiBuscarAduana"
          valor={aduana}
          onSeleccionar={setAduana}
          disabled={creando}
          renderOpcion={(a) => a.Descripcion}
          renderSeleccion={(a) => a.Descripcion}
        />
      </div>

      <div style={{ display: "flex", gap: "10px" }}>
        <button type="button" className="btn primary" onClick={handleCrear} disabled={!puedeCrear}>
          {creando ? "Creando..." : "Crear Criterio"}
        </button>
        <button type="button" className="btn ghost" onClick={handleLimpiar} disabled={creando}>
          Limpiar
        </button>
      </div>
    </div>
  );
}
