import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear CheckList Sugerido",
  icon: "✅",
  desc: "Crear un nuevo CheckList sugerido",
  kind: "primary",
};

function normalizarTexto(texto) {
  return (texto || "").toString().trim().toLowerCase();
}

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

// Combo filtrado en el cliente para catálogos chicos ya cargados completos (mismo patrón que
// en Crear Criterio de Solicitud de Permiso). Regimen tiene 119 filas, manejable sin buscador.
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
        <div
          className="doc-table-wrap"
          style={{ marginTop: "8px", maxHeight: "260px" }}
          onMouseDown={(e) => e.preventDefault()}
        >
          {resultados.map((o, i) => (
            <div
              key={o.Id}
              style={{
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px",
                padding: "9px 16px", borderBottom: i < resultados.length - 1 ? "1px solid #edf2f7" : "none",
              }}
            >
              <div style={{ color: "#475569", fontSize: "12.5px" }}>{renderOpcion(o)}</div>
              <button type="button" className="btn soft" onMouseDown={(e) => { e.preventDefault(); handleSeleccionar(o); }} style={{ padding: "4px 10px", fontSize: "12px", flexShrink: 0 }}>
                Seleccionar
              </button>
            </div>
          ))}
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

export default function CrearCheckListSugerido() {
  const showToast = useToast();

  const [cargandoInit, setCargandoInit] = useState(true);
  const [regimenes, setRegimenes] = useState([]);
  const [regimen, setRegimen] = useState(null);
  const [tiposDocumento, setTiposDocumento] = useState([]);

  const [cliente, setCliente] = useState(null);
  const [tipoDocumento, setTipoDocumento] = useState(null);
  const [detalles, setDetalles] = useState([]); // [{ TipoDocumentoId, TipoDocumentoDescripcion }]

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  useEffect(() => {
    (async () => {
      setCargandoInit(true);
      try {
        const resp = await apiFetch(`/crearCheckListSugeridoInit`, { method: "POST" });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          showToast(data?.Message || "Error al cargar los catálogos", "warn");
          return;
        }
        setRegimenes(data.regimenes || []);
        setTiposDocumento(data.tiposDocumento || []);
      } catch (error) {
        showToast("⚠️ Error de conexión con el servidor", "warn");
      } finally {
        setCargandoInit(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleLimpiar = () => {
    setCliente(null); setRegimen(null); setTipoDocumento(null); setDetalles([]);
    setResultado(null); setErrorCreacion("");
  };

  const handleAgregarDocumento = () => {
    if (!tipoDocumento) return;
    if (detalles.some((d) => d.TipoDocumentoId === tipoDocumento.Id)) {
      showToast("Ese Tipo de Documento ya está en la lista", "warn");
      return;
    }
    setDetalles((prev) => [...prev, { TipoDocumentoId: tipoDocumento.Id, TipoDocumentoDescripcion: tipoDocumento.Descripcion }]);
    setTipoDocumento(null);
  };

  const handleQuitarDocumento = (tipoDocumentoId) => {
    setDetalles((prev) => prev.filter((d) => d.TipoDocumentoId !== tipoDocumentoId));
  };

  const puedeCrear = cliente && regimen && detalles.length > 0 && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear el CheckList Sugerido?\n\n` +
      `Cliente: ${cliente.Nombre}\n` +
      `Régimen: ${regimen.Codigo} - ${regimen.Descripcion}${regimen.PaisDescripcion ? ` (${regimen.PaisDescripcion})` : ""}\n` +
      `Documentos (${detalles.length}): ${detalles.map((d) => d.TipoDocumentoDescripcion).join(", ")}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearCheckListSugeridoCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId: cliente.Id,
          clienteDescripcion: cliente.Nombre,
          regimenId: regimen.Id,
          regimenCodigo: regimen.Codigo,
          detalles: detalles.map((d) => ({ tipoDocumentoId: d.TipoDocumentoId, tipoDocumentoDescripcion: d.TipoDocumentoDescripcion })),
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear el CheckList Sugerido";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ CheckList Sugerido creado con éxito", "ok");
      setResultado({ cliente: cliente.Nombre, regimen: `${regimen.Codigo} - ${regimen.Descripcion}`, totalDocumentos: detalles.length });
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
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "960px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
        <p style={{ fontSize: "12px", color: "#697386", marginTop: "4px" }}>
          * Campo requerido por el sistema de Hoja de Ruta. El CheckList debe llevar al menos un Tipo de Documento.
        </p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ CheckList Sugerido creado para el Cliente <strong>{resultado.cliente}</strong>, Régimen <strong>{resultado.regimen}</strong>, con {resultado.totalDocumentos} documento{resultado.totalDocumentos !== 1 ? "s" : ""}.
        </div>
      )}

      {errorCreacion && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
          <strong>⛔ No se pudo crear el CheckList:</strong><br />
          {errorCreacion}
        </div>
      )}

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <BuscadorCombo
          label="Cliente *"
          placeholder="Nombre del Cliente"
          endpoint="crearCheckListSugeridoBuscarCliente"
          valor={cliente}
          onSeleccionar={setCliente}
          disabled={creando}
          renderOpcion={(c) => <>{c.Nombre} <span style={{ color: "#a3acb9" }}>({c.PaisDescripcion || "—"})</span></>}
          renderSeleccion={(c) => `${c.Nombre}${c.PaisDescripcion ? ` (${c.PaisDescripcion})` : ""}`}
        />

        <ComboBuscableLocal
          label="Régimen *"
          placeholder="Código o descripción del Régimen"
          opciones={regimenes}
          getTexto={(r) => `${r.Codigo} ${r.Descripcion} ${r.PaisDescripcion || ""}`}
          renderOpcion={(r) => <>{r.Codigo} — {r.Descripcion} <span style={{ color: "#a3acb9" }}>({r.PaisDescripcion || "—"})</span></>}
          renderSeleccion={(r) => `${r.Codigo} - ${r.Descripcion}${r.PaisDescripcion ? ` (${r.PaisDescripcion})` : ""}`}
          valor={regimen}
          onSeleccionar={setRegimen}
          disabled={creando}
        />
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "15px", fontWeight: "700", color: "#1a1f36", marginBottom: "4px" }}>
          Documentos del CheckList *
        </div>
        <div style={{ fontSize: "13px", color: "#697386", marginBottom: "14px" }}>
          Busque y agregue cada Tipo de Documento que debe incluir este CheckList.
        </div>

        <div style={{ display: "flex", gap: "12px", alignItems: "flex-start", flexWrap: "wrap" }}>
          <div style={{ flex: "1 1 260px" }}>
            <ComboBuscableLocal
              label="Tipo de Documento"
              placeholder="Escriba o seleccione el Tipo de Documento"
              opciones={tiposDocumento}
              getTexto={(t) => t.Descripcion}
              renderOpcion={(t) => t.Descripcion}
              renderSeleccion={(t) => t.Descripcion}
              valor={tipoDocumento}
              onSeleccionar={setTipoDocumento}
              disabled={creando}
            />
          </div>
          <button
            type="button"
            className="btn soft"
            onClick={handleAgregarDocumento}
            disabled={!tipoDocumento || creando}
            style={{ marginTop: "28px", padding: "10px 18px", whiteSpace: "nowrap" }}
          >
            + Agregar
          </button>
        </div>

        {detalles.length === 0 ? (
          <p style={{ fontSize: "13px", color: "#697386", marginTop: "4px" }}>Ningún documento agregado todavía.</p>
        ) : (
          <div className="doc-table-wrap" style={{ marginTop: "10px" }}>
            {detalles.map((d, i) => (
              <div
                key={d.TipoDocumentoId}
                style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px",
                  padding: "9px 16px", borderBottom: i < detalles.length - 1 ? "1px solid #edf2f7" : "none",
                }}
              >
                <div style={{ color: "#475569", fontSize: "13px" }}>{d.TipoDocumentoDescripcion}</div>
                <button
                  type="button"
                  className="btn ghost"
                  onClick={() => handleQuitarDocumento(d.TipoDocumentoId)}
                  disabled={creando}
                  style={{ padding: "4px 10px", fontSize: "12px", flexShrink: 0 }}
                >
                  Quitar
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ display: "flex", gap: "10px" }}>
        <button type="button" className="btn primary" onClick={handleCrear} disabled={!puedeCrear}>
          {creando ? "Creando..." : "Crear CheckList"}
        </button>
        <button type="button" className="btn ghost" onClick={handleLimpiar} disabled={creando}>
          Limpiar
        </button>
      </div>
    </div>
  );
}
