import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Criterio de Solicitud de Permiso",
  icon: "📋",
  desc: "Crear un nuevo criterio de solicitud de permiso",
  kind: "primary",
};

// Buscador genérico con debounce (mismo patrón que en CrearSolicitudAforo.jsx / CrearPersonaColaborador.jsx).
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

function normalizarTexto(texto) {
  return String(texto || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Combobox buscable sobre una lista ya completa en el cliente (mismo patrón que Sitio Vesta/
// Puesto en CrearPersonaColaborador.jsx) -- se usa para Tipo de Documento de Generación porque
// son solo ~40 (se traen todos de una vez en el Init, sin golpear al servidor en cada letra).
function ComboBuscableLocal({ label, placeholder, opciones, getTexto, renderOpcion, renderSeleccion, valor, onSeleccionar, disabled }) {
  const [texto, setTexto] = useState("");
  const [abierto, setAbierto] = useState(false);

  const textoTrim = normalizarTexto(texto);
  const resultados = abierto
    ? (textoTrim ? opciones.filter((o) => normalizarTexto(getTexto(o)).includes(textoTrim)) : opciones)
    : [];

  const handleSeleccionar = (opcion) => {
    setTexto("");
    setAbierto(false);
    onSeleccionar(opcion);
  };

  return (
    <div className="field" style={{ marginBottom: "12px" }}>
      <label>{label}</label>
      <input
        type="text"
        placeholder={placeholder}
        value={texto}
        onChange={(e) => { setTexto(e.target.value); setAbierto(true); if (valor) onSeleccionar(null); }}
        onFocus={() => setAbierto(true)}
        onBlur={() => setTimeout(() => setAbierto(false), 150)}
        disabled={disabled}
        style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
      />

      {resultados.length > 0 && (
        <div className="doc-table-wrap" style={{ marginTop: "8px", maxHeight: "220px" }}>
          <table className="doc-table" style={{ width: "100%" }}>
            <tbody>
              {resultados.map((o) => (
                <tr key={o.Id}>
                  <td>{renderOpcion(o)}</td>
                  <td style={{ textAlign: "right" }}>
                    <button type="button" className="btn soft" onMouseDown={() => handleSeleccionar(o)} style={{ padding: "4px 10px", fontSize: "12px" }}>
                      Seleccionar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {abierto && textoTrim && resultados.length === 0 && (
        <p style={{ fontSize: "12px", color: "#697386", margin: "6px 0 0" }}>Sin coincidencias.</p>
      )}

      {valor && (
        <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "8px 12px", marginTop: "8px", color: "#166534", fontSize: "13px" }}>
          ✓ {renderSeleccion(valor)}
        </div>
      )}
    </div>
  );
}

export default function CrearCriterioSolicitudPermiso() {
  const showToast = useToast();

  const [cargandoInit, setCargandoInit] = useState(true);
  const [tiposDocumentosGeneracion, setTiposDocumentosGeneracion] = useState([]);
  const [tipoDocumentosGeneracion, setTipoDocumentosGeneracion] = useState(null);

  const [cliente, setCliente] = useState(null);
  const [proveedor, setProveedor] = useState(null);
  const [gestorPermisos, setGestorPermisos] = useState(null);

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  useEffect(() => {
    (async () => {
      setCargandoInit(true);
      try {
        const resp = await apiFetch(`/crearCriterioSolicitudPermisoInit`, { method: "POST" });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          showToast(data?.Message || "Error al cargar los catálogos", "warn");
          return;
        }
        setTiposDocumentosGeneracion(data.tiposDocumentosGeneracion || []);
      } catch (error) {
        showToast("⚠️ Error de conexión con el servidor", "warn");
      } finally {
        setCargandoInit(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLimpiar = () => {
    setCliente(null); setProveedor(null); setGestorPermisos(null); setTipoDocumentosGeneracion(null);
    setResultado(null); setErrorCreacion("");
  };

  const puedeCrear = cliente && tipoDocumentosGeneracion && gestorPermisos && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear el Criterio de Solicitud de Permiso?\n\n` +
      `Cliente: ${cliente.Nombre}\n` +
      `Proveedor: ${proveedor?.Nombre || "— (ninguno)"}\n` +
      `Tipo de Documento: ${tipoDocumentosGeneracion.Descripcion}\n` +
      `Gestor de Permisos: ${gestorPermisos.Nombre}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearCriterioSolicitudPermisoCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId: cliente.Id,
          clienteDescripcion: cliente.Nombre,
          proveedorId: proveedor?.Id || null,
          proveedorDescripcion: proveedor?.Nombre || null,
          tipoDocumentosGeneracionId: tipoDocumentosGeneracion.Id,
          tipoDocumentosGeneracionDescripcion: tipoDocumentosGeneracion.Descripcion,
          gestorPermisosId: gestorPermisos.Id,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear el Criterio de Solicitud de Permiso";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Criterio de Solicitud de Permiso creado con éxito", "ok");
      setResultado({ cliente: cliente.Nombre, gestor: gestorPermisos.Nombre });
      handleLimpiar();
    } catch (error) {
      const mensaje = "⚠️ Error de conexión con el servidor";
      setErrorCreacion(mensaje);
      showToast(mensaje, "warn");
    } finally {
      setCreando(false);
    }
  };

  if (cargandoInit) {
    return (
      <div>
        <div className="panel-header">
          <h1>{meta.label}</h1>
          <p>{meta.desc}</p>
        </div>
        <p style={{ color: "#697386" }}>Cargando catálogos...</p>
      </div>
    );
  }

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "900px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Criterio creado para el Cliente <strong>{resultado.cliente}</strong>, asignado al Gestor de Permisos <strong>{resultado.gestor}</strong>.
        </div>
      )}

      {errorCreacion && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
          <strong>⛔ No se pudo crear el Criterio:</strong><br />
          {errorCreacion}
        </div>
      )}

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Cliente y Proveedor
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <BuscadorCombo
            label="Cliente *"
            placeholder="Nombre del Cliente"
            endpoint="crearCriterioSolicitudPermisoBuscarCliente"
            valor={cliente}
            onSeleccionar={setCliente}
            disabled={creando}
            renderOpcion={(c) => <>{c.Nombre} <span style={{ color: "#a3acb9" }}>({c.PaisDescripcion || "—"})</span></>}
            renderSeleccion={(c) => `${c.Nombre}${c.PaisDescripcion ? ` (${c.PaisDescripcion})` : ""}`}
          />

          <BuscadorCombo
            label="Proveedor"
            placeholder="Nombre del Proveedor (opcional)"
            endpoint="crearCriterioSolicitudPermisoBuscarProveedor"
            valor={proveedor}
            onSeleccionar={setProveedor}
            disabled={creando}
            renderOpcion={(p) => <>{p.Nombre} <span style={{ color: "#a3acb9" }}>({p.PaisDescripcion || "—"})</span></>}
            renderSeleccion={(p) => `${p.Nombre}${p.PaisDescripcion ? ` (${p.PaisDescripcion})` : ""}`}
          />
        </div>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Documento y Gestor
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <ComboBuscableLocal
            label="Tipo de Documento de Generación *"
            placeholder="Tipo de Documento de Generación"
            opciones={tiposDocumentosGeneracion}
            getTexto={(t) => t.Descripcion}
            renderOpcion={(t) => t.Descripcion}
            renderSeleccion={(t) => t.Descripcion}
            valor={tipoDocumentosGeneracion}
            onSeleccionar={setTipoDocumentosGeneracion}
            disabled={creando}
          />

          <BuscadorCombo
            label="Gestor de Permisos *"
            placeholder="Nombre del Gestor de Permisos"
            endpoint="crearCriterioSolicitudPermisoBuscarGestor"
            valor={gestorPermisos}
            onSeleccionar={setGestorPermisos}
            disabled={creando}
            renderOpcion={(g) => <>{g.Nombre} {g.SitioVestaNombre ? <span style={{ color: "#a3acb9" }}>({g.SitioVestaNombre})</span> : null}</>}
            renderSeleccion={(g) => g.Nombre}
          />
        </div>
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
