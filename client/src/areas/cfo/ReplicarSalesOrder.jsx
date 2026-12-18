import { useState } from "react";
import { useToast } from "../../components/Toast.jsx";
import { apiFetch } from "../../apiClient.js";
import { useAutorizadorActual } from "./useAutorizadorActual.js";

export const meta = {
  label: "Replicar SalesOrder",
  icon: "🧬",
  desc: "Crear una nueva Sales Order a partir de una ya existente",
  kind: "primary",
};

function obtenerValor(objeto, ruta) {
  return ruta.split(".").reduce((actual, parte) => (actual && typeof actual === "object" ? actual[parte] : undefined), objeto);
}
function buscarPrimerValor(objeto, rutas) {
  for (const ruta of rutas) {
    const valor = obtenerValor(objeto, ruta);
    if (valor !== undefined && valor !== null) return valor;
  }
  return null;
}
function formatearValor(valor) {
  if (valor === null || valor === undefined || valor === "") return <span style={{ color: "#a3acb9" }}>—</span>;
  if (typeof valor === "boolean") return valor ? "Sí" : "No";
  return String(valor);
}
// Igual que en Crear Especie Fiscal / Crear Documentos Post Facturación: Azure normalmente
// trae el registro creado dentro de "Message" (objeto, o arreglo con un elemento).
function extraerCreado(data) {
  if (!data || typeof data !== "object") return null;
  if (Array.isArray(data.Message)) return data.Message[0] || null;
  if (data.Message && typeof data.Message === "object") return data.Message;
  return data;
}

const CAMPOS_RESUMEN = [
  { label: "Id", rutas: ["Id"] },
  { label: "Referencia Operativa", rutas: ["ReferenciaOperativa"] },
  { label: "Pedido Cliente", rutas: ["PedidoCliente"] },
  { label: "Cliente", rutas: ["ClienteNombre", "ClienteDescripcion"] },
  { label: "Estado", rutas: ["Status.DisplayName", "StatusDisplayName"] },
];

