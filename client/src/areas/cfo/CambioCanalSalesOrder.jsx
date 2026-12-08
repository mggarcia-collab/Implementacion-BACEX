import { useRef, useState } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";
import { useAutorizadorActual } from "./useAutorizadorActual.js";

export const meta = {
  label: "Cambio de Canal",
  icon: "📡",
  desc: "Consultar y cambiar Canal, Oficina de Venta, Organización y Centro Suministrador de una Sales Order",
  kind: "primary",
};

// Valores ya vistos para Centro Suministrador y Oficina de Venta -- son sugerencias, no un
// catálogo cerrado: el campo sigue siendo de texto libre, tal como se pidió explícitamente
// ("siempre deja habilitado el campo para agregar manualmente"). Se armó un desplegable propio
// en vez de <input list="..."> con <datalist>: el nativo del navegador filtra las sugerencias
// por lo que ya esté escrito, así que si el valor actual (ej. uno real que no está en esta
// lista) no coincide con ninguna opción, el navegador no muestra nada al abrirlo -- este
// siempre muestra las 14 sugerencias completas, sin importar el valor actual del campo.
const CENTROS_SUMINISTRADOR_CONOCIDOS = ["9540", "9560", "9565", "9520", "9545", "9525", "9535", "9515", "9555", "9566", "9556", "9595", "9510", "9569"];
const OFICINAS_VENTA_CONOCIDAS = ["9540", "9560", "9565", "9520", "9545", "9525", "9535", "9515", "9555", "9566", "HT80", "9232", "9510", "9596"];

