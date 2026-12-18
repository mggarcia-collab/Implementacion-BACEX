import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";

export const meta = {
  label: "Crear Persona (Colaborador)",
  icon: "🧑‍💼",
  desc: "Crear un nuevo Colaborador de Grupo Vesta en Personas",
  kind: "primary",
};

// Buscador genérico con debounce: escribe texto libre, el servidor filtra una lista cacheada
// (Sitio Vesta, Puesto o Jefe Inmediato -- todas listas grandes) y aquí se elige una opción.
// Mismo patrón que la búsqueda de Persona en CrearEspecieFiscal.jsx.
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
    <div className="field" style={{ marginBottom: "10px" }}>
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

// Combobox buscable sobre una lista que ya está completa en el cliente (ej. los 374 Sitio Vesta
// traídos en /crearPersonaColaboradorInit): a diferencia de BuscadorCombo, no golpea al servidor
// -- filtra en el momento por cualquier palabra contenida en el nombre (no solo por el inicio,
// que es como funciona el "saltar al escribir" de un <select> nativo y por lo que a veces no
// aparecía el sitio que se buscaba). Al enfocar con el campo vacío se ve la lista completa
// (ordenada alfabéticamente, como pidió el usuario), y al escribir se va acotando.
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

export default function CrearPersonaColaborador() {
  const [cargandoInit, setCargandoInit] = useState(true);
  const [tiposIdFiscal, setTiposIdFiscal] = useState([]);
  const [areasColaborador, setAreasColaborador] = useState([]);
  const [categoriasColaborador, setCategoriasColaborador] = useState([]);
  const [gruposOperacionales, setGruposOperacionales] = useState([]);
  const [sitiosVesta, setSitiosVesta] = useState([]);
  const [puestos, setPuestos] = useState([]);
  const [grupoPersona, setGrupoPersona] = useState(null);
  const [siguienteCodigoEmpleado, setSiguienteCodigoEmpleado] = useState("");

  const [nombre, setNombre] = useState("");
  const [apellido, setApellido] = useState("");
  const [idFiscal, setIdFiscal] = useState("");
  const [tipoIdFiscalId, setTipoIdFiscalId] = useState("");
  const [fechaNacimiento, setFechaNacimiento] = useState("");
  const [fechaIngreso, setFechaIngreso] = useState("");
  const [cargo, setCargo] = useState("");
  const [carrera, setCarrera] = useState("");
  const [correo, setCorreo] = useState("");
  const [areaColaboradorId, setAreaColaboradorId] = useState("");
  const [categoriaColaboradorId, setCategoriaColaboradorId] = useState("");
  const [grupoOperacionalId, setGrupoOperacionalId] = useState("");

  const [sitioVesta, setSitioVesta] = useState(null);
  const [puesto, setPuesto] = useState(null);
  const [jefeInmediato, setJefeInmediato] = useState(null);

  const [duplicados, setDuplicados] = useState([]);
  const [verificandoDuplicado, setVerificandoDuplicado] = useState(false);

  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const showToast = useToast();

  useEffect(() => {
    (async () => {
      setCargandoInit(true);
      try {
        const resp = await apiFetch(`/crearPersonaColaboradorInit`, { method: "POST" });
        const data = await resp.json().catch(() => null);
        if (!resp.ok) {
          showToast(data?.Message || "Error al cargar los catálogos", "warn");
          return;
        }
        setTiposIdFiscal(data.tiposIdFiscal || []);
        setAreasColaborador(data.areasColaborador || []);
        setCategoriasColaborador(data.categoriasColaborador || []);
        setGruposOperacionales(data.gruposOperacionales || []);
        setSitiosVesta(data.sitiosVesta || []);
        setPuestos(data.puestos || []);
        setGrupoPersona(data.grupoPersona || null);
        setSiguienteCodigoEmpleado(data.siguienteCodigoEmpleado || "");
      } catch (error) {
        showToast("⚠️ Error de conexión con el servidor", "warn");
      } finally {
        setCargandoInit(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Avisa si ya existe un Colaborador con un nombre parecido mientras se escribe -- no bloquea
  // (dos personas distintas pueden compartir nombre), solo alerta para que se revise antes de
  // seguir. Con debounce para no golpear al servidor en cada tecla.
  useEffect(() => {
    const nombreTrim = nombre.trim();
    const apellidoTrim = apellido.trim();
    if (nombreTrim.length < 2 || apellidoTrim.length < 2) {
      setDuplicados([]);
      setVerificandoDuplicado(false);
      return;
    }
    setVerificandoDuplicado(true);
    const timer = setTimeout(async () => {
      try {
        const resp = await apiFetch(`/crearPersonaColaboradorVerificarDuplicado`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ Nombre: nombreTrim, Apellido: apellidoTrim })
        });
        const data = await resp.json().catch(() => null);
        setDuplicados(resp.ok && Array.isArray(data) ? data : []);
      } catch (error) {
        setDuplicados([]);
      } finally {
        setVerificandoDuplicado(false);
      }
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nombre, apellido]);

  // Cuando se selecciona un Puesto, se usa su Descripción como sugerencia de Cargo (puede
  // editarse después) -- en los datos reales ambos valores casi siempre coinciden.
  const handleSeleccionarPuesto = (p) => {
    setPuesto(p);
    if (p && !cargo.trim()) setCargo(p.Descripcion);
  };

  const handleLimpiar = () => {
    setNombre(""); setApellido(""); setIdFiscal(""); setTipoIdFiscalId("");
    setFechaNacimiento(""); setFechaIngreso(""); setCargo(""); setCarrera(""); setCorreo("");
    setAreaColaboradorId(""); setCategoriaColaboradorId(""); setGrupoOperacionalId("");
    setSitioVesta(null); setPuesto(null); setJefeInmediato(null);
    setResultado(null);
  };

  const nombreTrim = nombre.trim();
  const apellidoTrim = apellido.trim();
  const idFiscalTrim = idFiscal.trim();
  const correoTrim = correo.trim();

  const puedeCrear = nombreTrim && apellidoTrim && idFiscalTrim && tipoIdFiscalId && correoTrim
    && fechaIngreso && sitioVesta && areaColaboradorId && categoriaColaboradorId && grupoOperacionalId
    && puesto && !creando;

  const handleCrear = async () => {
    if (!puedeCrear) return;
    const tipoIdFiscal = tiposIdFiscal.find((t) => t.Id === tipoIdFiscalId);
    if (!window.confirm(
      `¿Confirma crear el Colaborador?\n\n` +
      `Nombre: ${nombreTrim} ${apellidoTrim}\nID Fiscal: ${idFiscalTrim}\nCorreo: ${correoTrim}\n` +
      `Sitio: ${sitioVesta.Nombre}\nPuesto: ${puesto.Descripcion}\n` +
      `Código de Empleado: ${siguienteCodigoEmpleado}`
    )) {
      return;
    }
    setCreando(true);
    try {
      const resp = await apiFetch(`/crearPersonaColaborador`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          Nombre: nombreTrim,
          Apellido: apellidoTrim,
          IdFiscal: idFiscalTrim,
          TipoIdFiscalId: tipoIdFiscalId,
          TipoIdFiscalDescripcion: tipoIdFiscal?.Descripcion || "",
          FechaNacimiento: fechaNacimiento || null,
          FechaIngreso: fechaIngreso,
          Cargo: cargo.trim(),
          Carrera: carrera.trim(),
          SitioVestaId: sitioVesta.Id,
          Correo: correoTrim,
          JefeInmediatoId: jefeInmediato?.Id || null,
          AreaColaboradorId: areaColaboradorId,
          CategoriaColaboradorId: categoriaColaboradorId,
          GrupoOperacionalId: grupoOperacionalId,
          PuestoId: puesto.Id,
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al crear el Colaborador", "warn");
        return;
      }
      showToast(data?.Message || "✓ Colaborador creado con éxito", "ok");
      setResultado({ nombre: `${nombreTrim} ${apellidoTrim}`, codigoEmpleado: data?.CodigoEmpleado });
      handleLimpiar();
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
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
          ✓ Colaborador <strong>{resultado.nombre}</strong> creado con éxito (Código de Empleado: <strong>{resultado.codigoEmpleado}</strong>).
        </div>
      )}

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Datos personales
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
          <div className="field">
            <label>Nombre *</label>
            <input type="text" value={nombre} onChange={(e) => setNombre(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Apellido *</label>
            <input type="text" value={apellido} onChange={(e) => setApellido(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>

        {verificandoDuplicado && (
          <p style={{ fontSize: "12px", color: "#697386", margin: "0 0 12px" }}>Verificando si ya existe...</p>
        )}
        {!verificandoDuplicado && duplicados.length > 0 && (
          <div style={{ background: "#fff7ed", border: "1px solid #fdba74", borderRadius: "8px", padding: "10px 14px", marginBottom: "12px", color: "#9a3412", fontSize: "13px" }}>
            ⚠️ Ya existe{duplicados.length > 1 ? "n" : ""} {duplicados.length} colaborador{duplicados.length > 1 ? "es" : ""} con un nombre parecido. Revise antes de continuar:
            <ul style={{ margin: "6px 0 0", paddingLeft: "18px" }}>
              {duplicados.map((d) => (
                <li key={d.Id}>{d.Nombre} {d.Apellido} — ID Fiscal: {d.IdFiscal || "—"} (Código: {d.CodigoEmpleado || "—"})</li>
              ))}
            </ul>
          </div>
        )}
        {!verificandoDuplicado && duplicados.length === 0 && nombre.trim().length >= 2 && apellido.trim().length >= 2 && (
          <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "8px 12px", marginBottom: "12px", color: "#166534", fontSize: "13px" }}>
            ✓ No se encontró ningún Colaborador existente con ese nombre.
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
          <div className="field">
            <label>ID Fiscal (Número de Identidad) *</label>
            <input type="text" value={idFiscal} onChange={(e) => setIdFiscal(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Tipo de ID Fiscal *</label>
            <select value={tipoIdFiscalId} onChange={(e) => setTipoIdFiscalId(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#fff" }}>
              <option value="">Seleccione...</option>
              {tiposIdFiscal.map((t) => (<option key={t.Id} value={t.Id}>{t.Descripcion}</option>))}
            </select>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
          <div className="field">
            <label>Fecha de Nacimiento</label>
            <input type="date" value={fechaNacimiento} onChange={(e) => setFechaNacimiento(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Fecha de Ingreso *</label>
            <input type="date" value={fechaIngreso} onChange={(e) => setFechaIngreso(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>

        <div className="field" style={{ marginBottom: "0" }}>
          <label>Correo *</label>
          <input type="email" placeholder="usuario@grupovesta.net" value={correo} onChange={(e) => setCorreo(e.target.value)} disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
        </div>
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Puesto y ubicación
        </div>

        <ComboBuscableLocal
          label="Sitio Vesta *"
          placeholder="Escriba una palabra del nombre del sitio, o haga clic para ver todos..."
          opciones={sitiosVesta}
          getTexto={(s) => s.Nombre}
          renderOpcion={(s) => <>{s.Nombre} <span style={{ color: "#a3acb9" }}>({s.PaisDescripcion})</span></>}
          renderSeleccion={(s) => `${s.Nombre} (${s.PaisDescripcion})`}
          valor={sitioVesta}
          onSeleccionar={setSitioVesta}
          disabled={creando}
        />

        <ComboBuscableLocal
          label="Puesto *"
          placeholder="Escriba una palabra del nombre del puesto, o haga clic para ver todos..."
          opciones={puestos}
          getTexto={(p) => `${p.Descripcion} ${p.DepartamentoDescripcion}`}
          renderOpcion={(p) => <>{p.Descripcion} <span style={{ color: "#a3acb9" }}>({p.DepartamentoDescripcion})</span></>}
          renderSeleccion={(p) => p.Descripcion}
          valor={puesto}
          onSeleccionar={handleSeleccionarPuesto}
          disabled={creando}
        />

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
          <div className="field">
            <label>Área *</label>
            <select value={areaColaboradorId} onChange={(e) => setAreaColaboradorId(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#fff" }}>
              <option value="">Seleccione...</option>
              {areasColaborador.map((a) => (<option key={a.Id} value={a.Id}>{a.Descripcion}</option>))}
            </select>
          </div>
          <div className="field">
            <label>Categoría *</label>
            <select value={categoriaColaboradorId} onChange={(e) => setCategoriaColaboradorId(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#fff" }}>
              <option value="">Seleccione...</option>
              {categoriasColaborador.map((c) => (<option key={c.Id} value={c.Id}>{c.Descripcion}</option>))}
            </select>
          </div>
        </div>

        <div className="field" style={{ marginBottom: "12px" }}>
          <label>Grupo Operacional *</label>
          <select value={grupoOperacionalId} onChange={(e) => setGrupoOperacionalId(e.target.value)} disabled={creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#fff" }}>
            <option value="">Seleccione...</option>
            {gruposOperacionales.map((g) => (<option key={g.Id} value={g.Id}>{g.Descripcion}</option>))}
          </select>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "12px" }}>
          <div className="field">
            <label>Cargo</label>
            <input type="text" value={cargo} onChange={(e) => setCargo(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
          <div className="field">
            <label>Carrera</label>
            <input type="text" value={carrera} onChange={(e) => setCarrera(e.target.value)} disabled={creando}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }} />
          </div>
        </div>

        <BuscadorCombo
          label="Jefe Inmediato"
          placeholder="Empiece a escribir el nombre del jefe..."
          endpoint="crearPersonaColaboradorBuscarJefe"
          valor={jefeInmediato}
          onSeleccionar={setJefeInmediato}
          disabled={creando}
          renderOpcion={(j) => <>{j.Nombre} {j.Apellido}</>}
          renderSeleccion={(j) => `${j.Nombre} ${j.Apellido}`}
        />
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Asignados automáticamente
        </div>
        <div style={{ fontSize: "13px", color: "#334155" }}>
          Grupo Persona: <strong>{grupoPersona?.Nombre}</strong> · Código de Empleado: <strong>{siguienteCodigoEmpleado}</strong>
        </div>
      </div>

      <div style={{ display: "flex", gap: "10px" }}>
        <button type="button" className="btn primary" onClick={handleCrear} disabled={!puedeCrear}>
          {creando ? "Creando..." : "Crear Colaborador"}
        </button>
        <button type="button" className="btn ghost" onClick={handleLimpiar} disabled={creando}>
          Limpiar
        </button>
      </div>
    </div>
  );
}
