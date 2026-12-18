import { useState, useEffect, useRef } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";
import Aduana, { meta as aduanaMeta } from "./cambioComponente/Aduana.jsx";
import AduanaHR, { meta as aduanaHrMeta } from "./cambioComponente/AduanaHR.jsx";
import Componente, { meta as componenteMeta } from "./cambioComponente/Componente.jsx";
import UpdateComponente, { meta as updateComponenteMeta } from "./cambioComponente/UpdateComponente.jsx";

export const meta = {
  label: "Cambio de Componente",
  icon: "🔄",
  desc: "Herramientas de gestión sobre componentes de Sales Order",
  kind: "primary",
};

// Permite buscar una o varias Referencias Operativas a la vez (separadas por espacio, coma,
// punto y coma o salto de línea) -- todo el resto del módulo trabaja igual sin importar si
// hay una sola o varias.
const parseReferencias = (valor) => {
  const vistos = new Set();
  return String(valor || "")
    .split(/[\s,;]+/)
    .map((r) => r.trim())
    .filter((r) => {
      if (!r || vistos.has(r)) return false;
      vistos.add(r);
      return true;
    });
};

export default function CambioComponente({ navParams }) {
  const [referencia, setReferencia] = useState("");
  const [referenciasBuscadas, setReferenciasBuscadas] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [aduanaCfo, setAduanaCfo] = useState([]);
  const [aduanaHr, setAduanaHr] = useState([]);
  const [hrEjemplo, setHrEjemplo] = useState([]);
  const [componenteData, setComponenteData] = useState([]);
  const [componenteExtra, setComponenteExtra] = useState("");
  const [opcionesExternas, setOpcionesExternas] = useState([]);
  const [componenteExterno, setComponenteExterno] = useState(null);
  const [buscandoComponentePorId, setBuscandoComponentePorId] = useState(false);
  const [actualizandoComponente, setActualizandoComponente] = useState(false);
  const [componenteSeleccionado, setComponenteSeleccionado] = useState("");
  const showToast = useToast();

  // Lista fija de Componentes "genéricos" por Aduana -- se carga una sola vez, es independiente
  // de cualquier búsqueda de Referencia Operativa.
  useEffect(() => {
    (async () => {
      try {
        const resp = await apiFetch(`/componentesExternosAduana`);
        const data = await resp.json().catch(() => null);
        if (resp.ok) setOpcionesExternas(Array.isArray(data) ? data : []);
      } catch {
        // Si falla, el selector de Componente externo queda vacío.
      }
    })();
  }, []);

  const fetchComponente = async (referencias) => {
    try {
      const resp = await apiFetch(`/componentePorReferencias`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referencias })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al buscar en Componente", "warn");
        setComponenteData([]);
        return;
      }
      setComponenteData(Array.isArray(data) ? data : []);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
      setComponenteData([]);
    }
  };

  const handleAgregarComponenteExtra = (extraRef) => {
    setComponenteExtra(extraRef);
    fetchComponente([...referenciasBuscadas, extraRef]);
  };

  const handleQuitarComponenteExtra = () => {
    setComponenteExtra("");
    fetchComponente(referenciasBuscadas);
  };

  // Cuando no hay ninguna Referencia de Ejemplo disponible para comparar, se puede tomar en su
  // lugar un Componente "genérico" fijo por Aduana (ver COMPONENTES_EXTERNOS_ADUANA en el
  // backend) -- se guarda aparte de componenteData porque no viene de ninguna búsqueda por
  // Referencia Operativa.
  const handleAgregarComponenteExterno = async (key) => {
    try {
      const resp = await apiFetch(`/componenteExternoPorAduana`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al buscar el Componente externo", "warn");
        return;
      }
      setComponenteExterno(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    }
  };

  const handleQuitarComponenteExterno = () => {
    setComponenteExterno(null);
  };

  // Segunda forma de llegar a un Componente externo (junto a elegirlo de la lista fija por
  // Aduana): cuando el usuario ya conoce el Componente_ID exacto que necesita pero no tiene a
  // mano su nombre para buscarlo en la lista, lo escribe directo aquí. Termina en el mismo
  // estado `componenteExterno` que la lista -- para la pantalla es la misma cosa, solo cambia
  // cómo se llegó a él.
  const handleUsarComponentePorId = async (componenteId) => {
    setBuscandoComponentePorId(true);
    try {
      const resp = await apiFetch(`/componentePorId`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ componenteId })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al buscar el Componente por ID", "warn");
        return;
      }
      setComponenteExterno(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscandoComponentePorId(false);
    }
  };

  // Actualiza TODAS las Referencias Operativas buscadas (una o varias) al mismo Componente
  // nuevo, en un solo envío al servicio externo.
  const handleActualizarComponente = async ({ componenteId, autorizador, motivo }) => {
    const filasActuales = componenteData.filter((r) => referenciasBuscadas.includes(r.ReferenciaOperativa));
    if (filasActuales.length === 0) {
      showToast("No se encontró el detalle de la(s) referencia(s) principal(es)", "warn");
      return;
    }
    // El Centro Suministrador y la Oficina de Venta deben quedar como los del componente
    // nuevo (tomado de la referencia de comparación, o del Componente externo elegido), no
    // los de la(s) referencia(s) original(es).
    const filaComponenteNuevo = componenteData.find((r) => r.Componente_ID === componenteId)
      || (componenteExterno?.Componente_ID === componenteId ? componenteExterno : null);
    if (!filaComponenteNuevo) {
      showToast("No se encontró el detalle del componente nuevo seleccionado", "warn");
      return;
    }
    setActualizandoComponente(true);
    try {
      const resp = await apiFetch(`/actualizarComponenteLista`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          Detalles: filasActuales.map((f) => ({
            SalesOrderDetalleId: f.SalesOrderDetalleId,
            ReferenciaOperativa: f.ReferenciaOperativa,
            ComponenteAnteriorDescripcion: f.Descripcion
          })),
          ComponenteId: componenteId,
          OficinaVenta: filaComponenteNuevo.OficinaVenta,
          CentroSuministrador: filaComponenteNuevo.CentroSuministrador,
          ModifiedBy: autorizador,
          Observacion: motivo,
          ComponenteNuevoDescripcion: filaComponenteNuevo.Descripcion
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al actualizar el componente", "warn");
        return;
      }
      showToast(data?.Message || "✓ Componente actualizado con éxito", "ok");
      setComponenteSeleccionado("");
      fetchComponente(componenteExtra ? [...referenciasBuscadas, componenteExtra] : referenciasBuscadas);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setActualizandoComponente(false);
    }
  };

  // Núcleo compartido por la búsqueda manual (botón Buscar) y por la búsqueda automática
  // cuando se llega desde otro módulo (ej. Habilitar SalesOrder) con una Referencia
  // Operativa ya conocida. Recibe el valor tal cual (no el estado `referencia`, que
  // todavía no se actualizó cuando llega por navegación) para no quedar con un texto viejo.
  // Acepta una o varias Referencias Operativas juntas.
  const buscarReferencia = async (valorInput) => {
    const referencias = parseReferencias(valorInput);
    if (referencias.length === 0) return;

    setLoading(true);
    setComponenteExtra("");
    setComponenteExterno(null);
    try {
      const [respsCfo, respsHr] = await Promise.all([
        Promise.all(referencias.map((ref) =>
          apiFetch(`/aduanaPorReferencia`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ referencia: ref })
          }).then(async (resp) => ({ resp, data: await resp.json().catch(() => null) }))
        )),
        Promise.all(referencias.map((ref) =>
          apiFetch(`/hojaRutaPorReferencia`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ referencia: ref })
          }).then(async (resp) => ({ resp, data: await resp.json().catch(() => null) }))
        )),
        fetchComponente(referencias),
      ]);

      const huboErrorCfo = respsCfo.some(({ resp }) => !resp.ok);
      if (huboErrorCfo) showToast("Error al buscar en Aduana CFO", "warn");
      setAduanaCfo(respsCfo.flatMap(({ resp, data }) => (resp.ok && Array.isArray(data) ? data : [])));

      const huboErrorHr = respsHr.some(({ resp }) => !resp.ok);
      if (huboErrorHr) showToast("Error al buscar en Aduana HR", "warn");
      const listaHr = respsHr.flatMap(({ resp, data }) => (resp.ok && Array.isArray(data) ? data : []));
      setAduanaHr(listaHr);

      // "HR de Ejemplo" depende de los datos que traiga "Aduana En HR" (cliente, aduana
      // y los primeros 5 caracteres de la gestión) de la primera referencia con resultado.
      if (listaHr.length > 0) {
        const { ClienteId, AduanaId, NumeroGestion } = listaHr[0];
        const respEjemplo = await apiFetch(`/hojaRutaEjemplo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clienteId: ClienteId,
            aduanaId: AduanaId,
            gestionPrefix: (NumeroGestion || "").slice(0, 5)
          })
        });
        const dataEjemplo = await respEjemplo.json().catch(() => null);
        if (!respEjemplo.ok) showToast(dataEjemplo?.Message || "Error al buscar en HR de Ejemplo", "warn");
        const listaEjemplo = respEjemplo.ok && Array.isArray(dataEjemplo) ? dataEjemplo : [];
        // Nunca ofrecer como "de ejemplo" una referencia que ya es parte de la búsqueda principal.
        setHrEjemplo(listaEjemplo.filter((r) => !referencias.includes(r.NumeroHojaRuta)));
      } else {
        setHrEjemplo([]);
      }

      setReferenciasBuscadas(referencias);
      setSearched(true);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setLoading(false);
    }
  };

  const handleBuscar = async () => {
    if (!referencia.trim()) {
      showToast("Ingrese una o varias Referencias Operativas / Hojas de Ruta para buscar", "warn");
      return;
    }
    await buscarReferencia(referencia);
  };

  // Llegada automática desde otro módulo (ej. Habilitar SalesOrder) con una Referencia
  // Operativa ya conocida -- se busca sola, sin tener que copiarla y pegarla a mano. El
  // "token" distingue cada navegación para no repetir la búsqueda si el componente ya
  // estaba montado y solo cambian otras props.
  const ultimoTokenNav = useRef(null);
  useEffect(() => {
    if (navParams?.referencia && navParams.token !== ultimoTokenNav.current) {
      ultimoTokenNav.current = navParams.token;
      setReferencia(navParams.referencia);
      buscarReferencia(navParams.referencia);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navParams]);

  const handleClear = () => {
    setReferencia("");
    setReferenciasBuscadas([]);
    setAduanaCfo([]);
    setAduanaHr([]);
    setHrEjemplo([]);
    setComponenteData([]);
    setComponenteExtra("");
    setComponenteExterno(null);
    setComponenteSeleccionado("");
    setSearched(false);
  };

  const renderCuadro = (c) => (
    <div className="cuadro-box" style={c.full ? { gridColumn: "1 / -1" } : undefined} key={c.key}>
      <div className="cuadro-box-header">
        <div className="cuadro-box-icon">{c.icon}</div>
        <div>
          <div className="cuadro-box-title">{c.label}</div>
          <div className="cuadro-box-desc">{c.desc}</div>
        </div>
      </div>
      <c.Component resultados={c.resultados} loading={loading} searched={searched} {...c.extraProps} />
    </div>
  );

  // Candidatos de Componente nuevo: cualquier fila de componenteData que NO sea una de las
  // Referencias buscadas (es decir, viene de una Referencia de comparación), más el
  // Componente externo elegido.
  const opcionesComponenteNuevo = [
    ...componenteData
      .filter((r) => !referenciasBuscadas.includes(r.ReferenciaOperativa))
      .map((r) => ({ value: r.Componente_ID, label: `${r.Descripcion} — ${r.ReferenciaOperativa}` })),
    ...(componenteExterno ? [{ value: componenteExterno.Componente_ID, label: `${componenteExterno.Descripcion} — ${componenteExterno.ReferenciaOperativa}` }] : []),
  ];

  return (
    <div style={{ position: "relative", zIndex: 1 }}>
      <div style={{ borderBottom: "1px solid #eaeaea", paddingBottom: "10px", marginBottom: "14px" }}>
        <div className="form-title" style={{ fontSize: "19px", fontWeight: "700", color: "#1a1f36" }}>{meta.label}</div>
        <div className="form-sub" style={{ color: "#697386", marginTop: "2px", fontSize: "12px" }}>{meta.desc}</div>
      </div>

      <div style={{ display: "inline-flex", alignItems: "center", gap: "10px", background: "#f8f9fa", padding: "8px 10px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "16px" }}>
        <span style={{ fontSize: "12px", fontWeight: "600", color: "#4f5b66", whiteSpace: "nowrap", paddingLeft: "4px" }}>
          🔍 Referencia / HR
        </span>
        <input
          type="text"
          placeholder="Ej: MM-MM-H26-717 (separe varias con espacio o coma)"
          value={referencia}
          onChange={(e) => setReferencia(e.target.value)}
          style={{ width: "320px", padding: "7px 10px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "13px" }}
          disabled={loading}
        />
        <button className="btn primary" onClick={handleBuscar} disabled={loading} style={{ padding: "6px 16px", fontSize: "13px" }}>
          {loading ? "Buscando..." : "Buscar"}
        </button>
        <button className="btn ghost" onClick={handleClear} disabled={loading} style={{ padding: "6px 16px", fontSize: "13px" }}>
          Limpiar
        </button>
      </div>

      <div className="cuadro-grid">
        {renderCuadro({ key: "aduanaCfo", ...aduanaMeta, Component: Aduana, resultados: aduanaCfo })}
        {renderCuadro({ key: "aduanaHr", ...aduanaHrMeta, Component: AduanaHR, resultados: aduanaHr })}
        {renderCuadro({
          key: "componente",
          ...componenteMeta,
          Component: Componente,
          resultados: componenteExterno ? [...componenteData, componenteExterno] : componenteData,
          full: true,
          extraProps: {
            opciones: hrEjemplo.map((r) => r.NumeroHojaRuta).filter((ref) => ref !== componenteExtra),
            extra: componenteExtra,
            onAgregarExtra: handleAgregarComponenteExtra,
            onQuitarExtra: handleQuitarComponenteExtra,
            opcionesExternas,
            externo: componenteExterno,
            onAgregarExterno: handleAgregarComponenteExterno,
            onQuitarExterno: handleQuitarComponenteExterno,
            onUsarComponentePorId: handleUsarComponentePorId,
            buscandoComponentePorId,
            componenteSeleccionado,
          },
        })}
        {renderCuadro({
          key: "updateComponente",
          ...updateComponenteMeta,
          Component: UpdateComponente,
          full: true,
          extraProps: {
            filasActuales: componenteData.filter((r) => referenciasBuscadas.includes(r.ReferenciaOperativa)),
            opciones: opcionesComponenteNuevo,
            onActualizar: handleActualizarComponente,
            actualizando: actualizandoComponente,
            componenteSeleccionado,
            onSeleccionarComponente: setComponenteSeleccionado,
          },
        })}
      </div>
    </div>
  );
}