function CampoConSugerencias({ label, value, onChange, opciones, disabled }) {
  const [abierto, setAbierto] = useState(false);
  const contenedorRef = useRef(null);

  const handleBlur = (e) => {
    // Si el foco se va a un elemento fuera de este contenedor (ej. a otro campo), cierra el
    // desplegable; si se va a una de las opciones (dentro del mismo contenedor), lo deja
    // abierto para que el onMouseDown de la opción alcance a dispararse antes de desaparecer.
    if (!contenedorRef.current?.contains(e.relatedTarget)) {
      setAbierto(false);
    }
  };

  return (
    <div className="field" style={{ marginBottom: 0, position: "relative" }} ref={contenedorRef}>
      <label>{label}</label>
      <input
        type="text"
        value={value}
        onChange={onChange}
        onFocus={() => setAbierto(true)}
        onBlur={handleBlur}
        disabled={disabled}
        placeholder="Escribe o elige una sugerencia"
        style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
      />
      {abierto && (
        <div style={{
          position: "absolute", top: "100%", left: 0, right: 0, zIndex: 5, marginTop: "4px",
          background: "#fff", border: "1px solid #dcdfe6", borderRadius: "6px",
          boxShadow: "0 6px 18px rgba(0,0,0,0.12)", maxHeight: "200px", overflowY: "auto"
        }}>
          {opciones.map((op) => (
            <div
              key={op}
              // onMouseDown (no onClick) para que se dispare ANTES del onBlur del input al
              // hacer clic en una opción -- con onClick, el blur cerraba el desplegable primero.
              onMouseDown={(e) => { e.preventDefault(); onChange({ target: { value: op } }); setAbierto(false); }}
              style={{ padding: "8px 12px", fontSize: "14px", cursor: "pointer" }}
              onMouseEnter={(e) => { e.currentTarget.style.background = "#f3f5f8"; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
            >
              {op}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function CambioCanalSalesOrder() {
  const autorizadorActual = useAutorizadorActual();

  const [referencia, setReferencia] = useState("");
  const [buscando, setBuscando] = useState(false);
  const [encontrada, setEncontrada] = useState(false);
  const [canal, setCanal] = useState("");
  const [centroSuministrador, setCentroSuministrador] = useState("");
  const [oficinaVenta, setOficinaVenta] = useState("");
  const [organizacion, setOrganizacion] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [resultado, setResultado] = useState(null);
  const showToast = useToast();

  // Valores tal como vinieron de la búsqueda (antes de cualquier edición manual) -- sirven
  // para saber si el usuario ya tocó alguno de los 4 campos a mano, y así deshabilitar la
  // búsqueda de Referencia de ejemplo (ver huboEdicionManual más abajo).
  const [valoresOriginales, setValoresOriginales] = useState(null);

  // Referencia de ejemplo (opcional): cuando no se sabe el valor correcto de los 4 campos de
  // la Referencia que se está corrigiendo, se busca otra Referencia que sí esté bien y se
  // copian sus valores -- mismo criterio que "Referencia Operativa de Ejemplo" en Cambio de
  // Componente. Es una búsqueda aparte, de solo lectura: nunca toca la Referencia objetivo.
  const [referenciaEjemplo, setReferenciaEjemplo] = useState("");
  const [buscandoEjemplo, setBuscandoEjemplo] = useState(false);
  const [ejemplo, setEjemplo] = useState(null);

  // Si ya se cargó un ejemplo no tiene sentido deshabilitar nada (ya se usó); pero si el
  // usuario empieza a editar los campos a mano SIN haber buscado un ejemplo todavía, se
  // deshabilita esa opción -- evita mezclar una edición manual a medias con un copiado de
  // ejemplo que la sobrescribiría sin avisar.
  const huboEdicionManual = !ejemplo && valoresOriginales !== null && (
    canal !== valoresOriginales.canal
    || centroSuministrador !== valoresOriginales.centroSuministrador
    || oficinaVenta !== valoresOriginales.oficinaVenta
    || organizacion !== valoresOriginales.organizacion
  );

  const handleBuscar = async () => {
    const referenciaTrim = referencia.trim();
    if (!referenciaTrim) {
      showToast("Ingrese la Referencia Operativa", "warn");
      return;
    }
    setBuscando(true);
    setResultado(null);
    setEncontrada(false);
    // Limpia la Referencia de ejemplo de una búsqueda anterior -- si no, al buscar una Sales
    // Order nueva se seguía viendo el ejemplo (y sus valores) de la Sales Order anterior.
    setReferenciaEjemplo("");
    setEjemplo(null);
    try {
      const resp = await apiFetch(`/buscarCanalSalesOrder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referencia: referenciaTrim })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al buscar la Sales Order", "warn");
        return;
      }
      const canalInicial = data?.Canal || "";
      const centroInicial = data?.CentroSuministrador || "";
      const oficinaInicial = data?.OficinaVenta || "";
      const organizacionInicial = data?.Organizacion || "";
      setCanal(canalInicial);
      setCentroSuministrador(centroInicial);
      setOficinaVenta(oficinaInicial);
      setOrganizacion(organizacionInicial);
      setValoresOriginales({
        canal: canalInicial,
        centroSuministrador: centroInicial,
        oficinaVenta: oficinaInicial,
        organizacion: organizacionInicial
      });
      setEncontrada(true);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscando(false);
    }
  };

  const handleLimpiar = () => {
    setReferencia("");
    setEncontrada(false);
    setCanal("");
    setCentroSuministrador("");
    setOficinaVenta("");
    setOrganizacion("");
    setResultado(null);
    setReferenciaEjemplo("");
    setEjemplo(null);
    setValoresOriginales(null);
  };

  const handleBuscarEjemplo = async () => {
    const referenciaTrim = referenciaEjemplo.trim();
    if (!referenciaTrim) {
      showToast("Ingrese la Referencia Operativa de ejemplo", "warn");
      return;
    }
    if (referenciaTrim.toUpperCase() === referencia.trim().toUpperCase()) {
      showToast("La Referencia de ejemplo no puede ser la misma que estás modificando", "warn");
      return;
    }
    setBuscandoEjemplo(true);
    setEjemplo(null);
    try {
      const resp = await apiFetch(`/buscarCanalSalesOrder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ referencia: referenciaTrim })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al buscar la Referencia de ejemplo", "warn");
        return;
      }
      setEjemplo(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscandoEjemplo(false);
    }
  };

  const handleCopiarEjemplo = () => {
    if (!ejemplo) return;
    setCanal(ejemplo.Canal || "");
    setCentroSuministrador(ejemplo.CentroSuministrador || "");
    setOficinaVenta(ejemplo.OficinaVenta || "");
    setOrganizacion(ejemplo.Organizacion || "");
    showToast("✓ Valores copiados del ejemplo", "ok");
  };

  const handleGuardar = async () => {
    if (!autorizadorActual?.id) {
      showToast("Tu usuario no está habilitado como autorizador", "warn");
      return;
    }
    const referenciaTrim = referencia.trim();

    if (!window.confirm(`¿Confirma guardar estos cambios en la Sales Order "${referenciaTrim}"?`)) {
      return;
    }

    setGuardando(true);
    setResultado(null);
    try {
      const resp = await apiFetch(`/aplicarCanalSalesOrder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          referencia: referenciaTrim,
          Canal: canal.trim(),
          CentroSuministrador: centroSuministrador.trim(),
          OficinaVenta: oficinaVenta.trim(),
          Organizacion: organizacion.trim(),
          ModifiedBy: autorizadorActual.id
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al guardar los cambios", "warn");
        setResultado({ ok: false, message: data?.Message || "Error al guardar los cambios" });
        return;
      }
      showToast(data?.Message || "✓ Sales Order actualizada con éxito", "ok");
      setResultado({ ok: true, message: data?.Message });
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "100%" }}>
      <div style={{ borderBottom: "1px solid #eaeaea", paddingBottom: "15px", marginBottom: "25px" }}>
        <div className="form-title" style={{ fontSize: "22px", fontWeight: "700", color: "#1a1f36" }}>{meta.label}</div>
        <div className="form-sub" style={{ color: "#697386", marginTop: "4px" }}>{meta.desc}</div>
      </div>

      {/* Paso 1: buscar la Sales Order a corregir */}
      <div style={{ background: "#fff", padding: "20px", borderRadius: "10px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "14px", fontWeight: "700", color: "#1a1f36", marginBottom: "14px" }}>
          1. Buscar la Sales Order
        </div>
        <div style={{ display: "flex", gap: "12px", alignItems: "flex-end", flexWrap: "wrap" }}>
          <div className="field" style={{ flex: "1 1 240px", marginBottom: 0 }}>
            <label>Referencia Operativa</label>
            <input
              type="text"
              value={referencia}
              onChange={(e) => setReferencia(e.target.value)}
              disabled={buscando || guardando}
              placeholder="Ej. SO-01-01"
              style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
            />
          </div>
          <button className="btn primary" type="button" onClick={handleBuscar} disabled={buscando || guardando} style={{ padding: "0 20px", height: "42px" }}>
            {buscando ? "Buscando..." : "Buscar"}
          </button>
          <button className="btn ghost" type="button" onClick={handleLimpiar} disabled={buscando || guardando} style={{ padding: "0 20px", height: "42px" }}>
            Limpiar
          </button>
        </div>
      </div>

      {encontrada && (
        <>
          {/* Paso 2: referencia de ejemplo, opcional -- separado y visualmente más discreto
              para que no compita con el formulario principal (paso 3). */}
          <div style={{ background: "#f8fafc", padding: "18px 20px", borderRadius: "10px", border: "1px dashed #cbd5e1", marginBottom: "20px" }}>
            <div style={{ fontSize: "14px", fontWeight: "700", color: "#1a1f36", marginBottom: "4px" }}>
              2. Opcional: copiar valores de una Referencia de ejemplo
            </div>
            <div style={{ fontSize: "12.5px", color: "#697386", marginBottom: "14px" }}>
              Si no sabes los valores correctos de "{referencia.trim()}", busca otra Referencia que ya esté bien y copia sus datos.
            </div>
            <div style={{ display: "flex", gap: "10px", alignItems: "flex-end", flexWrap: "wrap" }}>
              <div className="field" style={{ flex: "1 1 220px", marginBottom: 0 }}>
                <label>Referencia Operativa de ejemplo</label>
                <input
                  type="text"
                  value={referenciaEjemplo}
                  onChange={(e) => setReferenciaEjemplo(e.target.value)}
                  disabled={buscandoEjemplo || guardando || huboEdicionManual}
                  placeholder="Ej. SO-01-02"
                  style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
                />
              </div>
              <button className="btn ghost" type="button" onClick={handleBuscarEjemplo} disabled={buscandoEjemplo || guardando || huboEdicionManual} style={{ padding: "0 16px", height: "42px" }}>
                {buscandoEjemplo ? "Buscando..." : "Buscar ejemplo"}
              </button>
            </div>
            {huboEdicionManual && (
              <div style={{ fontSize: "12px", color: "#9a3412", marginTop: "10px" }}>
                ⚠️ Deshabilitado porque ya editaste campos de la parte 3 a mano. Usa "Limpiar" arriba si quieres partir de un ejemplo en su lugar.
              </div>
            )}

            {ejemplo && (
              <div style={{ marginTop: "14px", padding: "12px 14px", background: "#fff", border: "1px solid #dcdfe6", borderRadius: "8px" }}>
                <div style={{ fontSize: "12.5px", fontWeight: "700", color: "#1a1f36", marginBottom: "8px" }}>
                  {ejemplo.ReferenciaOperativa}
                </div>
                <div style={{
                  display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "8px",
                  fontSize: "12.5px", color: "#475569", marginBottom: "10px"
                }}>
                  <div>Canal: <strong>{ejemplo.Canal || "—"}</strong></div>
                  <div>Centro Sumin.: <strong>{ejemplo.CentroSuministrador || "—"}</strong></div>
                  <div>Oficina de Venta: <strong>{ejemplo.OficinaVenta || "—"}</strong></div>
                  <div>Organización: <strong>{ejemplo.Organizacion || "—"}</strong></div>
                </div>
                <button className="btn soft" type="button" onClick={handleCopiarEjemplo} disabled={guardando} style={{ padding: "6px 14px", fontSize: "12.5px" }}>
                  ⬇ Copiar estos valores al formulario
                </button>
              </div>
            )}
          </div>

          {/* Paso 3: los 4 campos a guardar, en una sola grilla pareja */}
          <div style={{ background: "#f6fbf3", padding: "20px", borderRadius: "10px", border: "1px solid #b6d7a8" }}>
            <div style={{ fontSize: "14px", fontWeight: "700", color: "#1a1f36", marginBottom: "14px" }}>
              3. Valores a guardar en "{referencia.trim()}"
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px", marginBottom: "18px" }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Canal</label>
                <input
                  type="text"
                  value={canal}
                  onChange={(e) => setCanal(e.target.value)}
                  disabled={guardando}
                  style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
                />
              </div>
              <CampoConSugerencias
                label="Centro Suministrador"
                value={centroSuministrador}
                onChange={(e) => setCentroSuministrador(e.target.value)}
                opciones={CENTROS_SUMINISTRADOR_CONOCIDOS}
                disabled={guardando}
              />
              <CampoConSugerencias
                label="Oficina de Venta"
                value={oficinaVenta}
                onChange={(e) => setOficinaVenta(e.target.value)}
                opciones={OFICINAS_VENTA_CONOCIDAS}
                disabled={guardando}
              />
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Organización</label>
                <input
                  type="text"
                  value={organizacion}
                  onChange={(e) => setOrganizacion(e.target.value)}
                  disabled={guardando}
                  style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
                />
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "14px", flexWrap: "wrap", paddingTop: "14px", borderTop: "1px solid #d7e8ca" }}>
              <button className="btn primary" type="button" onClick={handleGuardar} disabled={guardando} style={{ padding: "0 18px", height: "42px" }}>
                {guardando ? "Guardando..." : "Guardar Cambios"}
              </button>
              <div style={{ fontSize: "12px", color: "#4b5563" }}>
                Autorizado por: <strong>{autorizadorActual?.name || "—"}</strong>
              </div>
            </div>
          </div>
        </>
      )}

      {resultado && (
        <div style={{
          marginTop: "16px", padding: "12px 14px", borderRadius: "8px", fontSize: "13px",
          background: resultado.ok ? "#f0fdf4" : "#fef2f2",
          border: `1px solid ${resultado.ok ? "#86efac" : "#fca5a5"}`,
          color: resultado.ok ? "#166534" : "#991b1b"
        }}>
          {resultado.ok ? "✓ " : "⚠️ "}{resultado.message}
        </div>
      )}
    </div>
  );
}