export default function ReplicarSalesOrder() {
  const autorizadorActual = useAutorizadorActual();
  const showToast = useToast();

  const [referenciaOperativa, setReferenciaOperativa] = useState("");
  const [buscandoHr, setBuscandoHr] = useState(false);
  const [hojaRuta, setHojaRuta] = useState(null);
  const [hrError, setHrError] = useState(null);

  const [referenciaEjemplo, setReferenciaEjemplo] = useState("");
  const [buscandoEjemplo, setBuscandoEjemplo] = useState(false);
  const [ejemplo, setEjemplo] = useState(null);
  const [ejemploError, setEjemploError] = useState(null);

  const [replicarLineas, setReplicarLineas] = useState(null);
  const [creando, setCreando] = useState(false);
  const [resultado, setResultado] = useState(null);

  const handleBuscarHojaRuta = async () => {
    const referenciaTrim = referenciaOperativa.trim();
    if (!referenciaTrim) {
      showToast("Ingrese la nueva Referencia Operativa", "warn");
      return;
    }
    setBuscandoHr(true);
    setHojaRuta(null);
    setHrError(null);
    setResultado(null);
    try {
      const resp = await apiFetch(`/replicarSalesOrderBuscarHojaRuta`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ReferenciaOperativa: referenciaTrim })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setHrError(data?.Message || "No se pudo resolver el Pedido Cliente");
        return;
      }
      setHojaRuta(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscandoHr(false);
    }
  };

  const handleBuscarEjemplo = async () => {
    const referenciaTrim = referenciaEjemplo.trim();
    if (!referenciaTrim) {
      showToast("Ingrese la Referencia Operativa de ejemplo", "warn");
      return;
    }
    setBuscandoEjemplo(true);
    setEjemplo(null);
    setEjemploError(null);
    setResultado(null);
    try {
      const resp = await apiFetch(`/replicarSalesOrderBuscarEjemplo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ReferenciaOperativaEjemplo: referenciaTrim })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        setEjemploError(data?.Message || "No se pudo resolver la Sales Order de ejemplo");
        return;
      }
      setEjemplo(data);
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setBuscandoEjemplo(false);
    }
  };

  const handleLimpiar = () => {
    setReferenciaOperativa("");
    setHojaRuta(null);
    setHrError(null);
    setReferenciaEjemplo("");
    setEjemplo(null);
    setEjemploError(null);
    setReplicarLineas(null);
    setResultado(null);
  };

  const handleCrear = async () => {
    const referenciaTrim = referenciaOperativa.trim();
    const referenciaEjemploTrim = referenciaEjemplo.trim();
    if (!referenciaTrim || !hojaRuta?.PedidoCliente) {
      showToast("Busque primero la nueva Referencia Operativa", "warn");
      return;
    }
    if (!referenciaEjemploTrim || !ejemplo?.SalesOrderIdEjemplo) {
      showToast("Busque primero la Sales Order de ejemplo", "warn");
      return;
    }
    if (replicarLineas === null) {
      showToast("Indique si se deben replicar las líneas (materiales)", "warn");
      return;
    }
    if (!autorizadorActual?.id) {
      showToast("Tu usuario no está habilitado como autorizador", "warn");
      return;
    }

    if (!window.confirm(
      `¿Confirma crear la nueva Sales Order?\n\n` +
      `Referencia Operativa: ${referenciaTrim}\nPedido Cliente: ${hojaRuta.PedidoCliente}\n` +
      `Tomada de ejemplo: ${referenciaEjemploTrim}\nReplicar líneas (materiales): ${replicarLineas ? "Sí" : "No"}\n` +
      `Autorizado por: ${autorizadorActual.name}`
    )) {
      return;
    }

    setCreando(true);
    try {
      const resp = await apiFetch(`/replicarSalesOrder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ReferenciaOperativa: referenciaTrim,
          PedidoCliente: hojaRuta.PedidoCliente,
          ReferenciaOperativaEjemplo: referenciaEjemploTrim,
          SalesOrderIdEjemplo: ejemplo.SalesOrderIdEjemplo,
          ReplicarLineas: replicarLineas,
          CreatedBy: autorizadorActual.id
        })
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        showToast(data?.Message || "Error al replicar la Sales Order", "warn");
        return;
      }
      showToast(data?.Message || "✓ Sales Order replicada con éxito", "ok");
      setResultado(extraerCreado(data?.Data));
    } catch (error) {
      showToast("⚠️ Error de conexión con el servidor", "warn");
    } finally {
      setCreando(false);
    }
  };

  return (
    <div className="form-wrap" style={{ position: "relative", zIndex: 1, maxWidth: "700px" }}>
      <div className="form-title" style={{ fontSize: "22px", fontWeight: "700", color: "#1a1f36" }}>{meta.label}</div>
      <div className="form-sub" style={{ color: "#697386", marginBottom: "20px" }}>{meta.desc}</div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Nueva Referencia Operativa
        </div>
        <div className="field" style={{ marginBottom: "12px" }}>
          <label>Referencia Operativa *</label>
          <input
            type="text"
            placeholder="Ej: NB-NB-N26-4226"
            value={referenciaOperativa}
            onChange={(e) => setReferenciaOperativa(e.target.value)}
            disabled={buscandoHr || creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
        </div>
        <button type="button" className="btn primary" onClick={handleBuscarHojaRuta} disabled={buscandoHr || creando} style={{ padding: "0 16px" }}>
          {buscandoHr ? "Buscando..." : "Buscar Pedido Cliente"}
        </button>

        {hrError && (
          <div style={{ marginTop: "12px", background: "#fff7ed", border: "1px solid #fdba74", borderRadius: "8px", padding: "10px 14px", color: "#9a3412", fontSize: "13px" }}>
            ⚠️ {hrError}
          </div>
        )}
        {hojaRuta && (
          <div style={{ marginTop: "12px", background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "10px 14px", color: "#166534", fontSize: "13px" }}>
            ✓ Pedido Cliente: <strong>{hojaRuta.PedidoCliente}</strong>
            {hojaRuta.ClienteDescripcion && <> — Cliente: <strong>{hojaRuta.ClienteDescripcion}</strong></>}
            {hojaRuta.AduanaDescripcion && <> — Aduana: <strong>{hojaRuta.AduanaDescripcion}</strong></>}
          </div>
        )}
      </div>

      <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
        <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
          Sales Order de ejemplo (plantilla a copiar)
        </div>
        <div className="field" style={{ marginBottom: "12px" }}>
          <label>Referencia Operativa de ejemplo *</label>
          <input
            type="text"
            placeholder="Ej: NB-NB-N26-1000"
            value={referenciaEjemplo}
            onChange={(e) => setReferenciaEjemplo(e.target.value)}
            disabled={buscandoEjemplo || creando}
            style={{ width: "100%", boxSizing: "border-box", padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px" }}
          />
        </div>
        <button type="button" className="btn primary" onClick={handleBuscarEjemplo} disabled={buscandoEjemplo || creando} style={{ padding: "0 16px" }}>
          {buscandoEjemplo ? "Buscando..." : "Buscar Sales Order de ejemplo"}
        </button>

        {ejemploError && (
          <div style={{ marginTop: "12px", background: "#fff7ed", border: "1px solid #fdba74", borderRadius: "8px", padding: "10px 14px", color: "#9a3412", fontSize: "13px" }}>
            ⚠️ {ejemploError}
          </div>
        )}
        {ejemplo && (
          <div style={{ marginTop: "12px", background: "#f0fdf4", border: "1px solid #86efac", borderRadius: "8px", padding: "10px 14px", color: "#166534", fontSize: "13px" }}>
            ✓ Sales Order de ejemplo encontrada
          </div>
        )}
      </div>

      {hojaRuta && ejemplo && (
        <div style={{ background: "#f8f9fa", padding: "20px", borderRadius: "8px", border: "1px solid #e3e8ee", marginBottom: "20px" }}>
          <div style={{ fontSize: "13px", fontWeight: "700", color: "#4f5b66", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "12px" }}>
            ¿Replicar las líneas (materiales) de la Sales Order de ejemplo?
          </div>
          <div style={{ display: "flex", gap: "16px", marginBottom: "16px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "14px", cursor: "pointer" }}>
              <input type="radio" name="replicarLineas" checked={replicarLineas === true} onChange={() => setReplicarLineas(true)} disabled={creando} />
              Sí, traer los mismos materiales
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "14px", cursor: "pointer" }}>
              <input type="radio" name="replicarLineas" checked={replicarLineas === false} onChange={() => setReplicarLineas(false)} disabled={creando} />
              No, sin materiales
            </label>
          </div>

          <div style={{ marginBottom: "16px" }}>
            <label style={{ display: "block", fontSize: "13px", fontWeight: "600", color: "#4f5b66", marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              Autorizado por
            </label>
            <div style={{ padding: "10px 12px", border: "1px solid #dcdfe6", borderRadius: "6px", fontSize: "14px", background: "#f1f5f9", color: autorizadorActual ? "#1a1f36" : "#b42318" }}>
              {autorizadorActual?.name || "Tu usuario no está habilitado como autorizador"}
            </div>
          </div>

          <div style={{ display: "flex", gap: "10px" }}>
            <button className="btn primary" type="button" onClick={handleCrear} disabled={creando}>
              {creando ? "Creando..." : "Replicar Sales Order"}
            </button>
            <button className="btn ghost" type="button" onClick={handleLimpiar} disabled={creando}>
              Limpiar
            </button>
          </div>
        </div>
      )}

      {resultado && (
        <div style={{ border: "1px solid #d1fae5", background: "#f0fdf9", borderRadius: "8px", padding: "20px" }}>
          <div style={{ fontSize: "15px", fontWeight: "700", color: "#065f46", marginBottom: "10px" }}>
            ✓ Sales Order replicada
          </div>
          <div className="doc-table-wrap">
            <table className="doc-table" style={{ width: "100%" }}>
              <tbody>
                {CAMPOS_RESUMEN.map(({ label, rutas }) => (
                  <tr key={label}>
                    <td style={{ fontWeight: "600", color: "#334155", width: "220px" }}>{label}</td>
                    <td>{formatearValor(buscarPrimerValor(resultado, rutas))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
