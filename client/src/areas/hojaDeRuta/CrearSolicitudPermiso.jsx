import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Solicitud de Permiso",
  icon: "📝",
  desc: "Crear una nueva solicitud de permiso",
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

function normalizarTexto(texto) {
  return String(texto || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

// Combobox buscable sobre una lista ya completa en el cliente (Tipo de Documento de Generación).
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

function hoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function CrearSolicitudPermiso() {
  const showToast = useToast();

  const [cargandoInit, setCargandoInit] = useState(true);
  const [tiposDocumentosGeneracion, setTiposDocumentosGeneracion] = useState([]);
  const [tipoDocumentosGeneracion, setTipoDocumentosGeneracion] = useState(null);

  const [referencia, setReferencia] = useState("");
  const [buscandoHoja, setBuscandoHoja] = useState(false);
  const [hojaRuta, setHojaRuta] = useState(null);

  const [producto, setProducto] = useState(null);
  const [aduana, setAduana] = useState(null);
  const [creadoPor, setCreadoPor] = useState(null);

  const [fechaRequerida, setFechaRequerida] = useState(hoyISO());
  const [fechaFinal, setFechaFinal] = useState(hoyISO());
  const [descripcion, setDescripcion] = useState("");
  const [registroSanitario, setRegistroSanitario] = useState("");
  const [instrucciones, setInstrucciones] = useState("");
  const [pedidoCliente, setPedidoCliente] = useState("");
  const [contenedor, setContenedor] = useState("");
  const [manifiesto, setManifiesto] = useState("");
  const [totalBultos, setTotalBultos] = useState("");
  const [prioriza, setPrioriza] = useState(false);
  const [aplicaJabonNic, setAplicaJabonNic] = useState(false);
  const [codigoSku, setCodigoSku] = useState("");
  const [descripcionCodSku, setDescripcionCodSku] = useState("");

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  useEffect(() => {
    (async () => {
      setCargandoInit(true);
      try {
        const resp = await apiFetch(`/crearSolicitudPermisoInit`, { method: "POST" });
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

  const handleBuscarHoja = async () => {
    const referenciaTrim = referencia.trim();
    if (!referenciaTrim) {
      showToast("Ingrese la Referencia Operativa (número de Hoja de Ruta)", "warn");
      return;
    }
    setBuscandoHoja(true);
    setHojaRuta(null);
    setProducto(null);
    setAduana(null);
    setPedidoCliente("");
    setTotalBultos("");
    setCodigoSku("");
    setDescripcionCodSku("");
    try {
      const resp = await apiFetch(`/crearSolicitudPermisoPorReferencia`, {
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
      if (data.ProductoId) setProducto({ Id: data.ProductoId, Descripcion: data.ProductoDescripcion || `Producto #${data.ProductoId}` });
      if (data.AduanaId) setAduana({ Id: data.AduanaId, Descripcion: data.AduanaDescripcion });
      if (data.PedidoCliente) setPedidoCliente(data.PedidoCliente);
      if (data.CantidadBultos) setTotalBultos(String(data.CantidadBultos));
      if (data.CodigoSkuCliente) setCodigoSku(data.CodigoSkuCliente);
      if (data.ProductoDescripcion) setDescripcionCodSku(data.ProductoDescripcion);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscandoHoja(false);
    }
  };

  const handleLimpiar = () => {
    setReferencia(""); setHojaRuta(null);
    setTipoDocumentosGeneracion(null); setProducto(null); setAduana(null); setCreadoPor(null);
    setFechaRequerida(hoyISO()); setFechaFinal(hoyISO());
    setDescripcion(""); setRegistroSanitario(""); setInstrucciones(""); setPedidoCliente("");
    setContenedor(""); setManifiesto(""); setTotalBultos("");
    setPrioriza(false); setAplicaJabonNic(false); setCodigoSku(""); setDescripcionCodSku("");
    setResultado(null); setErrorCreacion("");
  };

  const puedeCrear = hojaRuta && !hojaRuta.IsSoftDeleted && tipoDocumentosGeneracion && creadoPor
    && fechaRequerida && fechaFinal && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear la Solicitud de Permiso?\n\n` +
      `Referencia Operativa: ${hojaRuta.NumeroHojaRuta}\n` +
      `Cliente: ${hojaRuta.ClienteDescripcion}\n` +
      `Tipo de Documento: ${tipoDocumentosGeneracion.Descripcion}\n` +
      `Creado por: ${creadoPor.Nombre}\n` +
      `Fecha Requerida: ${fechaRequerida}  ·  Fecha Final: ${fechaFinal}`
    )) {
      return;
    }
    setCreando(true);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearSolicitudPermisoCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tipoDocumentosGeneracionId: tipoDocumentosGeneracion.Id,
          hojaRutaId: hojaRuta.Id,
          numeroHojaRuta: hojaRuta.NumeroHojaRuta,
          productoId: producto?.Id || null,
          descripcion: descripcion.trim(),
          registroSanitario: registroSanitario.trim(),
          fechaRequerida: new Date(fechaRequerida).toISOString(),
          fechaFinal: new Date(fechaFinal).toISOString(),
          instrucciones: instrucciones.trim(),
          clienteId: hojaRuta.ClienteId,
          aduanaIngresoId: aduana?.Id || null,
          aduanaIngresoDescripcion: aduana?.Descripcion || null,
          createdBy: creadoPor.Id,
          createdByNombre: creadoPor.Nombre,
          pedidoCliente: pedidoCliente.trim(),
          prioriza,
          contenedor: contenedor.trim(),
          manifiesto: manifiesto.trim(),
          totalBultos: totalBultos === "" ? 0 : Number(totalBultos),
          aplicaNuevoServicioJabonNic: aplicaJabonNic,
          codigoSku: codigoSku.trim(),
          descripcionCodSku: descripcionCodSku.trim(),
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        const mensaje = data?.Message || "Error al crear la Solicitud de Permiso";
        setErrorCreacion(mensaje);
        showToast(mensaje, "warn");
        return;
      }
      showToast(data?.Message || "✓ Solicitud de Permiso creada con éxito", "ok");
      setResultado({ numeroHojaRuta: hojaRuta.NumeroHojaRuta, creadoPor: creadoPor.Nombre });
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
        <p style={{ fontSize: "12px", color: "#697386", marginTop: "4px" }}>
          * Campo requerido por el sistema de Hoja de Ruta. El resto es opcional.
        </p>
      </div>

      {resultado && (
        <div style={{ background: "#f0fdf9", border: "1px solid #d1fae5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#065f46", fontSize: "13px" }}>
          ✓ Solicitud de Permiso creada para la Hoja de Ruta <strong>{resultado.numeroHojaRuta}</strong>, registrada por <strong>{resultado.creadoPor}</strong>.
        </div>
      )}

      {errorCreacion && (
        <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "14px 16px", marginBottom: "20px", color: "#991b1b", fontSize: "13px" }}>
          <strong>⛔ No se pudo crear la Solicitud:</strong><br />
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
              <>✓ Gestión <strong>{hojaRuta.NumeroGestion}</strong> · Cliente <strong>{hojaRuta.ClienteDescripcion || "—"}</strong></>
            )}
          </div>
        )}
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Documento y responsable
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
            label="Creado por (Gestor) *"
            placeholder="Nombre del Gestor"
            endpoint="crearSolicitudPermisoBuscarGestor"
            valor={creadoPor}
            onSeleccionar={setCreadoPor}
            disabled={creando}
            renderOpcion={(g) => <>{g.Nombre} <span style={{ color: "#a3acb9" }}>({g.Tipo_DisplayName}{g.SitioVestaNombre ? ` · ${g.SitioVestaNombre}` : ""})</span></>}
            renderSeleccion={(g) => `${g.Nombre} (${g.Tipo_DisplayName})`}
          />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <div className="field">
            <label>Fecha Requerida *</label>
            <input type="date" value={fechaRequerida} onChange={(e) => setFechaRequerida(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Fecha Final *</label>
            <input type="date" value={fechaFinal} onChange={(e) => setFechaFinal(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>
        <div className="field" style={{ marginBottom: "0" }}>
          <label>Descripción</label>
          <input type="text" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} disabled={creando}
            placeholder="Descripción de la solicitud (opcional)"
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
        </div>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Producto y Aduana <span style={{ fontWeight: "400", textTransform: "none", letterSpacing: "0" }}>(se completan al buscar la Referencia, editables)</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <BuscadorCombo
            label="Producto"
            placeholder="Nombre del Producto"
            endpoint="crearSolicitudPermisoBuscarProducto"
            valor={producto}
            onSeleccionar={setProducto}
            disabled={creando}
            renderOpcion={(p) => p.Descripcion}
            renderSeleccion={(p) => p.Descripcion}
          />
          <BuscadorCombo
            label="Aduana de Ingreso"
            placeholder="Nombre de la Aduana"
            endpoint="crearSolicitudPermisoBuscarAduana"
            valor={aduana}
            onSeleccionar={setAduana}
            disabled={creando}
            renderOpcion={(a) => a.Descripcion}
            renderSeleccion={(a) => a.Descripcion}
          />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <div className="field">
            <label>Registro Sanitario</label>
            <input type="text" value={registroSanitario} onChange={(e) => setRegistroSanitario(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Pedido Cliente</label>
            <input type="text" value={pedidoCliente} onChange={(e) => setPedidoCliente(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>
        <div className="field" style={{ marginBottom: "0" }}>
          <label>Instrucciones</label>
          <textarea value={instrucciones} onChange={(e) => setInstrucciones(e.target.value)} disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", minHeight: "60px", fontFamily: "inherit" }} />
        </div>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Logística y SKU
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "16px" }}>
          <div className="field">
            <label>Contenedor</label>
            <input type="text" value={contenedor} onChange={(e) => setContenedor(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Manifiesto</label>
            <input type="text" value={manifiesto} onChange={(e) => setManifiesto(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Total Bultos *</label>
            <input type="number" min="0" value={totalBultos} onChange={(e) => setTotalBultos(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <div className="field">
            <label>Código SKU (solo si aplica)</label>
            <input type="text" value={codigoSku} onChange={(e) => setCodigoSku(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Descripción Cód. SKU (solo si aplica)</label>
            <input type="text" value={descripcionCodSku} onChange={(e) => setDescripcionCodSku(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>
        <div style={{ display: "flex", gap: "24px", marginTop: "4px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "14px", cursor: "pointer" }}>
            <input type="checkbox" checked={prioriza} onChange={(e) => setPrioriza(e.target.checked)} disabled={creando} />
            Priorizar *
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "14px", cursor: "pointer" }}>
            <input type="checkbox" checked={aplicaJabonNic} onChange={(e) => setAplicaJabonNic(e.target.checked)} disabled={creando} />
            Aplica Nuevo Servicio Jabón NIC
          </label>
        </div>
      </div>

      <div style={{ display: "flex", gap: "10px" }}>
        <button type="button" className="btn primary" onClick={handleCrear} disabled={!puedeCrear}>
          {creando ? "Creando..." : "Crear Solicitud de Permiso"}
        </button>
        <button type="button" className="btn ghost" onClick={handleLimpiar} disabled={creando}>
          Limpiar
        </button>
      </div>
    </div>
  );
}
