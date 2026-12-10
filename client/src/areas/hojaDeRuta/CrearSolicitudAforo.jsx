import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Solicitud de Aforo",
  icon: "🧾",
  desc: "Crear una nueva solicitud de aforo en Hoja de Ruta",
  kind: "primary",
};

// Buscador genérico con debounce (mismo patrón que Jefe Inmediato en CrearPersonaColaborador.jsx):
// escribe texto libre, el servidor filtra y aquí se elige una opción de la lista.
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

function hoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function CrearSolicitudAforo() {
  const showToast = useToast();

  const [cargandoInit, setCargandoInit] = useState(true);
  const [tiposSolicitud, setTiposSolicitud] = useState([]);
  const [tipoSolicitudId, setTipoSolicitudId] = useState("");

  const [referencia, setReferencia] = useState("");
  const [buscandoHoja, setBuscandoHoja] = useState(false);
  const [hojaRuta, setHojaRuta] = useState(null);

  const [gestor, setGestor] = useState(null);
  const [fecha, setFecha] = useState(hoyISO());
  const [descripcion, setDescripcion] = useState("");

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  useEffect(() => {
    (async () => {
      setCargandoInit(true);
      try {
        const resp = await apiFetch(`/crearSolicitudAforoInit`, { method: "POST" });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          showToast(data?.Message || "Error al cargar los catálogos", "warn");
          return;
        }
        setTiposSolicitud(data.tiposSolicitud || []);
      } catch (error) {
        showToast("⚠️ Error de conexión con el servidor", "warn");
      } finally {
        setCargandoInit(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleBuscarHoja = async () => {
    const referenciaTrim = referencia.trim();
    if (!referenciaTrim) {
      showToast("Ingrese la Referencia Operativa (número de Hoja de Ruta)", "warn");
      return;
    }
    setBuscandoHoja(true);
    setHojaRuta(null);
    try {
      const resp = await apiFetch(`/crearSolicitudAforoPorReferencia`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referencia: referenciaTrim })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "No se encontró esa Referencia Operativa", "warn");
        return;
      }
      setHojaRuta(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscandoHoja(false);
    }
  };

  const handleLimpiar = () => {
    setReferencia(""); setHojaRuta(null);
    setTipoSolicitudId(""); setGestor(null);
    setFecha(hoyISO()); setDescripcion("");
    setResultado(null); setErrorCreacion("");
  };

  const puedeCrear = hojaRuta && !hojaRuta.IsSoftDeleted && tipoSolicitudId && gestor && fecha && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    const tipoSolicitud = tiposSolicitud.find((t) => String(t.Id) === String(tipoSolicitudId));
    if (!window.confirm(
      `¿Confirma crear la Solicitud de Aforo?\n\n` +
      `Referencia Operativa: ${hojaRuta.NumeroHojaRuta}\n` +
      `Tipo de Solicitud: ${tipoSolicitud?.Descripcion || tipoSolicitudId}\n` +
      `Gestor: ${gestor.Nombre}\n` +
      `Fecha: ${fecha}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearSolicitudAforoCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipoSolicitudId,
          descripcion: descripcion.trim(),
          hojaRutaId: hojaRuta.Id,
          numeroHojaRuta: hojaRuta.NumeroHojaRuta,
          gestorId: gestor.Id,
          gestorNombre: gestor.Nombre,
          fecha: new Date(fecha).toISOString(),
          factura: hojaRuta.Factura || "",
          proveedor: hojaRuta.ProveedorDescripcion || "",
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear la Solicitud de Aforo";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Solicitud de Aforo creada con éxito", "ok");
      setResultado({ numeroHojaRuta: hojaRuta.NumeroHojaRuta, gestor: gestor.Nombre });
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
    <div style={{ maxWidth: "640px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Solicitud de Aforo creada para la Hoja de Ruta <strong>{resultado.numeroHojaRuta}</strong>, asignada a <strong>{resultado.gestor}</strong>.
        </div>
      )}

      {errorCreacion && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
          <strong>⛔ No se pudo crear la Solicitud de Aforo:</strong><br />
          {errorCreacion}
        </div>
      )}

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Referencia Operativa
        </div>
        <div className="field" style={{ marginBottom: "0" }}>
          <label>Número de Hoja de Ruta *</label>
          <div style={{ display: "flex", gap: "10px" }}>
            <input
              type="text"
              placeholder="Ej: HR-00012345"
              value={referencia}
              onChange={(e) => { setReferencia(e.target.value); if (hojaRuta) setHojaRuta(null); }}
              disabled={buscandoHoja || creando}
              style={{ flex: 1, padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
            />
            <button type="button" className="btn primary" onClick={handleBuscarHoja} disabled={buscandoHoja || creando} style={{ padding: "0 20px" }}>
              {buscandoHoja ? "Buscando..." : "Buscar"}
            </button>
          </div>
        </div>

        {hojaRuta && (
          <div style={{
            background: hojaRuta.IsSoftDeleted ? "#fef2f2" : "#f0fdf4",
            border: `1px solid ${hojaRuta.IsSoftDeleted ? "#fca5a5" : "#86efac"}`,
            borderRadius: "8px", padding: "10px 14px", marginTop: "12px",
            color: hojaRuta.IsSoftDeleted ? "#991b1b" : "#166534", fontSize: "13px"
          }}>
            {hojaRuta.IsSoftDeleted ? (
              <>⛔ Esta Hoja de Ruta está eliminada, no se puede crear la Solicitud.</>
            ) : (
              <>
                ✓ Gestión <strong>{hojaRuta.NumeroGestion}</strong> · Cliente <strong>{hojaRuta.ClienteDescripcion || "—"}</strong> · Aduana <strong>{hojaRuta.AduanaDescripcion || "—"}</strong>
                <br />
                Proveedor <strong>{hojaRuta.ProveedorDescripcion || "—"}</strong> · Factura <strong>{hojaRuta.Factura || "—"}</strong>
              </>
            )}
          </div>
        )}
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Datos de la Solicitud
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
          <div className="field">
            <label>Tipo de Solicitud *</label>
            <select value={tipoSolicitudId} onChange={(e) => setTipoSolicitudId(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#fff" }}>
              <option value="">Seleccione...</option>
              {tiposSolicitud.map((t) => (<option key={t.Id} value={t.Id}>{t.Descripcion}</option>))}
            </select>
          </div>
          <div className="field">
            <label>Fecha *</label>
            <input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>

        <BuscadorCombo
          label="Gestor *"
          placeholder="Nombre del Gestor"
          endpoint="crearSolicitudAforoBuscarGestor"
          valor={gestor}
          onSeleccionar={setGestor}
          disabled={creando}
          renderOpcion={(g) => <>{g.Nombre} <span style={{ color: "#a3acb9" }}>({g.Tipo_DisplayName}{g.SitioVestaNombre ? ` · ${g.SitioVestaNombre}` : ""})</span></>}
          renderSeleccion={(g) => `${g.Nombre} (${g.Tipo_DisplayName})`}
        />

        <div className="field" style={{ marginBottom: "0" }}>
          <label>Descripción</label>
          <input type="text" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} disabled={creando}
            placeholder="Observación o detalle de la solicitud (opcional)"
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
        </div>
      </div>

      <div style={{ display: "flex", gap: "10px" }}>
        <button type="button" className="btn primary" onClick={handleCrear} disabled={!puedeCrear}>
          {creando ? "Creando..." : "Crear Solicitud de Aforo"}
        </button>
        <button type="button" className="btn ghost" onClick={handleLimpiar} disabled={creando}>
          Limpiar
        </button>
      </div>
    </div>
  );
}
