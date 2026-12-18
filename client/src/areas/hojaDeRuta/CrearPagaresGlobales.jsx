import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Pagarés Globales",
  icon: "💰",
  desc: "Crear pagarés globales",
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
        <div className="doc-table-wrap" style={{ marginTop: "8px", maxHeight: "260px" }} onMouseDown={(e) => e.preventDefault()}>
          {resultados.map((r, i) => (
            <div key={r.Id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", padding: "9px 16px", borderBottom: i < resultados.length - 1 ? "1px solid #edf2f7" : "none" }}>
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

// Combo filtrado en el cliente para catálogos chicos ya cargados completos (Regimen, 119 filas).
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
        <div className="doc-table-wrap" style={{ marginTop: "8px", maxHeight: "260px" }} onMouseDown={(e) => e.preventDefault()}>
          {resultados.map((o, i) => (
            <div key={o.Id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", padding: "9px 16px", borderBottom: i < resultados.length - 1 ? "1px solid #edf2f7" : "none" }}>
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

export default function CrearPagaresGlobales() {
  const showToast = useToast();

  const [cargandoInit, setCargandoInit] = useState(true);
  const [regimenes, setRegimenes] = useState([]);
  const [regimen, setRegimen] = useState(null);

  const [cliente, setCliente] = useState(null);
  const [aduana, setAduana] = useState(null);
  const [valorPagare, setValorPagare] = useState("");
  const [fechaPagare, setFechaPagare] = useState("");
  const [fechaVigencia, setFechaVigencia] = useState("");
  const [moneda, setMoneda] = useState("HNL");
  const [numeroAutentica, setNumeroAutentica] = useState("");
  const [numeroRemision, setNumeroRemision] = useState("");
  const [observacion, setObservacion] = useState("");

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [errorCreacion, setErrorCreacion] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const resp = await apiFetch(`/crearPagaresGlobalesInit`, { method: "POST" });
        const data = await resp.json().catch(() => null);
        if (resp.ok && data) {
          setRegimenes(data.regimenes || []);
          setAduanasSugeridas(data.aduanas || []);
        }
      } catch (error) {
        showToast("⚠️ Error al cargar los catálogos", "warn");
      } finally {
        setCargandoInit(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const puedeCrear = cliente && regimen && aduana && String(valorPagare).trim() && fechaPagare && fechaVigencia && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    if (!window.confirm(
      `¿Confirma crear el Pagaré Global?\n\nCliente: ${cliente.Nombre}\nRégimen: ${regimen.Codigo} - ${regimen.Descripcion}\nAduana: ${aduana.Descripcion}\nValor: ${valorPagare} ${moneda || ""}`
    )) {
      return;
    }
    setCreando(true);
    setResultado(null);
    setErrorCreacion("");
    try {
      const resp = await apiFetch(`/crearPagaresGlobalesCrear`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clienteId: cliente.Id,
          clienteDescripcion: cliente.Nombre,
          regimenId: regimen.Id,
          regimenCodigo: regimen.Codigo,
          aduanaId: aduana.Id,
          aduanaDescripcion: aduana.Descripcion,
          valorPagare: Number(valorPagare),
          fechaPagare: new Date(fechaPagare).toISOString(),
          fechaVigencia: new Date(fechaVigencia).toISOString(),
          moneda: moneda.trim() || null,
          numeroAutentica: numeroAutentica.trim() || null,
          numeroRemision: numeroRemision.trim() || null,
          observacion: observacion.trim() || null,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setErrorCreacion(data?.Message || "Error al crear el Pagaré Global");
        showToast(data?.Message || "Error al crear el Pagaré Global", "warn");
        return;
      }
      showToast(data?.Message || "✓ Pagaré Global creado con éxito", "ok");
      setResultado({ Cliente: cliente.Nombre, Regimen: `${regimen.Codigo} - ${regimen.Descripcion}`, Aduana: aduana.Descripcion, Valor: `${valorPagare} ${moneda || ""}` });
      setCliente(null);
      setRegimen(null);
      setAduana(null);
      setValorPagare("");
      setFechaPagare("");
      setFechaVigencia("");
      setNumeroAutentica("");
      setNumeroRemision("");
      setObservacion("");
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setCreando(false);
    }
  };

  if (cargandoInit) {
    return <div className="form-wrap" style={{ maxWidth: "720px" }}>Cargando catálogos...</div>;
  }

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "720px" }}>
      <div style={{ borderBottom: "1px solid #eaeaea", paddingBottom: "15px", marginBottom: "25px" }}>
        <div className="form-title" style={{ fontSize: "22px", fontWeight: "700", color: "#1a1f36" }}>{meta.label}</div>
        <div className="form-sub" style={{ color: "#697386", marginTop: "4px" }}>{meta.desc}</div>
      </div>

      <BuscadorCombo
        label="Cliente *"
        placeholder="Nombre del Cliente"
        endpoint="crearPagaresGlobalesBuscarCliente"
        valor={cliente}
        onSeleccionar={setCliente}
        disabled={creando}
        renderOpcion={(c) => <>{c.Nombre} <span style={{ color: "#a3acb9" }}>({c.RazonSocial || "—"}{c.PaisDescripcion ? ` · ${c.PaisDescripcion}` : ""})</span></>}
        renderSeleccion={(c) => `${c.Nombre}${c.RazonSocial ? ` (${c.RazonSocial})` : ""}`}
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

      <BuscadorCombo
        label="Aduana *"
        placeholder="Nombre de la Aduana"
        endpoint="crearPagaresGlobalesBuscarAduana"
        valor={aduana}
        onSeleccionar={setAduana}
        disabled={creando}
        renderOpcion={(a) => a.Descripcion}
        renderSeleccion={(a) => a.Descripcion}
      />

      <div style={{ display: "flex", gap: "12px" }}>
        <div className="field" style={{ marginBottom: "12px", flex: 1 }}>
          <label>Valor del Pagaré *</label>
          <input
            type="number"
            step="0.01"
            min="0"
            placeholder="0.00"
            value={valorPagare}
            onChange={(e) => setValorPagare(e.target.value)}
            disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
        </div>
        <div className="field" style={{ marginBottom: "12px", width: "110px" }}>
          <label>Moneda</label>
          <input
            type="text"
            placeholder="HNL"
            value={moneda}
            onChange={(e) => setMoneda(e.target.value)}
            disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
        </div>
      </div>

      <div style={{ display: "flex", gap: "12px" }}>
        <div className="field" style={{ marginBottom: "12px", flex: 1 }}>
          <label>Fecha del Pagaré *</label>
          <input
            type="date"
            value={fechaPagare}
            onChange={(e) => setFechaPagare(e.target.value)}
            disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
        </div>
        <div className="field" style={{ marginBottom: "12px", flex: 1 }}>
          <label>Fecha de Vigencia *</label>
          <input
            type="date"
            value={fechaVigencia}
            onChange={(e) => setFechaVigencia(e.target.value)}
            disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
        </div>
      </div>

      <div className="field" style={{ marginBottom: "12px" }}>
        <label>Número de Autentica</label>
        <input
          type="text"
          value={numeroAutentica}
          onChange={(e) => setNumeroAutentica(e.target.value)}
          disabled={creando}
          style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
        />
      </div>

      <div className="field" style={{ marginBottom: "12px" }}>
        <label>Número de Remisión</label>
        <input
          type="text"
          value={numeroRemision}
          onChange={(e) => setNumeroRemision(e.target.value)}
          disabled={creando}
          style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
        />
      </div>

      <div className="field" style={{ marginBottom: "20px" }}>
        <label>Observación</label>
        <textarea
          value={observacion}
          onChange={(e) => setObservacion(e.target.value)}
          disabled={creando}
          style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", minHeight: "70px", fontFamily: "inherit" }}
        />
      </div>

      <button className="btn primary" onClick={handleCrear} disabled={!puedeCrear} style={{ padding: "10px 20px" }}>
        {creando ? "Creando..." : "Crear Pagaré Global"}
      </button>

      {errorCreacion && (
        <div style={{ marginTop: "14px", background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: "8px", padding: "12px 16px", color: "#991b1b", fontSize: "13px" }}>
          ⛔ {errorCreacion}
        </div>
      )}

      {resultado && (
        <div style={{ marginTop: "14px", background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "12px 16px", color: "#166534", fontSize: "13.5px" }}>
          ✓ Pagaré Global creado: {resultado.Cliente} · {resultado.Regimen} · {resultado.Aduana} · {resultado.Valor}
        </div>
      )}
    </div>
  );
}
