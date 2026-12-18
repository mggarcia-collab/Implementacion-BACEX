import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Criterio Otro Gestor",
  icon: "🗂️",
  desc: "Crear un nuevo Criterio Otro Gestor",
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

export default function CrearCriterioOtroGestor() {
  const showToast = useToast();

  const [ruta, setRuta] = useState(null);
  const [sitio, setSitio] = useState(null);
  const [gestorMerciologico, setGestorMerciologico] = useState(null);
  const [gestorAforos, setGestorAforos] = useState(null);
  const [gestorAforosRespaldo, setGestorAforosRespaldo] = useState(null);

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  const handleLimpiar = () => {
    setRuta(null); setSitio(null);
    setGestorMerciologico(null); setGestorAforos(null); setGestorAforosRespaldo(null);
    setResultado(null); setErrorCreacion("");
  };

  const puedeCrear = ruta && sitio && gestorMerciologico && gestorAforos && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear el Criterio Otro Gestor?\n\n` +
      `Ruta: ${ruta.NombreRuta}\n` +
      `Sitio: ${sitio.Nombre}\n` +
      `Gestor Merciológico: ${gestorMerciologico.Nombre}\n` +
      `Gestor de Aforos: ${gestorAforos.Nombre}\n` +
      `Gestor de Aforos Respaldo: ${gestorAforosRespaldo ? gestorAforosRespaldo.Nombre : "—"}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearCriterioOtroGestorCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rutaId: ruta.Id,
          rutaDescripcion: ruta.NombreRuta,
          sitioId: sitio.Id,
          sitioDescripcion: sitio.Nombre,
          gestorMerciologicoId: gestorMerciologico?.Id || null,
          gestorMerciologicoNombre: gestorMerciologico?.Nombre || null,
          gestorAforosId: gestorAforos?.Id || null,
          gestorAforosNombre: gestorAforos?.Nombre || null,
          gestorAforosRespaldoId: gestorAforosRespaldo?.Id || null,
          gestorAforosRespaldoNombre: gestorAforosRespaldo?.Nombre || null,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear el Criterio Otro Gestor";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Criterio Otro Gestor creado con éxito", "ok");
      setResultado({ ruta: ruta.NombreRuta, sitio: sitio.Nombre });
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
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "960px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
        <p style={{ fontSize: "12px", color: "#697386", marginTop: "4px" }}>
          * Campo requerido por el sistema de Hoja de Ruta.
        </p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Criterio Otro Gestor creado para la Ruta <strong>{resultado.ruta}</strong>, Sitio <strong>{resultado.sitio}</strong>.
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
          label="Ruta *"
          placeholder="Nombre o código de la Ruta"
          endpoint="crearCriterioOtroGestorBuscarRuta"
          valor={ruta}
          onSeleccionar={setRuta}
          disabled={creando}
          renderOpcion={(r) => <>{r.NombreRuta} <span style={{ color: "#a3acb9" }}>({r.CodigoRuta || "—"}{r.ClienteNombre ? ` · ${r.ClienteNombre}` : ""})</span></>}
          renderSeleccion={(r) => `${r.NombreRuta}${r.CodigoRuta ? ` (${r.CodigoRuta})` : ""}${r.ClienteNombre ? ` · ${r.ClienteNombre}` : ""}`}
        />

        <BuscadorCombo
          label="Sitio *"
          placeholder="Nombre del Sitio"
          endpoint="crearCriterioOtroGestorBuscarSitio"
          valor={sitio}
          onSeleccionar={setSitio}
          disabled={creando}
          renderOpcion={(s) => <>{s.Nombre} <span style={{ color: "#a3acb9" }}>({s.PaisNombre || "—"}{s.ClienteNombre ? ` · ${s.ClienteNombre}` : ""})</span></>}
          renderSeleccion={(s) => `${s.Nombre}${s.PaisNombre ? ` (${s.PaisNombre})` : ""}${s.ClienteNombre ? ` · ${s.ClienteNombre}` : ""}`}
        />
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "15px", fontWeight: "700", color: "#1a1f36", marginBottom: "4px" }}>
          Gestores
        </div>
        <div style={{ fontSize: "13px", color: "#697386", marginBottom: "14px" }}>
          El Gestor Merciológico y el Gestor de Aforos son requeridos; el respaldo es opcional.
        </div>

        <BuscadorCombo
          label="Gestor Merciológico *"
          placeholder="Nombre del Gestor Merciológico"
          endpoint="crearCriterioOtroGestorBuscarGestorMerciologico"
          valor={gestorMerciologico}
          onSeleccionar={setGestorMerciologico}
          disabled={creando}
          renderOpcion={(g) => <>{g.Nombre} <span style={{ color: "#a3acb9" }}>({g.SitioVestaNombre || "—"})</span></>}
          renderSeleccion={(g) => `${g.Nombre}${g.SitioVestaNombre ? ` (${g.SitioVestaNombre})` : ""}`}
        />

        <BuscadorCombo
          label="Gestor de Aforos *"
          placeholder="Nombre del Gestor de Aforos"
          endpoint="crearCriterioOtroGestorBuscarGestorAforos"
          valor={gestorAforos}
          onSeleccionar={setGestorAforos}
          disabled={creando}
          renderOpcion={(g) => <>{g.Nombre} <span style={{ color: "#a3acb9" }}>({g.SitioVestaNombre || "—"})</span></>}
          renderSeleccion={(g) => `${g.Nombre}${g.SitioVestaNombre ? ` (${g.SitioVestaNombre})` : ""}`}
        />

        <BuscadorCombo
          label="Gestor de Aforos Respaldo"
          placeholder="Nombre del Gestor de Aforos Respaldo"
          endpoint="crearCriterioOtroGestorBuscarGestorAforos"
          valor={gestorAforosRespaldo}
          onSeleccionar={setGestorAforosRespaldo}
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
