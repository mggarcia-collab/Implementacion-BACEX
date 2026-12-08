import { useState, useEffect, useRef } from "react";
import { apiFetch } from "../apiClient.js";
import { useToast } from "../components/Toast.jsx";

export const meta = {
  label: "Asignar Roles CFO",
  icon: "🛡️",
  desc: "Asignar o quitar roles de un usuario en un Sistema de Vesta (AddRolToUserInSistema)",
};

// Combobox con búsqueda local sobre un catálogo ya cargado (los Roles, cientos de opciones) --
// mismo patrón que CampoConSugerencias en CambioCanalSalesOrder.jsx, pero filtrando por texto
// en vez de mostrar siempre todo (aquí sí haría falta una lista gigante sin filtro).
function BuscadorRol({ roles, value, onChange, disabled }) {
  const [texto, setTexto] = useState("");
  const [abierto, setAbierto] = useState(false);
  const contenedorRef = useRef(null);

  const rolSeleccionado = roles.find((r) => r.Id === value) || null;
  const mostrar = texto || rolSeleccionado?.Name || "";

  const filtrados = texto
    ? roles.filter((r) => r.Name.toLowerCase().includes(texto.toLowerCase())).slice(0, 50)
    : roles.slice(0, 50);

  const handleSeleccionar = (rol) => {
    onChange(rol.Id);
    setTexto("");
    setAbierto(false);
  };

  return (
    <div ref={contenedorRef} style={{ position: "relative" }}>
      <input
        type="text"
        value={mostrar}
        onChange={(e) => { setTexto(e.target.value); onChange(""); }}
        onFocus={() => setAbierto(true)}
        onBlur={(e) => {
          if (!contenedorRef.current?.contains(e.relatedTarget)) setAbierto(false);
        }}
        placeholder="Escriba para buscar un Rol..."
        disabled={disabled}
        style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
      />
      {abierto && filtrados.length > 0 && (
        <div style={{
          position: "absolute", zIndex: 20, top: "100%", left: 0, right: 0,
          background: "#fff", border: "1px solid #dcdfe6", borderRadius: "6px",
          maxHeight: "220px", overflowY: "auto", boxShadow: "0 8px 24px rgba(0,0,0,0.12)", marginTop: "4px"
        }}>
          {filtrados.map((r) => (
            <div
              key={r.Id}
              onMouseDown={(e) => { e.preventDefault(); handleSeleccionar(r); }}
              style={{ padding: "8px 12px", fontSize: "13px", cursor: "pointer", borderBottom: "1px solid #f1f5f9" }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#f8f9fa")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "#fff")}
            >
              {r.Name}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AsignarRolesCfo() {
  const [sistemas, setSistemas] = useState([]);
  const [sistemaId, setSistemaId] = useState("");
  const [roles, setRoles] = useState([]);
  const [cargandoCatalogos, setCargandoCatalogos] = useState(true);

  const [terminoUsuario, setTerminoUsuario] = useState("");
  const [buscandoUsuario, setBuscandoUsuario] = useState(false);
  const [usuarioResultados, setUsuarioResultados] = useState([]);
  const [usuarioSeleccionado, setUsuarioSeleccionado] = useState(null);
  const ultimaBusquedaRef = useRef("");

  const [rolesActuales, setRolesActuales] = useState([]);
  const [cargandoRolesActuales, setCargandoRolesActuales] = useState(false);
  const [quitandoIds, setQuitandoIds] = useState(() => new Set());

  const [rolesTodosSistemas, setRolesTodosSistemas] = useState([]);
  const [cargandoRolesTodosSistemas, setCargandoRolesTodosSistemas] = useState(false);

  const [rolAAgregar, setRolAAgregar] = useState("");
  const [agregando, setAgregando] = useState(false);
  // Solo se pregunta "¿Confirma asignar...?" la primera vez que se agrega un Rol en esta
  // sesión de la pantalla -- a partir de ahí se asigna directo, sin volver a preguntar.
  const yaConfirmoAgregarRef = useRef(false);

  const showToast = useToast();

  // Carga inicial: Sistemas y catálogo de Roles, una sola vez. Preselecciona "Cfo.Ws" si
  // existe (el caso de uso principal de este módulo) pero deja cambiarlo libremente.
  useEffect(() => {
    (async () => {
      try {
        const [respSistemas, respRoles] = await Promise.all([
          apiFetch(`/asignarRolesSistemas`),
          apiFetch(`/asignarRolesCatalogo`),
        ]);
        const datosSistemas = await respSistemas.json().catch(() => []);
        const datosRoles = await respRoles.json().catch(() => []);
        const listaSistemas = Array.isArray(datosSistemas) ? datosSistemas : [];
        setSistemas([...listaSistemas].sort((a, b) => a.Descripcion.localeCompare(b.Descripcion)));
        setRoles(Array.isArray(datosRoles) ? datosRoles : []);
        const cfo = listaSistemas.find((s) => s.Descripcion === "Cfo.Ws");
        setSistemaId(cfo?.Id || listaSistemas[0]?.Id || "");
      } catch (error) {
        showToast("⚠️ Error al cargar Sistemas/Roles", "warn");
      } finally {
        setCargandoCatalogos(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Autocompletado de usuario (debounce), igual que las búsquedas de Persona en otros módulos.
  useEffect(() => {
    const terminoTrim = terminoUsuario.trim();
    if (terminoTrim.length < 2 || terminoTrim === ultimaBusquedaRef.current) {
      setUsuarioResultados([]);
      setBuscandoUsuario(false);
      return;
    }
    setBuscandoUsuario(true);
    const timer = setTimeout(async () => {
      try {
        const resp = await apiFetch(`/asignarRolesBuscarUsuario`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ termino: terminoTrim })
        });
        const data = await resp.json().catch(() => null);
        setUsuarioResultados(resp.ok && Array.isArray(data) ? data : []);
      } catch (error) {
        setUsuarioResultados([]);
      } finally {
        setBuscandoUsuario(false);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [terminoUsuario]);

  const cargarRolesActuales = async (applicationUserId, sistemaIdActual) => {
    if (!applicationUserId || !sistemaIdActual) return;
    setCargandoRolesActuales(true);
    try {
      const resp = await apiFetch(`/asignarRolesDeUsuario`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationUserId, sistemaId: sistemaIdActual })
      });
      const data = await resp.json().catch(() => []);
      setRolesActuales(resp.ok && Array.isArray(data) ? data : []);
    } catch (error) {
      setRolesActuales([]);
    } finally {
      setCargandoRolesActuales(false);
    }
  };

  // Resumen de en qué Sistemas tiene ya algo asignado el usuario, sin importar cuál esté
  // seleccionado en el paso de abajo -- para verlo de entrada apenas se elige el usuario.
  const cargarRolesTodosSistemas = async (applicationUserId) => {
    if (!applicationUserId) return;
    setCargandoRolesTodosSistemas(true);
    try {
      const resp = await apiFetch(`/asignarRolesDeUsuarioTodosSistemas`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationUserId })
      });
      const data = await resp.json().catch(() => []);
      setRolesTodosSistemas(resp.ok && Array.isArray(data) ? data : []);
    } catch (error) {
      setRolesTodosSistemas([]);
    } finally {
      setCargandoRolesTodosSistemas(false);
    }
  };

  // Al cambiar de usuario, se refresca el resumen de todos los Sistemas.
  useEffect(() => {
    if (usuarioSeleccionado) {
      cargarRolesTodosSistemas(usuarioSeleccionado.ApplicationUserId);
    } else {
      setRolesTodosSistemas([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usuarioSeleccionado]);

  // Al cambiar de usuario o de Sistema, se refresca la lista de roles actuales del Sistema
  // seleccionado (la que permite agregar/quitar).
  useEffect(() => {
    if (usuarioSeleccionado && sistemaId) {
      cargarRolesActuales(usuarioSeleccionado.ApplicationUserId, sistemaId);
    } else {
      setRolesActuales([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usuarioSeleccionado, sistemaId]);

  const handleSeleccionarUsuario = (u) => {
    setUsuarioSeleccionado(u);
    setUsuarioResultados([]);
    ultimaBusquedaRef.current = u.UserName || u.FullName || "";
    setTerminoUsuario(u.UserName || u.FullName || "");
  };

  const handleCambiarTerminoUsuario = (valor) => {
    setTerminoUsuario(valor);
    if (usuarioSeleccionado) setUsuarioSeleccionado(null);
  };

  const sistemaActual = sistemas.find((s) => s.Id === sistemaId) || null;

  const handleAgregarRol = async () => {
    if (!usuarioSeleccionado || !sistemaId || !rolAAgregar) {
      showToast("Seleccione Sistema, usuario y Rol", "warn");
      return;
    }
    const rol = roles.find((r) => r.Id === rolAAgregar);
    if (rolesActuales.some((r) => r.RoleId === rolAAgregar)) {
      showToast("Ese usuario ya tiene ese Rol asignado en este Sistema", "warn");
      return;
    }
    if (!yaConfirmoAgregarRef.current) {
      if (!window.confirm(`¿Confirma asignar el Rol "${rol?.Name}" a ${usuarioSeleccionado.FullName || usuarioSeleccionado.UserName} en "${sistemaActual?.Descripcion}"?`)) {
        return;
      }
      yaConfirmoAgregarRef.current = true;
    }
    setAgregando(true);
    try {
      const resp = await apiFetch(`/asignarRolesAgregar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationUserId: usuarioSeleccionado.ApplicationUserId, roleId: rolAAgregar, sistemaId })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al asignar el rol", "warn");
        return;
      }
      showToast(data?.Message || "✓ Rol asignado con éxito", "ok");
      setRolAAgregar("");
      await Promise.all([
        cargarRolesActuales(usuarioSeleccionado.ApplicationUserId, sistemaId),
        cargarRolesTodosSistemas(usuarioSeleccionado.ApplicationUserId),
      ]);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setAgregando(false);
    }
  };

  const handleQuitarRol = async (rol) => {
    if (!window.confirm(`¿Confirma quitar el Rol "${rol.RoleName}" de ${usuarioSeleccionado.FullName || usuarioSeleccionado.UserName} en "${sistemaActual?.Descripcion}"?`)) {
      return;
    }
    setQuitandoIds((prev) => new Set(prev).add(rol.RoleId));
    try {
      const resp = await apiFetch(`/asignarRolesQuitar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationUserId: usuarioSeleccionado.ApplicationUserId, roleId: rol.RoleId, sistemaId })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al quitar el rol", "warn");
        return;
      }
      showToast(data?.Message || "✓ Rol removido con éxito", "ok");
      await Promise.all([
        cargarRolesActuales(usuarioSeleccionado.ApplicationUserId, sistemaId),
        cargarRolesTodosSistemas(usuarioSeleccionado.ApplicationUserId),
      ]);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setQuitandoIds((prev) => {
        const next = new Set(prev);
        next.delete(rol.RoleId);
        return next;
      });
    }
  };

  return (
    <div style={{ maxWidth: "680px" }}>
      <div className="panel-header">
        <h1>{meta.label}</h1>
        <p>{meta.desc}</p>
      </div>

      {cargandoCatalogos ? (
        <p style={{ color: "#697386", fontSize: "14px" }}>Cargando Sistemas y Roles...</p>
      ) : (
        <>
          <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
            <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
              1. Usuario (correo o nombre)
            </div>
            <input
              type="text"
              placeholder="Empiece a escribir el correo o nombre..."
              value={terminoUsuario}
              onChange={(e) => handleCambiarTerminoUsuario(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", marginBottom: "10px" }}
            />
            {buscandoUsuario && <p style={{ fontSize: "12px", color: "#697386", margin: "0 0 10px" }}>Buscando...</p>}

            {usuarioResultados.length > 0 && (
              <div className="doc-table-wrap" style={{ marginBottom: "10px", maxHeight: "220px" }}>
                <table className="doc-table" style={{ width: "100%" }}>
                  <thead>
                    <tr>
                      <th>Nombre</th>
                      <th>Correo / Usuario</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {usuarioResultados.map((u) => (
                      <tr key={u.ApplicationUserId}>
                        <td>{u.FullName}</td>
                        <td>{u.UserName}</td>
                        <td style={{ textAlign: "right" }}>
                          <button className="btn soft" type="button" onClick={() => handleSeleccionarUsuario(u)} style={{ padding: "4px 10px", fontSize: "12px" }}>
                            Seleccionar
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {usuarioSeleccionado && (
              <div style={{ background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "12px 16px", color: "#166534", fontSize: "13px" }}>
                ✓ Usuario seleccionado: <strong>{usuarioSeleccionado.FullName}</strong> ({usuarioSeleccionado.UserName})
              </div>
            )}
          </div>

          {usuarioSeleccionado && (
            <>
              <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
                <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
                  2. Roles actuales en todos los Sistemas
                </div>
                {cargandoRolesTodosSistemas ? (
                  <p style={{ fontSize: "13px", color: "#697386", margin: 0 }}>Cargando...</p>
                ) : rolesTodosSistemas.length === 0 ? (
                  <p style={{ fontSize: "13px", color: "#697386", margin: 0 }}>Este usuario no tiene ningún Rol asignado en ningún Sistema todavía.</p>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    {rolesTodosSistemas.map((s) => (
                      <div key={s.SistemaId}>
                        <div style={{ fontSize: "13px", fontWeight: "700", color: "#1a1f36", marginBottom: "6px" }}>
                          {s.SistemaDescripcion}
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                          {s.Roles.map((r) => (
                            <span key={r.RoleId} style={{
                              background: "#f1f5f9", color: "#334155", borderRadius: "999px",
                              padding: "3px 10px", fontSize: "12.5px", fontWeight: "600"
                            }}>
                              {r.RoleName}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
                <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
                  3. Sistema
                </div>
                <select
                  value={sistemaId}
                  onChange={(e) => setSistemaId(e.target.value)}
                  style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#fff" }}
                >
                  {sistemas.map((s) => (
                    <option key={s.Id} value={s.Id}>{s.Descripcion} ({s.TipoSistema})</option>
                  ))}
                </select>
              </div>

              <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
                <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
                  4. Roles actuales en "{sistemaActual?.Descripcion}"
                </div>
                {cargandoRolesActuales ? (
                  <p style={{ fontSize: "13px", color: "#697386", margin: 0 }}>Cargando...</p>
                ) : rolesActuales.length === 0 ? (
                  <p style={{ fontSize: "13px", color: "#697386", margin: 0 }}>Este usuario no tiene ningún Rol asignado en este Sistema todavía.</p>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {rolesActuales.map((rol) => (
                      <div key={rol.RoleId} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: "#fff", border: "1px solid #dcdfe6", borderRadius: "6px", padding: "8px 12px" }}>
                        <span style={{ fontSize: "14px", color: "#1a1f36" }}>{rol.RoleName}</span>
                        <button
                          className="btn danger"
                          type="button"
                          onClick={() => handleQuitarRol(rol)}
                          disabled={quitandoIds.has(rol.RoleId)}
                          style={{ padding: "4px 10px", fontSize: "12px" }}
                        >
                          {quitandoIds.has(rol.RoleId) ? "Quitando..." : "Quitar"}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
                <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
                  5. Agregar un Rol nuevo
                </div>
                <div style={{ display: "flex", gap: "10px", alignItems: "flex-start" }}>
                  <div style={{ flex: 1 }}>
                    <BuscadorRol roles={roles} value={rolAAgregar} onChange={setRolAAgregar} disabled={agregando} />
                  </div>
                  <button className="btn primary" type="button" onClick={handleAgregarRol} disabled={agregando || !rolAAgregar}>
                    {agregando ? "Agregando..." : "Agregar"}
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
