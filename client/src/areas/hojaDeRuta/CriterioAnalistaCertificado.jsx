import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Criterio Analista Certificado",
  icon: "🎓",
  desc: "Criterio de Analista Certificado",
  kind: "primary",
};

// Buscador con debounce contra el servidor (mismo patrón que en los otros módulos de Hoja de Ruta).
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
        <div
          className="doc-table-wrap"
          style={{ marginTop: "8px", maxHeight: "260px" }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {resultados.map((r, i) => (
            <div
              key={r.Id}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px",
                padding: "9px 16px", borderBottom: i < resultados.length - 1 ? "1px solid #edf2f7" : "none",
              }}
            >
              <div style={{ color: "#475569", fontSize: "12.5px" }}>{renderOpcion(r)}</div>
              <button className="btn soft" type="button" onMouseDown={(e) => { e.preventDefault(); handleSeleccionar(r); }} style={{ padding: "4px 10px", fontSize: "12px", flexShrink: 0 }}>
                Seleccionar
              </button>
            </div>
          ))}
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

export default function CriterioAnalistaCertificado() {
  const showToast = useToast();

  const [cliente, setCliente] = useState(null);
  const [proveedor, setProveedor] = useState(null);
  const [gestorDocumentos, setGestorDocumentos] = useState(null);

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  const handleLimpiar = () => {
    setCliente(null); setProveedor(null); setGestorDocumentos(null);
    setResultado(null); setErrorCreacion("");
  };

  const puedeCrear = cliente && proveedor && gestorDocumentos && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear el Criterio de Analista Certificado?\n\n` +
      `Cliente: ${cliente.Nombre}\n` +
      `Proveedor: ${proveedor.Nombre}\n` +
      `Gestor de Documentos: ${gestorDocumentos.Nombre}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/criterioAnalistaCertificadoCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId: cliente.Id,
          clienteDescripcion: cliente.Nombre,
          proveedorId: proveedor.Id,
          proveedorDescripcion: proveedor.Nombre,
          gestorDocumentosId: gestorDocumentos.Id,
          gestorDocumentosNombre: gestorDocumentos.Nombre,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear el Criterio de Analista Certificado";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Criterio de Analista Certificado creado con éxito", "ok");
      setResultado({ cliente: cliente.Nombre, proveedor: proveedor.Nombre, gestor: gestorDocumentos.Nombre });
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
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "720px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
        <p style={{ fontSize: "12px", color: "#697386", marginTop: "4px" }}>
          * Campo requerido por el sistema de Hoja de Ruta.
        </p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Criterio de Analista Certificado creado para el Cliente <strong>{resultado.cliente}</strong>, Proveedor <strong>{resultado.proveedor}</strong>, Gestor de Documentos <strong>{resultado.gestor}</strong>.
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
          endpoint="criterioAnalistaCertificadoBuscarCliente"
          valor={cliente}
          onSeleccionar={setCliente}
          disabled={creando}
          renderOpcion={(c) => <>{c.Nombre} <span style={{ color: "#a3acb9" }}>({c.PaisDescripcion || "—"})</span></>}
          renderSeleccion={(c) => `${c.Nombre}${c.PaisDescripcion ? ` (${c.PaisDescripcion})` : ""}`}
        />

        <BuscadorCombo
          label="Proveedor *"
          placeholder="Nombre del Proveedor"
          endpoint="criterioAnalistaCertificadoBuscarProveedor"
          valor={proveedor}
          onSeleccionar={setProveedor}
          disabled={creando}
          renderOpcion={(p) => <>{p.Nombre} <span style={{ color: "#a3acb9" }}>({p.PaisDescripcion || "—"})</span></>}
          renderSeleccion={(p) => `${p.Nombre}${p.PaisDescripcion ? ` (${p.PaisDescripcion})` : ""}`}
        />

        <BuscadorCombo
          label="Gestor de Documentos *"
          placeholder="Nombre del Gestor de Documentos"
          endpoint="criterioAnalistaCertificadoBuscarGestor"
          valor={gestorDocumentos}
          onSeleccionar={setGestorDocumentos}
          disabled={creando}
          renderOpcion={(g) => <>{g.Nombre} <span style={{ color: "#a3acb9" }}>({g.SitioVestaNombre || "—"})</span></>}
          renderSeleccion={(g) => `${g.Nombre}${g.SitioVestaNombre ? ` (${g.SitioVestaNombre})` : ""}`}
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
